const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { recordActivity } = require("../middleware/activityLogger");
const { cashLockedUntil } = require("../services/accountsService");
const { PAYMENT_METHODS } = require("../utils/accountsBook");
const { applyBranchFilter } = require("../utils/branchScope");
const { acrossBranches } = require("../utils/tenantContext");
const { round } = require("../utils/billBalance");
const { isDay, localYmd, rangeStart } = require("../utils/localDate");
const { acquireKeyLock } = require("../utils/keyLock");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { patientSearchQuery } = require("../utils/patientDetails");
const { staffName } = require("../utils/staffName");
const { eventRow, periodReport, stayKey, visitKey } = require("../utils/referralBook");
const {
  STAFF_TYPE, STAY, TYPES, VISIT, checkReferrer, knownReferrers, loadBook, loadSettings, readShares, refuse, saveSettings,
} = require("../services/referralService");

applyTenantEntitlements(router, { moduleKey: "commission" });

const text = (v) => String(v ?? "").trim();
const money = (v) => `₹${Number(v).toFixed(2)}`;
const isId = (v) => /^[0-9a-f]{24}$/i.test(text(v));
const contains = (q) => new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error("Referral:", error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : "Referral could not be loaded. Try again." });
  }
};
const log = (req, action, doc, detail) => recordActivity(req, { area: "Referral", action, doc, detail });

// Every referred visit and stay, with what is earned, paid and still to pay
router.get("/", handle(async (req, res) => {
  res.json((await loadBook(req.tenantDb, req.hospitalId)).rows);
}));

router.get("/settings", handle(async (req, res) => {
  res.json(await loadSettings(req.hospitalId));
}));
router.get("/pro-rules", handle(async (req, res) => {
  const { threshold, bonusPercentage } = await loadSettings(req.hospitalId);
  res.json({ threshold, bonusPercentage });
}));
const putSettings = handle(async (req, res) => {
  const saved = await saveSettings(req.hospitalId, req.body);
  await log(req, "Shares or bonus changed", null, `Bonus ${saved.bonusPercentage}% above ${money(saved.threshold)}`);
  res.json(saved);
});
router.put("/settings", putSettings);
router.put("/pro-rules", putSettings);

// Earned and paid between two days
router.get("/summary", handle(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!isDay(startDate) || !isDay(endDate) || endDate < startDate) throw refuse(400, "Choose a valid date range");
  const { rows, payouts } = await loadBook(req.tenantDb, req.hospitalId);
  res.json(periodReport(rows, payouts, startDate, endDate));
}));

// People to choose from while adding a referrer
router.get("/referrers", handle(async (req, res) => {
  const { type } = req.query, q = text(req.query.q).slice(0, 60);
  if (!TYPES.includes(type)) throw refuse(400, "Choose who referred the patient");
  const { tenantDb: db, hospitalId } = req;
  if (STAFF_TYPE[type]) {
    const staff = await db.model("Staff").find({ hospitalId, type: STAFF_TYPE[type], active: { $ne: false }, ...(q ? { name: contains(q) } : {}) })
      .select("id name specialization phone").sort({ name: 1 }).limit(50).lean();
    return res.json(staff.map((s) => ({ id: s.id, name: s.name, note: s.specialization || s.phone || "" })));
  }
  if (type === "Patient") {
    if (q.length < 2) return res.json([]);
    const patients = await db.model("Patient").find({ hospitalId, ...patientSearchQuery(q) })
      .select("UMRNo name phone").limit(20).lean();
    return res.json(patients.map((p) => ({ id: p.UMRNo, name: p.name, note: [p.UMRNo, p.phone].filter(Boolean).join(" · ") })));
  }
  const known = await knownReferrers(db, hospitalId, type);
  res.json(known.filter((p) => !q || contains(q).test(p.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20).map((p) => ({ ...p, note: "" })));
}));

// Visits and stays to choose from: the latest, or those matching a name, UMR or phone
router.get("/referral-cases", handle(async (req, res) => {
  const { tenantDb: db, hospitalId } = req;
  const q = text(req.query.q).slice(0, 60);
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const found = q
    ? await db.model("Patient").find({ hospitalId, ...patientSearchQuery(q) }).select("_id").limit(100).lean()
    : null;
  const whose = { hospitalId, ...(found ? { patientId: { $in: found.map((p) => p._id) } } : {}) };
  const [visits, stays] = await Promise.all([
    db.model("Prescription").find(whose).select(VISIT).sort({ createdAt: -1 }).limit(limit).lean(),
    db.model("IPAdmission").find({ ...whose, patient_status: { $ne: "Refused Admission" } }).select(STAY).sort({ createdAt: -1 }).limit(limit).lean(),
  ]);
  const patients = await db.model("Patient").find({ hospitalId, _id: { $in: [...visits, ...stays].map((e) => e.patientId) } }).select("UMRNo name phone").lean();
  const people = new Map(patients.map((p) => [String(p._id), p]));
  const row = (kind) => (event) => {
    const { receiptBreakdown, ...rest } = eventRow(kind, event, people.get(String(event.patientId)), [], 0);
    return rest;
  };
  res.json([...visits.map(row("op")), ...stays.map(row("ip"))].sort((a, b) => b.eventDate.localeCompare(a.eventDate)).slice(0, limit));
}));

async function findEvent(req) {
  const { source, prescriptionId, admissionId } = req.body || {};
  const stay = source === "IP";
  if (stay ? !isId(admissionId) : !text(prescriptionId)) throw refuse(400, "Choose the visit or stay first");
  const Model = req.tenantDb.model(stay ? "IPAdmission" : "Prescription");
  const query = { hospitalId: req.hospitalId, ...(stay ? { _id: text(admissionId) } : { prescriptionId: text(prescriptionId) }) };
  const event = await Model.findOne(query).lean();
  if (!event) throw refuse(404, stay ? "Hospital stay not found" : "Visit not found");
  return { Model, event, key: stay ? stayKey(event) : visitKey(event) };
}

/** Paid for this visit or stay so far. A paid one keeps its referrer and shares. */
async function refuseIfPaid(req, key) {
  const payouts = await req.tenantDb.model("ReferralPayout").find({ hospitalId: req.hospitalId, cancelledAt: null, "lines.key": key }).select("lines").lean();
  const paid = round(payouts.flatMap((p) => p.lines).filter((l) => l.key === key).reduce((s, l) => s + l.amount, 0));
  if (paid) throw refuse(409, `${money(paid)} is already paid for this. Cancel that payment first`);
}

/** Paying and changing referrers take turns, so neither works on old figures. */
const oneAtATime = (fn) => handle(async (req, res) => {
  const release = await acquireKeyLock(`referral:${req.hospitalId}`);
  try {
    await fn(req, res);
  } finally {
    release();
  }
});

router.put("/assign", oneAtATime(async (req, res) => {
  const { commissionEarnerType: type, commissionEarnerId: id, commissionEarnerName: name, commissionRates } = req.body || {};
  if (!type || !(id || name)) throw refuse(400, "Choose a referrer before saving");
  const { Model, event, key } = await findEvent(req);
  const person = await checkReferrer(req.tenantDb, req.hospitalId, { type, id, name }, event.UMRNo);
  const shares = commissionRates ? readShares(commissionRates) : (await loadSettings(req.hospitalId)).shares[person.type];
  await refuseIfPaid(req, key);
  const updated = await Model.findOneAndUpdate(
    { _id: event._id, hospitalId: req.hospitalId },
    { $set: { commissionEarnerType: person.type, commissionEarnerId: person.id, commissionEarnerName: person.name, commissionRates: shares } },
    { new: true },
  ).select("UMRNo patientId commissionEarnerType commissionEarnerId commissionEarnerName commissionRates").lean();
  await log(req, event.commissionEarnerId ? "Referrer changed" : "Referrer added", event,
    `${event.commissionEarnerName && event.commissionEarnerId !== person.id ? `${event.commissionEarnerName} → ` : ""}${person.name}`);
  res.json(updated);
}));

router.put("/remove", oneAtATime(async (req, res) => {
  const { Model, event, key } = await findEvent(req);
  await refuseIfPaid(req, key);
  await Model.updateOne(
    { _id: event._id, hospitalId: req.hospitalId },
    { $set: { commissionEarnerType: "None", commissionEarnerId: "", commissionEarnerName: "" }, $unset: { commissionRates: "" } },
  );
  await log(req, "Referrer removed", event, event.commissionEarnerName);
  res.json({ message: "Referrer removed" });
}));

router.get("/payouts", handle(async (req, res) => {
  res.json(await req.tenantDb.model("ReferralPayout").find({ hospitalId: req.hospitalId }).sort({ date: -1, _id: -1 }).lean());
}));

async function guardCash(req, method, date) {
  if (method !== "cash") return;
  const closed = await cashLockedUntil(req.tenantDb, applyBranchFilter(req, { hospitalId: req.hospitalId }));
  if (closed && date < closed) throw refuse(409, "The cash for that day is already counted and closed. Use a later date");
}

// Pay one referrer for the visits, stays and bonuses chosen
router.post("/payouts", oneAtATime(async (req, res) => {
  const body = req.body || {}, { tenantDb: db, hospitalId } = req;
  const Payout = db.model("ReferralPayout");
  const requestId = text(body.requestId).slice(0, 80);
  const saved = requestId && (await Payout.findOne({ hospitalId, requestId }).lean());
  if (saved) return res.json(saved);

  const alreadyPaid = body.alreadyPaid === true;
  const date = body.date || localYmd();
  if (!isDay(date) || date > localYmd()) throw refuse(400, "The payment date cannot be in the future");
  if ((!alreadyPaid || body.method) && !PAYMENT_METHODS.includes(body.method)) throw refuse(400, "Choose how it was paid");
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))];
  if (!ids.length) throw refuse(400, "Choose what to pay");
  if (!alreadyPaid) await guardCash(req, body.method, date);

  const { rows } = await loadBook(db, hospitalId);
  const own = rows.filter((r) => r.commissionEarnerType === body.earnerType && r.commissionEarnerId === body.earnerId);
  const chosen = own.filter((r) => r.balance > 0 && ids.includes(r.commissionId));
  if (chosen.length !== ids.length) throw refuse(409, "Something here was just paid or changed. Reload and check again");
  // Whatever was paid extra earlier is taken back first.
  const paidExtra = own.filter((r) => r.balance < 0);
  const lines = [...chosen, ...paidExtra].map((r) => ({
    key: r.commissionId, patientName: r.patientName, UMRNo: r.patientId,
    label: r.kind === "bonus" ? `Bonus for ${r.month}` : r.eventLabel, billed: r.finalAmount, amount: r.balance,
  }));
  const amount = round(lines.reduce((s, l) => s + l.amount, 0));
  if (!(amount > 0)) throw refuse(409, "More was paid earlier than is due now, so there is nothing to pay");
  if (Math.abs(amount - Number(body.amount)) > 0.004) throw refuse(409, `The amount is now ${money(amount)}. Reload and check again`);

  const by = await staffName(req);
  const { commissionEarnerName: earnerName } = chosen[0];
  const payout = new Payout({
    hospitalId, earnerType: body.earnerType, earnerId: body.earnerId, earnerName, amount, lines, date, alreadyPaid,
    method: body.method || "", reference: text(body.reference).slice(0, 100), paidBy: by, requestId: requestId || undefined,
    // Counted over all branches, so two of them paying together cannot both save.
    turn: (await acrossBranches(() => Payout.countDocuments({ hospitalId, earnerType: body.earnerType, earnerId: body.earnerId }))) + 1,
  });
  try {
    await saveNumbered(db, payout, rangeStart(date), { prefix: "RP", counter: "referral-payout", field: "payoutNo" });
  } catch (error) {
    if (error.code === 11000) throw refuse(409, "This referrer was just paid by someone else. Reload and check again");
    throw error;
  }
  if (!alreadyPaid) {
    try {
      const expense = new (db.model("Expense"))({
        hospitalId, category: "referral", source: "referral", amount, expenseDate: date, paidTo: earnerName,
        description: `Referral share, ${payout.payoutNo}`, paymentStatus: "Paid", paymentMethod: body.method, paymentReference: payout.reference,
        modifiedBy: [{ user: by, type: req.user?.type, modifiedTime: new Date().toISOString() }],
      });
      await saveNumbered(db, expense, rangeStart(date), { prefix: "EXP", counter: "expense", field: "voucherNo" });
      payout.expenseId = expense._id;
      payout.voucherNo = expense.voucherNo;
      await payout.save();
    } catch (error) {
      // Never a payment that accounts does not know about.
      await Payout.updateOne({ _id: payout._id }, { $set: { cancelledAt: new Date(), cancelledBy: by, cancelReason: "Could not be saved in accounts" } });
      throw error;
    }
  }
  await log(req, "Referrer paid", { _id: payout._id }, `${payout.payoutNo}, ${earnerName}, ${money(amount)}`);
  res.status(201).json(payout);
}));

router.post("/payouts/:id/cancel", oneAtATime(async (req, res) => {
  const Payout = req.tenantDb.model("ReferralPayout");
  const reason = text(req.body?.reason).slice(0, 300);
  if (!reason) throw refuse(400, "Write why this payment is cancelled");
  const payout = isId(req.params.id) && (await Payout.findOne({ _id: req.params.id, hospitalId: req.hospitalId }).lean());
  if (!payout) throw refuse(404, "Payment not found");
  if (payout.cancelledAt) throw refuse(409, "This payment is already cancelled");
  if (payout.expenseId) await guardCash(req, payout.method, payout.date);
  const stop = { cancelledAt: new Date(), cancelledBy: await staffName(req), cancelReason: reason };
  const done = await Payout.findOneAndUpdate({ _id: payout._id, hospitalId: req.hospitalId, cancelledAt: null }, { $set: stop }, { new: true }).lean();
  if (!done) throw refuse(409, "This payment is already cancelled");
  if (payout.expenseId) {
    await req.tenantDb.model("Expense").updateOne(
      { _id: payout.expenseId, hospitalId: req.hospitalId, cancelledAt: null },
      { $set: { ...stop, cancelReason: `${payout.payoutNo}: ${reason}` } },
    );
  }
  await log(req, "Payment cancelled", { _id: payout._id }, `${payout.payoutNo}, ${payout.earnerName}, ${money(payout.amount)}`);
  res.json(done);
}));

module.exports = router;
