/**
 * One book for all of the hospital's money. Every accounts screen reads it, so
 * the day book, dues, cash closing and overview can never disagree.
 *
 * A movement is money that really changed hands. A bill left due moves nothing;
 * bills of a stay settled by the final bill are counted there, once.
 */
const { outstanding, paidLater, pharmacyNet, round } = require("./billBalance");
const { chargesTotal, moneyReceived } = require("./stayCharges");
const { localYmd } = require("./localDate");

const num = (v) => Number(v) || 0;
const text = (v) => String(v ?? "").trim();

const PAYMENT_METHODS = ["cash", "UPI", "card", "bank_transfer", "cheque"];
const METHODS = {
  cash: "cash", upi: "UPI", card: "card", credit_card: "card", debit_card: "card",
  bank_transfer: "bank_transfer", "bank transfer": "bank_transfer", neft: "bank_transfer",
  rtgs: "bank_transfer", online: "UPI", cheque: "cheque",
};
/** How no money moved: left due, on credit, billed to an insurer or set off. */
const NO_MONEY = /^(due|no due|credit|consignment|insurance|adjusted|return|pending)/i;

const methodOf = (value) => METHODS[text(value).toLowerCase()] || "not_recorded";
const isSettled = (bill) => ["Paid", "Refunded"].includes(bill.paymentStatus);
const dayOf = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : localYmd(date);
};

const PURCHASES = ["pharmacy-purchase", "lab-purchase"];
const PURCHASE_RETURNS = ["pharmacy-purchase-return", "lab-purchase-return"];

/** Which kind of record a bill is on the accounts screens. */
function sourceOf(kind, bill) {
  if (kind === "consultation" || kind === "action") return kind;
  if (kind === "advance") return bill.receiptType === "Final Bill" ? "final-bill" : "advance";
  return bill.type;
}

const partyOf = (bill) =>
  text(bill.vendorData?.vendorName || bill.patientName || bill.patientId) ||
  (PURCHASES.includes(bill.type) || PURCHASE_RETURNS.includes(bill.type) ? "Supplier not given" : "Walk-in");

function billTotal(kind, bill) {
  if (kind === "pharmacy") return pharmacyNet(bill);
  if (PURCHASES.includes(bill.type) || PURCHASE_RETURNS.includes(bill.type)) return round(num(bill.totalAmount));
  return Number.isFinite(Number(bill.totalAmount)) && bill.totalAmount !== null
    ? round(bill.totalAmount)
    : chargesTotal(kind === "lab" ? "lab" : kind, [bill]);
}

/** [method, amount] taken when the bill was raised. */
function paidAtEntry(kind, bill, total) {
  if (!isSettled(bill) || NO_MONEY.test(text(bill.paymentType))) return [];
  if (bill.paymentType === "split") {
    const parts = Object.entries(bill.paymentSplit || {}).filter(([, v]) => num(v) > 0).map(([m, v]) => [methodOf(m), round(v)]);
    const rest = round(total - parts.reduce((s, [, v]) => s + v, 0));
    return Math.abs(rest) > 0.004 ? [...parts, ["not_recorded", rest]] : parts;
  }
  return [[methodOf(bill.paymentType), round(total - paidLater(bill))]];
}

/** Part of a purchase paid when it was entered. */
function purchasePaidAtEntry(bill, total) {
  const due = num(bill.due);
  // Paid when entered, unless it was settled later by payments.
  if (bill.paymentStatus === "Paid" && !paidLater(bill)) return total;
  return due > 0 ? Math.max(round(total - due), 0) : 0;
}

/** Part of a return that moved money: the rest only reduced an unpaid bill. */
const moneyBack = (bill, total) => round(Math.max(total - num(bill.setOff), 0));

function billMovements(kind, bill) {
  const rows = [];
  const source = sourceOf(kind, bill);
  const base = { source, id: String(bill._id), ref: bill.billNumber || bill.receiptId || "", party: partyOf(bill), patientId: bill.vendorData ? "" : bill.patientId || "", branchId: bill.branchId || null };
  const by = bill.modifiedBy?.[0]?.user || "";
  const add = (dir, amount, method, at, more = {}) =>
    amount > 0.004 && rows.push({ ...base, dir, amount: round(amount), method, at: new Date(at), day: dayOf(at), by, ...more });
  const later = (dir) => {
    for (const p of bill.payments || []) add(dir, num(p.amount), methodOf(p.method), p.paidAt, { note: text(p.reference), by: p.by || by, later: true });
  };

  if (kind === "advance") {
    if (text(bill.paymentStatus).toLowerCase() !== "due") {
      // A final bill below zero is the extra advance given back at discharge.
      const amount = num(bill.advanceAmount);
      add(amount < 0 ? "out" : "in", Math.abs(amount), methodOf(bill.paymentMethod), bill.createdAt, { note: text(bill.remarks) });
    }
    for (const p of bill.insurancePayments || []) {
      add("in", num(p.amount), methodOf(p.method), p.paidAt, { source: "insurance", note: text(p.reference), by: p.by || by, later: true });
    }
    return rows;
  }

  if (bill.cancelledAt && bill.cancellation) {
    // The money came in on its day and went back on the day of the cancellation.
    const { statusBefore, refund, method, reason, by: cancelledBy } = bill.cancellation;
    rows.push(...billMovements(kind, { ...bill, cancelledAt: null, paymentStatus: statusBefore }));
    add("out", num(refund), methodOf(method), bill.cancelledAt, { note: `Bill cancelled: ${text(reason)}`, by: cancelledBy || by, refund: true });
    return rows;
  }

  const total = billTotal(kind, bill);
  if (PURCHASES.includes(bill.type)) {
    add("out", purchasePaidAtEntry(bill, total), methodOf(bill.paymentMethod || bill.paymentType), bill.createdAt, { note: text(bill.vendorData?.invoiceNo) && `Invoice ${bill.vendorData.invoiceNo}` });
    later("out");
  } else if (PURCHASE_RETURNS.includes(bill.type)) {
    const method = methodOf(bill.paymentMethod || bill.paymentType);
    if (bill.paymentStatus === "Paid" && method !== "not_recorded") add("in", moneyBack(bill, total), method, bill.createdAt);
    later("in");
  } else if (bill.type === "lab-sale-return") {
    const split = bill.paymentType === "split" ? Object.entries(bill.paymentSplit || {}).filter(([, v]) => num(v) > 0) : [];
    if (split.length) for (const [m, v] of split) add("out", num(v), methodOf(m), bill.createdAt);
    else add("out", num(bill.refundAmount), methodOf(bill.paymentType), bill.createdAt);
  } else if (bill.type === "pharmacy-sale-return") {
    if (!NO_MONEY.test(text(bill.paymentType))) add("out", moneyBack(bill, total), methodOf(bill.paymentType), bill.createdAt);
  } else {
    for (const [method, amount] of paidAtEntry(kind, bill, total)) add("in", amount, method, bill.createdAt);
    later("in");
  }
  return rows;
}

/** Stock used inside the hospital is a cost, but no money leaves for it. */
const isStockCost = (e) => e.source === "stock" || /^Internal transfer — /.test(text(e.description));
const expenseDay = (e) => e.expenseDate || dayOf(e.createdAt);

function expenseMovements(e) {
  if (e.cancelledAt || isStockCost(e)) return [];
  const base = {
    source: "expense", id: String(e._id), ref: e.voucherNo || "", party: text(e.paidTo) || text(e.description) || "Expense", branchId: e.branchId || null,
    category: e.category, dir: "out", note: text(e.paidTo) ? text(e.description) : text(e.remarks), by: e.modifiedBy?.[0]?.user || "",
  };
  const rows = (e.payments || []).map((p) => ({ ...base, amount: round(p.amount), method: methodOf(p.method), at: new Date(p.paidAt), day: dayOf(p.paidAt), note: text(p.reference) || base.note, by: p.by || base.by, later: true }));
  if (!rows.length && e.paymentStatus !== "Due") {
    rows.push({ ...base, amount: round(e.amount), method: methodOf(e.paymentMethod), at: new Date(e.createdAt), day: expenseDay(e) });
  }
  return rows;
}

/** All money in and out between two days (YYYY-MM-DD, both included). */
function movements(book, start, end) {
  const rows = [
    ...book.consultations.flatMap((b) => billMovements("consultation", b)),
    ...book.actions.flatMap((b) => billMovements("action", b)),
    ...book.labs.flatMap((b) => billMovements("lab", b)),
    ...book.pharmacy.flatMap((b) => billMovements("pharmacy", b)),
    ...book.advances.flatMap((b) => billMovements("advance", b)),
    ...book.expenses.flatMap(expenseMovements),
  ];
  return rows
    .filter((r) => r.day >= start && r.day <= end)
    .sort((a, b) => a.day.localeCompare(b.day) || a.at - b.at);
}

function totalsOf(rows) {
  const total = { in: 0, out: 0 };
  const methods = {}, sources = {}, days = {};
  const add = (map, key, row) => {
    map[key] = map[key] || { in: 0, out: 0 };
    map[key][row.dir] = round(map[key][row.dir] + row.amount);
  };
  for (const row of rows) {
    total[row.dir] = round(total[row.dir] + row.amount);
    add(methods, row.method, row);
    add(sources, row.source, row);
    add(days, row.day, row);
  }
  const list = (map, key) => Object.entries(map).map(([k, v]) => ({ [key]: k, ...v, net: round(v.in - v.out) }));
  return {
    in: total.in, out: total.out, net: round(total.in - total.out),
    byMethod: list(methods, "method").sort((a, b) => b.in + b.out - a.in - a.out),
    bySource: list(sources, "source").sort((a, b) => b.in + b.out - a.in - a.out),
    byDay: list(days, "day").sort((a, b) => a.day.localeCompare(b.day)),
  };
}

/** What is still to be paid on one record, by either side. */
function owedOn(source, doc, returns = []) {
  if (doc.cancelledAt) return 0;
  if (source === "expense") return doc.paymentStatus !== "Due" ? 0 : round(num(doc.amount) - paidLater(doc));
  if (source === "insurance") {
    const settled = (doc.insurancePayments || []).reduce((s, p) => s + num(p.amount) + num(p.disallowed), 0);
    return doc.receiptType === "Final Bill" ? Math.max(round(num(doc.insurance) - settled), 0) : 0;
  }
  if (PURCHASE_RETURNS.includes(source)) {
    // Older returns do not say how much was set off, so nothing is claimed.
    if (doc.setOff === undefined || doc.setOff === null) return 0;
    if (doc.paymentStatus === "Paid" && methodOf(doc.paymentMethod || doc.paymentType) !== "not_recorded") return 0;
    return Math.max(round(num(doc.totalAmount) - num(doc.setOff) - paidLater(doc)), 0);
  }
  if (PURCHASES.includes(source) || source === "pharmacy-sale") return outstanding(doc);
  if (isSettled(doc) || doc.billingSkipped) return 0;
  const kind = source === "lab-sale" ? "lab" : source;
  return Math.max(round(chargesTotal(kind, [doc, ...returns]) - moneyReceived(kind, doc)), 0);
}

/**
 * Everything still to collect or pay. `book` holds unpaid records; `finalFor`
 * has the stays whose final bill already collected them, `openStays` those the
 * final bill will collect later.
 */
function dues(book, { finalFor = new Set(), openStays = new Set() } = {}) {
  const rows = [];
  const add = (group, source, doc, extra = {}) => {
    const due = owedOn(source, doc, extra.returns);
    if (due <= 0.004) return;
    const { returns, ...more } = extra;
    rows.push({
      group, source, id: String(doc._id), ref: doc.billNumber || doc.receiptId || doc.voucherNo || "",
      party: partyOf(doc), phone: doc.vendorData?.mobile || doc.patientPhone || "", patientId: doc.vendorData ? "" : doc.patientId || "", branchId: doc.branchId || null,
      day: dayOf(doc.createdAt), dueDate: text(doc.dueDate || doc.vendorData?.dueDate).slice(0, 10),
      total: round(num(doc.totalAmount)), due,
      admissionId: text(doc.admissionId), prescriptionId: text(doc.prescriptionId), ...more,
    });
  };
  const patientBill = (source, doc, returns) => {
    const stay = text(doc.admissionId);
    if (stay && finalFor.has(stay)) return;
    add(/insurance/i.test(text(doc.paymentStatus)) ? "insurance" : "patient", source, doc, { returns, inHospital: openStays.has(stay) });
  };
  for (const d of book.consultations) patientBill("consultation", d);
  for (const d of book.actions) patientBill("action", d);
  for (const d of book.labs) {
    if (d.type === "lab-sale") patientBill("lab-sale", d, book.labs.filter((r) => r.type === "lab-sale-return" && r.originalReceiptId === d.receiptId));
    else if (d.type === "lab-purchase") add("supplier", d.type, d, { invoice: text(d.vendorData?.invoiceNo) });
    else if (d.type === "lab-purchase-return") add("supplier-credit", d.type, d);
  }
  for (const d of book.pharmacy) {
    if (d.type === "pharmacy-sale") patientBill("pharmacy-sale", d);
    else if (d.type === "pharmacy-purchase") add("supplier", d.type, d, { invoice: text(d.vendorData?.invoiceNo) });
    else if (d.type === "pharmacy-purchase-return") add("supplier-credit", d.type, d);
  }
  for (const d of book.advances) add("insurance", "insurance", d, { total: round(num(d.insurance)) });
  for (const d of book.expenses) add("expense", "expense", d, { party: text(d.paidTo) || text(d.description), category: d.category, day: expenseDay(d), total: round(num(d.amount)) });
  return rows.sort((a, b) => (a.dueDate || a.day).localeCompare(b.dueDate || b.day));
}

module.exports = { PAYMENT_METHODS, dues, expenseDay, isStockCost, movements, owedOn, totalsOf };
