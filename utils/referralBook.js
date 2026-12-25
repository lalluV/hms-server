/**
 * What each referrer has earned, worked out from the bills themselves.
 *
 * A row is one outpatient visit, one hospital stay, or one month's PRO bonus.
 * Its share can be paid once the patient's bill is paid; until then it waits.
 */
const { chargesTotal } = require("./stayCharges");
const { pharmacyNet, round } = require("./billBalance");
const { owedOn } = require("./accountsBook");
const { localYmd } = require("./localDate");

const num = (v) => Number(v) || 0;
const text = (v) => String(v ?? "").trim();
const DEPARTMENTS = ["consultation", "surgery", "pharmacy", "lab"];
const DEFAULT_RULES = { threshold: 500000, bonusPercentage: 5 };
const WAITING = {
  stay: "The patient is still in hospital",
  bill: "The patient's bill is not paid yet",
  insurer: "The insurer has not paid yet",
  month: "The month has not ended",
};

const dayOf = (value) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text(value))) return text(value);
  const date = new Date(value);
  return !value || Number.isNaN(date.getTime()) ? "" : localYmd(date);
};
/** Shares are kept as 0 to 1. A wrong one saved long ago can never pay more than the bill. */
const shareOf = (rates, department) => Math.min(Math.max(num(rates?.[department]), 0), 1);
const hasReferrer = (event) => Boolean(event?.commissionEarnerId && event?.commissionEarnerType && event.commissionEarnerType !== "None");
const isPaid = (bill) => !text(bill.paymentStatus) || ["Paid", "Refunded"].includes(bill.paymentStatus);

const visitKey = (visit) => `COMM-OP-${visit.prescriptionId}`;
const stayKey = (stay) => `COMM-IP-${stay._id}`;
const bonusKey = (id, month) => `COMM-BONUS-${id}-${month}`;

/** One visit's or stay's bill as [{ kind, bill }], finished as lines with their share. */
function billLines(rates, bills, stayOpen) {
  const byReceipt = new Map(bills.map(({ bill }) => [bill.receiptId, bill]));
  const labs = bills.filter((b) => b.kind === "lab").map((b) => b.bill);
  return bills.flatMap(({ kind, bill }) => {
    if (bill.cancelledAt) return [];
    const back = /-return$/.test(text(bill.type));
    const department = kind === "action" ? "surgery" : kind;
    // A lab return is worth what its own bill charged for those tests.
    const amount = kind === "pharmacy"
      ? (back ? -1 : 1) * pharmacyNet(bill)
      : back
        ? round(chargesTotal(kind, labs.filter((b) => b === bill || b.receiptId === bill.originalReceiptId)) -
            chargesTotal(kind, labs.filter((b) => b !== bill && b.receiptId === bill.originalReceiptId)))
        : chargesTotal(kind, [bill]);
    if (!amount) return [];
    // A return waits with the bill it belongs to.
    const paid = isPaid(back ? byReceipt.get(bill.originalReceiptId) || bill : bill);
    const share = shareOf(rates, department);
    return [{
      receiptId: bill.receiptId || String(bill._id), receiptType: department, finalAmount: amount,
      commissionRate: share, commissionAmount: round(amount * share), receiptDate: bill.createdAt,
      day: dayOf(bill.createdAt), waiting: stayOpen ? "stay" : paid ? "" : "bill",
    }];
  });
}

/** The discharge bill holds every charge of the stay, after its discount. */
function finalBillLines(rates, final) {
  const total = num(final.totalBill);
  const refused = (final.insurancePayments || []).reduce((s, p) => s + num(p.disallowed), 0);
  const parts = [
    ["consultation", num(final.consultationCharges)],
    ["lab", num(final.investigationCharges)],
    ["pharmacy", num(final.pharmacyCharges)],
    ["surgery", num(final.wardCharges) + num(final.serviceCharges) + num(final.procedureCharges)],
  ].filter(([, amount]) => amount > 0);
  // Old discharge bills hold only a total.
  if (!parts.length && total > 0) parts.push(["surgery", total]);
  const charged = parts.reduce((s, [, amount]) => s + amount, 0);
  const kept = charged > 0 ? Math.max(charged - num(final.discount) - refused, 0) / charged : 0;
  const waiting = owedOn("insurance", final) > 0 ? "insurer" : "";
  return parts.map(([department, amount]) => {
    const share = shareOf(rates, department), finalAmount = round(amount * kept);
    return {
      receiptId: final.billNumber || final.receiptId, receiptType: department, finalAmount,
      commissionRate: share, commissionAmount: round(finalAmount * share), receiptDate: final.createdAt,
      day: dayOf(final.createdAt), waiting,
    };
  }).filter((line) => line.finalAmount > 0);
}

const sum = (lines, key, keep = () => true) => round(lines.filter(keep).reduce((s, l) => s + l[key], 0));

function finish(row, paid) {
  const balance = round(row.commissionAmount - row.waitingAmount - paid);
  const status = balance > 0 ? "Pending" : balance < 0 ? "Extra" : row.waitingAmount > 0 ? "Waiting" : paid > 0 ? "Settled" : "None";
  return { ...row, paidAmount: paid, balance, status };
}

function eventRow(kind, event, person, lines, paid) {
  const stay = kind === "ip";
  const waitingFor = lines.find((l) => l.waiting)?.waiting;
  const regular = sum(lines, "commissionAmount");
  return finish({
    commissionId: stay ? stayKey(event) : visitKey(event),
    kind, source: stay ? "IP" : "OP", patientType: stay ? "IP" : "OP",
    prescriptionId: stay ? "" : text(event.prescriptionId), admissionId: stay ? String(event._id) : "",
    patientId: person?.UMRNo || event.UMRNo || "", patientName: person?.name || event.patientName || "", phone: person?.phone || "",
    eventDate: dayOf(stay ? event.admissionDate || event.createdAt : event.date || event.createdAt),
    eventLabel: stay ? `Hospital stay ${event.ipNumber || ""}`.trim() : "OP visit",
    doctorName: event.doctorName || event.consultantDoctor || "",
    roster: !stay ? "OP" : event.patient_status === "Admitted" ? "IP" : "Discharged",
    commissionEarnerType: event.commissionEarnerType, commissionEarnerId: event.commissionEarnerId,
    commissionEarnerName: event.commissionEarnerName || event.commissionEarnerId,
    commissionRates: Object.fromEntries(DEPARTMENTS.map((d) => [d, shareOf(event.commissionRates, d)])),
    finalAmount: sum(lines, "finalAmount"), regularCommissionAmount: regular, proBonusAmount: 0,
    commissionAmount: regular, waitingAmount: sum(lines, "commissionAmount", (l) => l.waiting),
    waitingFor: WAITING[waitingFor] || "", receiptBreakdown: lines,
    receiptDate: lines.at(-1)?.receiptDate || null,
  }, paid);
}

/** A PRO's bonus on paid bills above the target, once for each month. */
function bonusRows(rows, rules, paidOn, thisMonth) {
  const months = new Map();
  for (const row of rows) {
    if (row.commissionEarnerType !== "PRO") continue;
    for (const line of row.receiptBreakdown) {
      if (line.waiting || !line.day) continue;
      const key = bonusKey(row.commissionEarnerId, line.day.slice(0, 7));
      const month = months.get(key) || { key, month: line.day.slice(0, 7), row, billed: 0 };
      month.billed = round(month.billed + line.finalAmount);
      months.set(key, month);
    }
  }
  return [...months.values()].flatMap(({ key, month, row, billed }) => {
    const paid = paidOn(key);
    // Once paid, a later change of the rule does not reopen an old month.
    const bonus = paid > 0 ? paid : billed >= rules.threshold ? round(((billed - rules.threshold) * rules.bonusPercentage) / 100) : 0;
    if (!(bonus > 0)) return [];
    const open = month === thisMonth;
    const [y, m] = month.split("-").map(Number);
    const day = open ? localYmd() : new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return [finish({
      commissionId: key, kind: "bonus", source: "", patientType: "", patientId: "", patientName: "", phone: "", roster: "",
      eventDate: day, eventLabel: "Monthly bonus", month,
      commissionEarnerType: "PRO", commissionEarnerId: row.commissionEarnerId, commissionEarnerName: row.commissionEarnerName,
      finalAmount: billed, regularCommissionAmount: 0, proBonusAmount: bonus, commissionAmount: bonus,
      waitingAmount: open && !paid ? bonus : 0, waitingFor: open && !paid ? WAITING.month : "", receiptBreakdown: [],
      receiptDate: day,
    }, paid)];
  });
}

/** Which visit or stay a bill belongs to, or null. */
function eventFinder(visits, stays, people) {
  const byVisit = new Map(visits.map((v) => [text(v.prescriptionId), v]));
  const byStay = new Map(stays.map((s) => [String(s._id), s]));
  const own = new Map();
  const add = (kind, event, from, to) => {
    const key = String(event.patientId);
    own.set(key, [...(own.get(key) || []), { kind, event, from, to }]);
  };
  for (const v of visits) add("op", v, dayOf(v.date || v.createdAt), "");
  for (const s of stays) add("ip", s, dayOf(s.admissionDate || s.createdAt), s.patient_status === "Admitted" ? "9999" : dayOf(s.dischargeDate) || "9999");
  return (bill, isFinal) => {
    if (text(bill.admissionId)) return byStay.has(text(bill.admissionId)) ? { kind: "ip", event: byStay.get(text(bill.admissionId)) } : null;
    if (text(bill.prescriptionId)) return byVisit.has(text(bill.prescriptionId)) ? { kind: "op", event: byVisit.get(text(bill.prescriptionId)) } : null;
    // An older bill names only the patient: it goes to the visit or stay of that time.
    const day = dayOf(bill.createdAt);
    const at = new Date(bill.createdAt).getTime(), made = (e) => new Date(e.event.createdAt || 0).getTime();
    // Of two visits on one day, the bill belongs to the one registered before it.
    const before = (own.get(String(people.get(text(bill.patientId))?._id)) || [])
      .filter((e) => e.from && e.from <= day && (!isFinal || e.kind === "ip"))
      .sort((a, b) => b.from.localeCompare(a.from) || (made(a) > at) - (made(b) > at) || made(b) - made(a));
    return before.find((e) => e.kind === "ip" && day <= e.to) || before[0] || null;
  };
}

/** Every referred visit and stay, the bonuses, and what was paid for each. */
function buildRows({ visits, stays, people, bills, finals, payouts, rules = DEFAULT_RULES }) {
  const live = payouts.filter((p) => !p.cancelledAt);
  const paid = new Map();
  for (const line of live.flatMap((p) => p.lines)) paid.set(line.key, round((paid.get(line.key) || 0) + line.amount));
  const paidOn = (key) => paid.get(key) || 0;

  const find = eventFinder(visits, stays, people);
  const billsOf = new Map(), finalOf = new Map();
  for (const entry of bills) {
    const match = find(entry.bill);
    if (!match || !hasReferrer(match.event)) continue;
    const key = match.kind === "ip" ? stayKey(match.event) : visitKey(match.event);
    billsOf.set(key, [...(billsOf.get(key) || []), entry]);
  }
  for (const final of finals) {
    const match = find(final, true);
    if (match?.kind === "ip" && hasReferrer(match.event)) finalOf.set(stayKey(match.event), final);
  }

  const personOf = (event) => people.get(String(event.patientId)) || people.get(text(event.UMRNo));
  const rows = [
    ...visits.filter(hasReferrer).map((v) => eventRow("op", v, personOf(v), billLines(v.commissionRates, billsOf.get(visitKey(v)) || [], false), paidOn(visitKey(v)))),
    ...stays.filter(hasReferrer).map((s) => {
      const final = finalOf.get(stayKey(s));
      const lines = final
        ? finalBillLines(s.commissionRates, final)
        : billLines(s.commissionRates, billsOf.get(stayKey(s)) || [], s.patient_status === "Admitted");
      return eventRow("ip", s, personOf(s), lines, paidOn(stayKey(s)));
    }),
  ];
  rows.push(...bonusRows(rows, rules, paidOn, localYmd().slice(0, 7)));

  // Paid for a visit that was deleted later: still counted against the referrer.
  const known = new Set(rows.map((r) => r.commissionId));
  for (const payout of live) {
    for (const line of payout.lines) {
      if (known.has(line.key)) continue;
      known.add(line.key);
      if (!paidOn(line.key)) continue;
      rows.push(finish({
        commissionId: line.key, kind: "gone", source: "", patientType: "", roster: "", patientId: line.UMRNo, patientName: line.patientName, phone: "",
        eventDate: payout.date, eventLabel: `${line.label} (removed)`, commissionEarnerType: payout.earnerType, commissionEarnerId: payout.earnerId,
        commissionEarnerName: payout.earnerName, finalAmount: 0, regularCommissionAmount: 0, proBonusAmount: 0, commissionAmount: 0,
        waitingAmount: 0, waitingFor: "", receiptBreakdown: [], receiptDate: payout.date,
      }, paidOn(line.key)));
    }
  }
  return rows.sort((a, b) => b.eventDate.localeCompare(a.eventDate));
}

/** What was earned and paid between two days. */
function periodReport(rows, payouts, start, end) {
  const inside = (day) => day >= start && day <= end;
  const referrers = new Map(), departments = new Map(), cases = [];
  const person = (type, id, name) => {
    const key = `${type}|${id}`;
    if (!referrers.has(key)) referrers.set(key, { type, id, name, visits: 0, billed: 0, earned: 0, waiting: 0, paid: 0, balance: 0 });
    return referrers.get(key);
  };
  const bump = (target, values) => Object.entries(values).forEach(([k, v]) => { target[k] = round((target[k] || 0) + v); });
  for (const row of rows) {
    const bonus = row.kind === "bonus";
    const lines = bonus
      ? [{ receiptType: "bonus", day: row.eventDate, finalAmount: 0, commissionAmount: row.commissionAmount, waiting: row.waitingAmount > 0 }]
      : row.receiptBreakdown;
    const mine = lines.filter((l) => inside(l.day));
    if (!mine.length) continue;
    const values = { billed: sum(mine, "finalAmount"), earned: sum(mine, "commissionAmount"), waiting: sum(mine, "commissionAmount", (l) => l.waiting) };
    bump(person(row.commissionEarnerType, row.commissionEarnerId, row.commissionEarnerName), { ...values, visits: bonus ? 0 : 1 });
    for (const line of mine) {
      if (!departments.has(line.receiptType)) departments.set(line.receiptType, { department: line.receiptType, billed: 0, earned: 0 });
      bump(departments.get(line.receiptType), { billed: line.finalAmount, earned: line.commissionAmount });
    }
    cases.push({
      day: row.eventDate, patientName: row.patientName, patientId: row.patientId, label: bonus ? `Bonus ${row.month}` : row.eventLabel,
      type: row.commissionEarnerType, name: row.commissionEarnerName, status: row.status, ...values,
    });
  }
  const paidOut = payouts.filter((p) => !p.cancelledAt && inside(p.date));
  for (const p of paidOut) bump(person(p.earnerType, p.earnerId, p.earnerName), { paid: p.amount });
  // Still to pay is as of now, not only for these days.
  for (const row of rows) referrers.has(`${row.commissionEarnerType}|${row.commissionEarnerId}`) && bump(person(row.commissionEarnerType, row.commissionEarnerId), { balance: row.balance });
  const list = [...referrers.values()].sort((a, b) => b.earned - a.earned || b.paid - a.paid);
  return {
    totals: { visits: sum(list, "visits"), billed: sum(list, "billed"), earned: sum(list, "earned"), waiting: sum(list, "waiting"), paid: sum(list, "paid"), balance: sum(list, "balance") },
    referrers: list,
    departments: [...departments.values()].sort((a, b) => b.earned - a.earned),
    cases,
  };
}

module.exports = { DEFAULT_RULES, DEPARTMENTS, buildRows, dayOf, eventRow, hasReferrer, periodReport, stayKey, visitKey };
