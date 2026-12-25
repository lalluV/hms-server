/**
 * Insured stays and visits: the money billed to the insurer, and where the
 * claim stands. Money always comes from the bills themselves.
 */
const { owedOn } = require("../utils/accountsBook");
const { pharmacyNet, round } = require("../utils/billBalance");
const { chargesTotal } = require("../utils/stayCharges");
const { localYmd } = require("../utils/localDate");

const num = (v) => Number(v) || 0;
const DAY = 86_400_000;
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * DAY).toISOString().slice(0, 10);

/** A visit's bill sent to the insurer, still open or already paid. */
const INSURER_BILL = { $or: [{ paymentStatus: /insurance/i }, { paymentType: /^insurance$/i }] };
const VISIT_BILLS = [
  ["Consultation", "consultation", {}],
  ["Action", "action", {}],
  ["DiagnosticsReceipt", "lab-sale", { type: "lab-sale" }],
  ["PharmacyReceipt", "pharmacy-sale", { type: "pharmacy-sale" }],
];

const dayOf = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : localYmd(date);
};
const lastDay = (list) => list.map((p) => dayOf(p.paidAt)).sort().pop() || "";

function finalBillMoney(doc) {
  const payments = doc.insurancePayments || [];
  return {
    source: "insurance", id: String(doc._id), ref: doc.billNumber || doc.receiptId, day: dayOf(doc.createdAt),
    billed: round(num(doc.insurance)),
    received: round(payments.reduce((s, p) => s + num(p.amount), 0)),
    refused: round(payments.reduce((s, p) => s + num(p.disallowed), 0)),
    due: owedOn("insurance", doc),
    paidOn: lastDay(payments),
  };
}

function visitBillMoney(source, doc, returns) {
  const due = owedOn(source, doc, returns);
  // What the patient paid on such a bill is not part of the claim.
  const payments = (doc.payments || []).filter((p) => p.payer !== "patient");
  let received = round(payments.reduce((s, p) => s + num(p.amount), 0));
  // Older bills were marked paid without saying when.
  if (!doc.payments?.length && doc.paymentStatus === "Paid") {
    received = source === "pharmacy-sale"
      ? Math.max(round(pharmacyNet(doc) - num(doc.returnedAmount)), 0)
      : Math.max(chargesTotal(source === "lab-sale" ? "lab" : source, [doc, ...returns]), 0);
  }
  return {
    source, id: String(doc._id), ref: doc.receiptId, day: dayOf(doc.createdAt),
    billed: round(due + received), received, refused: 0, due, paidOn: lastDay(payments),
  };
}

const sumMoney = (bills) => {
  const add = (key) => round(bills.reduce((s, b) => s + b[key], 0));
  return {
    bills, billed: add("billed"), received: add("received"), refused: add("refused"), due: add("due"),
    billedOn: bills.map((b) => b.day).sort()[0] || "", paidOn: bills.map((b) => b.paidOn).sort().pop() || "",
  };
};

/** Bills of visits charged to the insurer, as [source, bill, money]. */
async function visitBills(db, filter) {
  const found = await Promise.all(
    VISIT_BILLS.map(async ([model, source, extra]) =>
      (await db.model(model).find({ ...filter, ...extra, $and: [INSURER_BILL, { admissionId: { $in: [null, ""] } }] }).lean())
        .map((doc) => [source, doc])),
  );
  const bills = found.flat();
  const labs = bills.filter(([source]) => source === "lab-sale").map(([, doc]) => doc.receiptId);
  const returns = labs.length
    ? await db.model("DiagnosticsReceipt").find({ hospitalId: filter.hospitalId, type: "lab-sale-return", originalReceiptId: { $in: labs } }).lean()
    : [];
  return bills.map(([source, doc]) => [
    source, doc, visitBillMoney(source, doc, returns.filter((r) => source === "lab-sale" && r.originalReceiptId === doc.receiptId)),
  ]);
}

const keyOf = (source, id) => `${source}:${id}`;

/** Money billed to the insurer for each stay and visit, by "IP:id" or "OP:number". */
async function moneyOfCases(db, hospitalId, cases) {
  const idsOf = (source) => cases.filter((c) => c.source === source).map((c) => c.caseId);
  const stays = idsOf("IP"), visits = idsOf("OP");
  const [finals, bills] = await Promise.all([
    stays.length ? db.model("AdvanceReceipt").find({ hospitalId, receiptType: "Final Bill", admissionId: { $in: stays } }).lean() : [],
    visits.length ? visitBills(db, { hospitalId, prescriptionId: { $in: visits } }) : [],
  ]);
  const lists = new Map();
  const push = (key, bill) => lists.set(key, [...(lists.get(key) || []), bill]);
  for (const doc of finals) if (num(doc.insurance) > 0) push(keyOf("IP", doc.admissionId), finalBillMoney(doc));
  for (const [, doc, money] of bills) if (money.billed > 0) push(keyOf("OP", doc.prescriptionId), money);
  const billedStays = new Set(finals.map((f) => keyOf("IP", f.admissionId)));
  return new Map(cases.map((c) => {
    const key = keyOf(c.source, c.caseId);
    return [key, { ...sumMoney(lists.get(key) || []), finalBill: billedStays.has(key) }];
  }));
}

/** "7-10 days" → 10, "2 weeks" → 14. */
function processingDays(text) {
  const numbers = String(text || "").match(/\d+/g);
  if (!numbers) return 0;
  const n = Number(numbers[numbers.length - 1]);
  return /week/i.test(text) ? n * 7 : /month/i.test(text) ? n * 30 : n;
}

/** Where a claim stands today, and what the hospital has to do next. */
function claimState(claim, money, { source, admitted, processingTime, today = localYmd() }) {
  const stage = claim?.stage || "";
  const settled = money.received + money.refused > 0;
  let status = stage || "not_started";
  if (stage !== "cancelled" && money.billed > 0 && money.due <= 0) status = "settled";
  else if (stage !== "cancelled" && settled) status = "part_paid";

  const waiting = ["submitted", "part_paid"].includes(status) && claim?.submittedOn;
  const allowed = processingDays(processingTime);
  const expectedOn = waiting && allowed ? addDays(claim.submittedOn, allowed) : "";
  const daysLate = expectedOn && expectedOn < today ? daysBetween(expectedOn, today) : 0;

  let next = "";
  if (status === "query") next = "Answer the insurer's question";
  else if (daysLate) next = `Follow up, ${daysLate} ${daysLate === 1 ? "day" : "days"} late`;
  else if (status === "rejected" && money.due > 0) next = "Record what was not paid";
  else if (["not_started", "requested", "approved"].includes(status) && money.billed > 0) next = "Send the claim";
  else if (status === "not_started" && source === "IP" && admitted) next = "Ask for approval";
  return { status, expectedOn, daysLate, next };
}

/** The part of a bill to put to the insurer, given what it approved. */
function insurerShare(calculated, claim, totalBill, { auto = true } = {}) {
  if (["rejected", "cancelled"].includes(claim?.stage)) return 0;
  const approved = num(claim?.approvedAmount);
  const share = auto ? num(calculated) : approved;
  return round(Math.max(Math.min(share, approved > 0 ? approved : share, num(totalBill)), 0));
}

module.exports = {
  addDays, claimState, dayOf, daysBetween, finalBillMoney, insurerShare, keyOf, moneyOfCases, processingDays, sumMoney, visitBills,
};
