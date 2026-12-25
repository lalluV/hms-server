const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter } = require("../utils/branchScope");
const { isDay, localYmd, rangeStart, rangeEnd } = require("../utils/localDate");
const { expenseDay, isStockCost, PAYMENT_METHODS } = require("../utils/accountsBook");
const { cashLockedUntil } = require("../services/accountsService");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { paidLater, round } = require("../utils/billBalance");
const { staffName } = require("../utils/staffName");

applyTenantEntitlements(router, { moduleKey: "expenses" });

const TEXT_FIELDS = ["category", "paidTo", "billNo", "paymentReference", "remarks", "description"];
const refuse = (status, message) => Object.assign(new Error(message), { status });

const handle = (fallback, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    res.status(error.status || fallback).json({ message: error.message });
  }
};

function expenseLookup(id, hospitalId) {
  const base = { hospitalId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    return { ...base, _id: id };
  }
  return { ...base, id };
}

/** Only what a person may enter, checked. Everything else belongs to the server. */
function readBody(body = {}) {
  const values = {};
  for (const key of TEXT_FIELDS) {
    if (body[key] !== undefined) values[key] = String(body[key] ?? "").trim().slice(0, key === "remarks" ? 1000 : 300);
  }
  if (values.category === "") throw refuse(400, "Choose a category");
  if (body.amount !== undefined) {
    values.amount = round(body.amount);
    if (!(values.amount > 0)) throw refuse(400, "Enter an amount above zero");
  }
  if (body.expenseDate) {
    if (!isDay(body.expenseDate) || body.expenseDate > localYmd()) throw refuse(400, "The expense date cannot be in the future");
    values.expenseDate = body.expenseDate;
  }
  if (body.paymentStatus !== undefined) {
    if (!["Paid", "Due"].includes(body.paymentStatus)) throw refuse(400, "Choose whether it is paid");
    values.paymentStatus = body.paymentStatus;
  }
  if (body.paymentMethod) {
    if (!PAYMENT_METHODS.includes(body.paymentMethod)) throw refuse(400, "Choose how it was paid");
    values.paymentMethod = body.paymentMethod;
  }
  if (body.dueDate !== undefined) {
    if (body.dueDate && !isDay(body.dueDate)) throw refuse(400, "Enter a valid due date");
    values.dueDate = body.dueDate || "";
  }
  if (values.paymentStatus === "Due") Object.assign(values, { paymentMethod: "", paymentReference: "" });
  if (values.paymentStatus === "Paid") values.dueDate = "";
  return values;
}

const paidInCash = (e) => e.paymentStatus !== "Due" && !(e.payments || []).length && e.paymentMethod === "cash" && !isStockCost(e);

/** Cash of a day before the last closing was already counted, so it stays as it was. */
async function guardClosedCash(req, ...expenses) {
  const cash = expenses.filter(paidInCash);
  if (!cash.length) return;
  const closed = await cashLockedUntil(req.tenantDb, applyBranchFilter(req, { hospitalId: req.hospitalId }));
  if (closed && cash.some((e) => expenseDay(e) < closed)) {
    throw refuse(409, "The cash for that day is already counted and closed. Use a later date");
  }
}

const stamp = async (req) => ({ user: await staffName(req), type: req.user?.type, modifiedTime: new Date().toISOString() });

const listOf = async (req, filter) => {
  const rows = await req.tenantDb.model("Expense")
    .find(applyBranchFilter(req, { hospitalId: req.hospitalId, ...(req.query.cancelled ? {} : { cancelledAt: null }), ...filter }))
    .lean();
  return rows
    .map((e) => ({ ...e, expenseDate: expenseDay(e), nonCash: isStockCost(e) }))
    .sort((a, b) => b.expenseDate.localeCompare(a.expenseDate) || new Date(b.createdAt) - new Date(a.createdAt));
};

// Cancelled expenses are left out unless ?cancelled=1
router.get("/", handle(500, async (req, res) => {
  res.json(await listOf(req, {}));
}));

// Get expenses by date range (must be before /:id)
router.get("/date-range", handle(500, async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) throw refuse(400, "startDate and endDate are required");
  const from = rangeStart(startDate), to = rangeEnd(endDate);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw refuse(400, "Choose a valid date range");
  res.json(await listOf(req, {
    $or: [
      { expenseDate: { $gte: localYmd(from), $lte: localYmd(to) } },
      { expenseDate: null, createdAt: { $gte: from, $lte: to } },
    ],
  }));
}));

// Get expenses by category (must be before /:id)
router.get("/category/:category", handle(500, async (req, res) => {
  res.json(await listOf(req, { category: req.params.category }));
}));

// Get expense by ID
router.get("/:id", handle(500, async (req, res) => {
  const expense = await req.tenantDb.model("Expense").findOne(expenseLookup(req.params.id, req.hospitalId));
  if (!expense) throw refuse(404, "Expense not found");
  res.json(expense);
}));

// Create new expense
router.post("/", handle(400, async (req, res) => {
  const Expense = req.tenantDb.model("Expense");
  const values = readBody(req.body);
  if (!values.category) throw refuse(400, "Choose a category");
  if (!values.amount) throw refuse(400, "Enter an amount above zero");
  const expense = new Expense({
    paymentStatus: "Paid",
    expenseDate: localYmd(),
    ...values,
    hospitalId: req.hospitalId,
    modifiedBy: [await stamp(req)],
  });
  await guardClosedCash(req, expense);
  await saveNumbered(req.tenantDb, expense, rangeStart(expense.expenseDate), {
    prefix: "EXP", counter: "expense", field: "voucherNo",
  });
  res.status(201).json(expense);
}));

async function findEditable(req) {
  const expense = await req.tenantDb.model("Expense")
    .findOne(applyBranchFilter(req, expenseLookup(req.params.id, req.hospitalId))).lean();
  if (!expense) throw refuse(404, "Expense not found");
  if (expense.cancelledAt) throw refuse(409, "This expense is cancelled");
  if (expense.source === "referral") throw refuse(409, "This was paid from Referral. Cancel it there, under Pay referrers");
  if (isStockCost(expense)) throw refuse(409, "This is the cost of an internal stock transfer, so it cannot be changed here");
  return expense;
}

/** Saves only if nobody else changed the expense since it was read. */
async function change(req, before, update) {
  const after = await req.tenantDb.model("Expense").findOneAndUpdate(
    { _id: before._id, hospitalId: req.hospitalId, updatedAt: before.updatedAt },
    { ...update, $push: { modifiedBy: await stamp(req) } },
    { new: true, runValidators: true },
  );
  if (!after) throw refuse(409, "This expense was just changed by someone else. Reload and try again");
  return after;
}

// Update expense
router.put("/:id", handle(400, async (req, res) => {
  const before = await findEditable(req);
  const values = readBody(req.body);
  const paid = round(paidLater(before));
  if (paid > 0) {
    // Its payments are already in the day book.
    if (values.amount !== undefined && values.amount < paid) throw refuse(400, `₹${paid.toFixed(2)} is already paid on this expense`);
    delete values.paymentMethod;
    delete values.paymentReference;
    values.paymentStatus = paid >= (values.amount ?? before.amount) ? "Paid" : "Due";
  }
  const after = { ...before, ...values };
  const moved = ["amount", "expenseDate", "paymentStatus", "paymentMethod"].some((k) => (after[k] || "") !== (before[k] || ""));
  if (moved) await guardClosedCash(req, before, after);
  res.json(await change(req, before, { $set: values }));
}));

// An expense is cancelled with a reason, never erased
const cancel = handle(400, async (req, res) => {
  const before = await findEditable(req);
  if ((before.payments || []).length) throw refuse(409, "Payments are recorded on this expense, so it cannot be cancelled");
  await guardClosedCash(req, before);
  const reason = String(req.body?.reason || "").trim().slice(0, 300);
  if (req.method === "POST" && !reason) throw refuse(400, "Write why this expense is cancelled");
  const expense = await change(req, before, { $set: { cancelledAt: new Date(), cancelledBy: await staffName(req), cancelReason: reason } });
  res.json({ message: "Expense cancelled", expense });
});
router.post("/:id/cancel", cancel);
router.delete("/:id", cancel);

module.exports = router;
