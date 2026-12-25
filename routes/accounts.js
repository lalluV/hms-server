const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter } = require("../utils/branchScope");
const { isDay, localYmd, rangeStart } = require("../utils/localDate");
const { round } = require("../utils/billBalance");
const { owedOn, PAYMENT_METHODS } = require("../utils/accountsBook");
const { staffName } = require("../utils/staffName");
const { cashLockedUntil, cashPosition, dayBook, hospitalReports, openDues, profitAndLoss } = require("../services/accountsService");

applyTenantEntitlements(router, { moduleKey: "expenses" });

const MAX_DAYS = 400;

// Aggregations do not convert text to ids, so the scope holds a real one.
const scopeOf = (req) => applyBranchFilter(req, { hospitalId: new mongoose.Types.ObjectId(String(req.hospitalId)) });
const refuse = (status, message) => Object.assign(new Error(message), { status });

function period(req) {
  const { startDate, endDate } = req.query;
  if (!isDay(startDate) || !isDay(endDate) || endDate < startDate) throw refuse(400, "Choose a valid date range");
  if ((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 > MAX_DAYS) throw refuse(400, "Choose a period of up to one year");
  return [startDate, endDate];
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error("Accounts:", error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : "Accounts could not be loaded. Try again." });
  }
};

router.get("/summary", handle(async (req, res) => {
  const [start, end] = period(req);
  const scope = scopeOf(req);
  const [{ totals }, profit, open] = await Promise.all([
    dayBook(req.tenantDb, scope, start, end),
    profitAndLoss(req.tenantDb, scope, start, end),
    openDues(req.tenantDb, scope),
  ]);
  const owed = {};
  for (const row of open) {
    owed[row.group] = owed[row.group] || { amount: 0, count: 0 };
    owed[row.group].amount = round(owed[row.group].amount + row.due);
    owed[row.group].count += 1;
  }
  res.json({ money: totals, profit, dues: owed });
}));

router.get("/day-book", handle(async (req, res) => {
  const [start, end] = period(req);
  res.json(await dayBook(req.tenantDb, scopeOf(req), start, end));
}));

router.get("/reports", handle(async (req, res) => {
  const [start, end] = period(req);
  res.json(await hospitalReports(req.tenantDb, scopeOf(req), start, end));
}));

router.get("/dues", handle(async (req, res) => {
  res.json({ rows: await openDues(req.tenantDb, scopeOf(req)) });
}));

const MODELS = {
  consultation: "Consultation", action: "Action", "lab-sale": "DiagnosticsReceipt", "lab-purchase": "DiagnosticsReceipt",
  "lab-purchase-return": "DiagnosticsReceipt", "pharmacy-sale": "PharmacyReceipt", "pharmacy-purchase": "PharmacyReceipt",
  "pharmacy-purchase-return": "PharmacyReceipt", expense: "Expense", insurance: "AdvanceReceipt",
};

// Money received from, or paid to, anyone on the dues list
const recordPayment = handle(async (req, res) => {
  const { source, id, method, reference, date } = req.body || {};
  const amount = round(Number(req.body?.amount) || 0);
  const disallowed = source === "insurance" ? round(Number(req.body?.disallowed) || 0) : 0;
  if (!Object.hasOwn(MODELS, String(source)) || !mongoose.Types.ObjectId.isValid(String(id))) throw refuse(400, "Choose the bill to pay");
  if (amount < 0 || disallowed < 0 || !(amount + disallowed > 0)) throw refuse(400, "Enter an amount above zero");
  if (amount > 0 && !PAYMENT_METHODS.includes(method)) throw refuse(400, "Choose how it was paid");
  const today = localYmd();
  if (date && (!isDay(date) || date > today)) throw refuse(400, "The payment date cannot be in the future");

  const Model = req.tenantDb.model(MODELS[source]);
  const typed = MODELS[source] === "DiagnosticsReceipt" || MODELS[source] === "PharmacyReceipt" ? { type: source } : {};
  const doc = await Model.findOne({ _id: String(id), ...scopeOf(req), ...typed }).lean();
  if (!doc) throw refuse(404, "Bill not found");
  if (date && date < localYmd(new Date(source === "expense" && doc.expenseDate ? rangeStart(doc.expenseDate) : doc.createdAt))) {
    throw refuse(400, "The payment date is before the bill");
  }
  if (method === "cash" && date) {
    const closed = await cashLockedUntil(req.tenantDb, scopeOf(req));
    if (closed && date < closed) throw refuse(409, "The cash for that day is already counted and closed. Use a later date");
  }
  const returns = source === "lab-sale"
    ? await Model.find({ hospitalId: req.hospitalId, type: "lab-sale-return", originalReceiptId: doc.receiptId }).lean()
    : [];
  if (doc.admissionId && ["consultation", "action", "lab-sale", "pharmacy-sale"].includes(source) &&
    (await req.tenantDb.model("AdvanceReceipt").exists({ hospitalId: req.hospitalId, receiptType: "Final Bill", admissionId: String(doc.admissionId) }))) {
    throw refuse(409, "This was already collected in the patient's final bill");
  }
  const left = owedOn(source, doc, returns);
  if (left <= 0) throw refuse(409, "Nothing is due on this bill");
  if (round(amount + disallowed) > left) throw refuse(400, `Only ₹${left.toFixed(2)} is due on this bill`);

  const list = source === "insurance" ? "insurancePayments" : "payments";
  const count = (doc[list] || []).length;
  const payment = {
    amount, ...(disallowed ? { disallowed } : {}), ...(amount > 0 ? { method } : {}),
    ...(req.body.payer === "patient" && /insurance/i.test(doc.paymentStatus || "") ? { payer: "patient" } : {}),
    reference: String(reference || "").trim().slice(0, 100),
    paidAt: date && date !== today ? new Date(rangeStart(date).getTime() + 12 * 3_600_000) : new Date(),
    by: await staffName(req),
  };
  const done = round(amount + disallowed) >= left && source !== "insurance";
  // Matches only if no other payment, return or cancellation got in first.
  const updated = await Model.findOneAndUpdate(
    {
      _id: doc._id, [`${list}.${count}`]: { $exists: false }, paymentStatus: doc.paymentStatus ?? null,
      ...(source === "expense" ? { cancelledAt: null, amount: doc.amount } : { returnVersion: doc.returnVersion ?? null }),
    },
    { $push: { [list]: payment }, ...(done ? { $set: { paymentStatus: "Paid" } } : {}) },
    { new: true },
  ).lean();
  if (!updated) throw refuse(409, "This bill was just changed by someone else. Reload and try again");
  res.status(201).json({ due: round(left - amount - disallowed), payment });
});
router.post("/payments", recordPayment);

router.get("/cash-closings", handle(async (req, res) => {
  const date = req.query.date || localYmd();
  if (!isDay(date) || date > localYmd()) throw refuse(400, "Choose today or an earlier day");
  const scope = scopeOf(req);
  const [position, history] = await Promise.all([
    cashPosition(req.tenantDb, scope, date),
    req.tenantDb.model("CashClosing").find(scope).sort({ date: -1 }).limit(60).lean(),
  ]);
  res.json({ position, history });
}));

router.post("/cash-closings", handle(async (req, res) => {
  const { date, notes } = req.body || {};
  if (!isDay(date) || date > localYmd()) throw refuse(400, "Choose today or an earlier day");
  const money = (v) => (v === "" || v === null || v === undefined ? NaN : round(Number(v)));
  const counted = money(req.body.counted);
  const deposited = money(req.body.deposited ?? 0);
  if (!(counted >= 0)) throw refuse(400, "Enter the cash you counted");
  if (!(deposited >= 0) || deposited > counted) throw refuse(400, "The deposit cannot be more than the cash counted");
  const scope = scopeOf(req);
  const Closing = req.tenantDb.model("CashClosing");
  // A later day already opened from this one, so its figures are fixed.
  if (await Closing.exists({ ...scope, date: { $gt: date } })) throw refuse(409, "A later day is already closed, so this day cannot be changed");
  const now = await cashPosition(req.tenantDb, scope, date);
  // Only the first closing ever needs the opening cash typed in.
  const opening = now.lastClosed ? now.opening : money(req.body.opening ?? 0);
  if (!Number.isFinite(opening) || (!now.lastClosed && opening < 0)) throw refuse(400, "Enter the opening cash");
  const expected = round(opening + now.cashIn - now.cashOut);
  const difference = round(counted - expected);
  if (difference !== 0 && !String(notes || "").trim()) throw refuse(400, "The cash does not match. Write a short note to explain the difference");
  const values = {
    opening, cashIn: now.cashIn, cashOut: now.cashOut, expected, counted, difference, deposited,
    closing: round(counted - deposited), notes: String(notes || "").trim().slice(0, 500), closedBy: await staffName(req), closedAt: new Date(),
  };
  let saved;
  if (now.saved) saved = await Closing.findOneAndUpdate({ _id: now.saved._id }, { $set: values }, { new: true });
  else {
    try {
      saved = await new Closing({ ...values, date, hospitalId: req.hospitalId }).save();
    } catch (error) {
      if (error.code === 11000) throw refuse(409, "This day was just closed by someone else. Reload to see it");
      throw error;
    }
  }
  res.status(201).json(saved);
}));

module.exports = router;
module.exports.recordPayment = recordPayment;
