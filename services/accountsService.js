const { dayKeyExpr, eventDateExpr, computeDashboardStatistics } = require("./dashboardStats");
const { buildPharmacyReport } = require("../utils/pharmacyReport");
const { dues, isStockCost, movements, totalsOf } = require("../utils/accountsBook");
const { buildHospitalReports } = require("../utils/hospitalReports");
const { rangeStart, rangeEnd } = require("../utils/localDate");
const { round } = require("../utils/billBalance");

const num = (v) => Number(v) || 0;
const SALES = ["pharmacy-sale", "pharmacy-sale-return"];
const PURCHASES = ["pharmacy-purchase", "pharmacy-purchase-return"];
const LABS = ["lab-sale", "lab-sale-return", "lab-purchase", "lab-purchase-return"];

/** Everything that moved money between two days. */
async function loadBook(db, scope, start, end) {
  const range = { $gte: rangeStart(start), $lte: rangeEnd(end) };
  const touched = { $or: [{ createdAt: range }, { "payments.paidAt": range }, { cancelledAt: range }] };
  const day = { $gte: start, $lte: end };
  const [consultations, actions, labs, pharmacy, advances, expenses] = await Promise.all([
    // Consultation dates are stored as text, so they are converted to compare.
    db.model("Consultation").aggregate([
      { $match: scope },
      { $addFields: { _day: dayKeyExpr(eventDateExpr("$createdAt", "$date")) } },
      { $match: { $or: [{ _day: day }, { "payments.paidAt": range }, { cancelledAt: range }] } },
    ]),
    db.model("Action").find({ ...scope, ...touched }).lean(),
    db.model("DiagnosticsReceipt").find({ ...scope, type: { $in: LABS }, ...touched }).lean(),
    db.model("PharmacyReceipt").find({ ...scope, type: { $in: [...SALES, ...PURCHASES] }, ...touched }).lean(),
    db.model("AdvanceReceipt").find({ ...scope, $or: [{ createdAt: range }, { "insurancePayments.paidAt": range }] }).lean(),
    db.model("Expense").find({
      ...scope, cancelledAt: null,
      $or: [{ expenseDate: day }, { expenseDate: null, createdAt: range }, { "payments.paidAt": range }],
    }).lean(),
  ]);
  return { consultations, actions, labs, pharmacy, advances, expenses };
}

async function dayBook(db, scope, start, end) {
  const rows = movements(await loadBook(db, scope, start, end), start, end);
  return { rows, totals: totalsOf(rows) };
}

/** Everything unpaid, however old. */
async function openDues(db, scope) {
  const unpaid = { $nin: ["Paid", "Refunded"] };
  const [consultations, actions, labBills, pharmacy, advances, expenses] = await Promise.all([
    db.model("Consultation").find({ ...scope, paymentStatus: unpaid }).lean(),
    db.model("Action").find({ ...scope, paymentStatus: unpaid }).lean(),
    db.model("DiagnosticsReceipt").find({ ...scope, type: { $in: ["lab-sale", "lab-purchase"] }, paymentStatus: unpaid }).lean(),
    db.model("PharmacyReceipt").find({
      ...scope,
      $or: [{ type: { $in: ["pharmacy-sale", "pharmacy-purchase"] }, paymentStatus: unpaid }, { type: "pharmacy-purchase-return", setOff: { $ne: null } }],
    }).lean(),
    db.model("AdvanceReceipt").find({ ...scope, receiptType: "Final Bill", insurance: { $gt: 0 } }).lean(),
    db.model("Expense").find({ ...scope, cancelledAt: null, paymentStatus: "Due" }).lean(),
  ]);
  const labReturns = await db.model("DiagnosticsReceipt").find({
    ...scope,
    $or: [
      { type: "lab-sale-return", originalReceiptId: { $in: labBills.map((b) => b.receiptId) } },
      { type: "lab-purchase-return", setOff: { $ne: null } },
    ],
  }).lean();
  const book = { consultations, actions, labs: [...labBills, ...labReturns], pharmacy, advances, expenses };
  const stays = [...new Set([...consultations, ...actions, ...labBills, ...pharmacy].map((b) => b.admissionId).filter(Boolean).map(String))];
  const [finals, open] = stays.length
    ? await Promise.all([
        db.model("AdvanceReceipt").find({ hospitalId: scope.hospitalId, receiptType: "Final Bill", admissionId: { $in: stays } }).select("admissionId").lean(),
        db.model("IPAdmission").find({ hospitalId: scope.hospitalId, _id: { $in: stays.filter((s) => /^[0-9a-f]{24}$/i.test(s)) }, patient_status: "Admitted" }).select("_id").lean(),
      ])
    : [[], []];
  return dues(book, {
    finalFor: new Set(finals.map((f) => String(f.admissionId))),
    openStays: new Set(open.map((s) => String(s._id))),
  });
}

/**
 * Income and costs by bill date, whether or not the money has come in yet.
 * Income is the dashboard's own calculation, so both always agree. `ready` is
 * that calculation for the same days, when the caller already has it.
 */
async function profitAndLoss(db, scope, start, end, ready) {
  const { hospitalId, ...branch } = scope;
  const range = { $gte: rangeStart(start), $lte: rangeEnd(end) };
  const [stats, pharmacyBills, labPurchases, finals, expenses, insurance] = await Promise.all([
    ready || computeDashboardStatistics(db, hospitalId, { start, end }, undefined, branch),
    db.model("PharmacyReceipt").find({ ...scope, type: { $in: SALES }, createdAt: range }).lean(),
    db.model("DiagnosticsReceipt").find({ ...scope, type: { $in: ["lab-purchase", "lab-purchase-return"] }, createdAt: range }).select("type totalAmount").lean(),
    db.model("AdvanceReceipt").find({ ...scope, receiptType: "Final Bill", createdAt: range }).select("discount").lean(),
    db.model("Expense").find({
      ...scope, cancelledAt: null,
      $or: [{ expenseDate: { $gte: start, $lte: end } }, { expenseDate: null, createdAt: range }],
    }).select("category amount source description").lean(),
    db.model("AdvanceReceipt").find({ ...scope, "insurancePayments.paidAt": range }).select("insurancePayments").lean(),
  ]);
  const { sales } = buildPharmacyReport(pharmacyBills, []);
  const income = [
    ["ward", stats.wardRevenue], ["consultation", stats.consultationRevenue], ["lab", stats.labRevenue],
    ["procedure", stats.procedureRevenue], ["service", stats.serviceRevenue], ["pharmacy", stats.pharmacyRevenue],
  ].map(([id, amount]) => ({ id, amount: round(num(amount)) }));
  const gross = round(income.reduce((s, r) => s + r.amount, 0));
  const discharge = round(finals.reduce((s, f) => s + num(f.discount), 0));
  // What insurers refused to pay is income lost.
  const refused = round(insurance.flatMap((r) => r.insurancePayments)
    .filter((p) => p.paidAt >= range.$gte && p.paidAt <= range.$lte)
    .reduce((s, p) => s + num(p.disallowed), 0));
  const net = round(gross - discharge - refused - sales.gst);
  const labCost = round(labPurchases.reduce((s, b) => s + (b.type === "lab-purchase" ? 1 : -1) * num(b.totalAmount), 0));
  const direct = round(sales.cost + labCost);
  const byCategory = {};
  for (const e of expenses) {
    const key = isStockCost(e) ? "stock_used" : e.category || "other";
    byCategory[key] = round((byCategory[key] || 0) + num(e.amount));
  }
  const rows = Object.entries(byCategory).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
  const spent = round(rows.reduce((s, r) => s + r.amount, 0));
  return {
    income, gross, dischargeDiscount: discharge, insuranceRefused: refused, medicineGst: sales.gst, net,
    medicineCost: sales.cost, labCost, directCosts: direct, grossProfit: round(net - direct),
    expenses: rows, totalExpenses: spent, profit: round(net - direct - spent),
  };
}

/** Income, collections, discounts and visits between two days. */
async function hospitalReports(db, scope, start, end) {
  // Dates are stored as text in more than one form, so a day either side is read
  // and the exact day is checked while counting.
  const range = { $gte: rangeStart(start), $lte: rangeEnd(end) };
  const wide = {
    $gte: new Date(range.$gte.getTime() - 86_400_000).toISOString().slice(0, 10),
    $lte: new Date(range.$lte.getTime() + 172_800_000).toISOString().slice(0, 10),
  };
  const [book, patients, visits, admissions] = await Promise.all([
    loadBook(db, scope, start, end),
    // Counted in the branch where they were registered.
    db.model("Patient").find({ ...scope, $or: [{ registration_date: wide }, { registration_date: { $in: [null, ""] }, createdAt: range }] })
      .select("registration_date createdAt").lean(),
    db.model("Prescription").find({ ...scope, date: wide }).select("date createdAt").lean(),
    db.model("IPAdmission").find({ ...scope, $or: [{ admissionDate: wide }, { dischargeDate: wide }] })
      .select("admissionDate dischargeDate patient_status").lean(),
  ]);
  return buildHospitalReports(book, start, end, { patients, visits, admissions });
}

/** What the cash drawer should hold at the end of a day. */
async function cashPosition(db, scope, date) {
  const Closing = db.model("CashClosing");
  const [last, saved] = await Promise.all([
    Closing.findOne({ ...scope, date: { $lt: date } }).sort({ date: -1 }).lean(),
    Closing.findOne({ ...scope, date }).lean(),
  ]);
  const from = last ? last.date : date;
  const { rows } = await dayBook(db, scope, from, date);
  const cash = rows.filter((r) => r.method === "cash");
  const sum = (dir, test) => round(cash.filter((r) => r.dir === dir && test(r.day)).reduce((s, r) => s + r.amount, 0));
  const earlier = (d) => d < date, today = (d) => d === date;
  // Cash taken after the drawer was last closed, that day or on days nobody
  // closed, is carried into the opening cash.
  const carried = last ? round(sum("in", earlier) - sum("out", earlier) - (num(last.cashIn) - num(last.cashOut))) : 0;
  const opening = last ? round(num(last.closing) + carried) : round(num(saved?.opening));
  const cashIn = sum("in", today), cashOut = sum("out", today);
  return {
    date, opening, cashIn, cashOut, expected: round(opening + cashIn - cashOut), saved,
    lastClosed: last?.date || null,
    leftInDrawer: last ? num(last.closing) : null,
    carried,
  };
}

/** The last day whose cash was counted. Cash of earlier days can no longer change. */
async function cashLockedUntil(db, scope) {
  const last = await db.model("CashClosing").findOne(scope).sort({ date: -1 }).select("date").lean();
  return last?.date || null;
}

module.exports = { cashLockedUntil, cashPosition, dayBook, hospitalReports, loadBook, openDues, profitAndLoss };
