const express = require("express");
const router = express.Router();
const Hospital = require("../models/Hospital");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { branchFilter } = require("../utils/branchScope");
const { isClinicalMode } = require("../utils/clinicalMode");
const { isDay, localHm, localYmd } = require("../utils/localDate");
const { normalizeDestination } = require("../utils/whatsappCloud");
const { recordActivity } = require("../middleware/activityLogger");
const { dashboardOverview } = require("../services/dashboardReport");
const { computeHospitalDailyDigest, formatDailyDigestWhatsAppMessage } = require("../services/dailyDigestService");
const { recipientsOf, runDailyDigestForHospital } = require("../services/digestScheduler");

applyTenantEntitlements(router, { moduleKey: "core" });

const FIELD = "settings.dailyDigest";
const MAX_PEOPLE = 10;
const text = (value, max) => String(value ?? "").trim().slice(0, max);
const refuse = (status, message) => Object.assign(new Error(message), { status });
const handle = (failed, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error(`${failed}`, error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : failed });
  }
};
const log = (req, action, doc, detail) => recordActivity(req, { area: "Daily report", action, doc, detail });

/** A WhatsApp number, or a clear reason why it is not one. */
function phoneOf(value) {
  const digits = normalizeDestination(text(value, 20));
  if (!digits || (digits.startsWith("91") && !/^91[6-9]\d{9}$/.test(digits))) throw refuse(400, `${text(value, 20) || "This"} is not a valid mobile number`);
  return digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : `+${digits}`;
}

router.get("/statistics", handle("The dashboard could not be loaded. Try again.", async (req, res) => {
  const timeframe = ["today", "month", "6m", "12m", "all"].includes(req.query.timeframe) ? req.query.timeframe : "all";
  res.json(await dashboardOverview(req.tenantDb, req.hospitalId, timeframe, {
    branch: branchFilter(req),
    clinical: isClinicalMode(req.entitlements),
  }));
}));

function settingsOf(hospital) {
  const s = hospital.settings?.dailyDigest || {};
  const today = localYmd();
  const time = s.scheduledTime || "21:00";
  const done = s.lastSentDate === today || s.claimedDate === today;
  return {
    enabled: Boolean(s.enabled),
    scheduledTime: time,
    recipients: recipientsOf(hospital),
    lastSentAt: s.lastSentAt || null,
    failure: s.failure?.message ? { date: s.failure.date, message: s.failure.message } : null,
    next: s.enabled ? (done || localHm() > time ? "tomorrow" : "today") : null,
  };
}

// One day's report, the WhatsApp text for it, and who it is sent to
router.get(["/daily-report", "/daily-digest/preview"], handle("The daily report could not be loaded. Try again.", async (req, res) => {
  const date = req.query.date === undefined ? localYmd() : req.query.date;
  if (!isDay(date) || date > localYmd()) throw refuse(400, "Choose today or an earlier day");
  const hospital = await Hospital.findById(req.hospitalId).lean();
  if (!hospital) throw refuse(404, "Hospital not found");
  const digest = await computeHospitalDailyDigest(req.tenantDb, req.hospitalId, date, {
    branch: branchFilter(req),
    clinical: isClinicalMode(req.entitlements),
  });
  res.json({
    success: true,
    hospitalName: hospital.name,
    branchName: req.branch?.name || "",
    settings: settingsOf(hospital),
    digest,
    fullMessage: formatDailyDigestWhatsAppMessage(hospital.name, digest),
  });
}));

// Send now, to one number or to everyone on the list
router.post(["/daily-report/send", "/daily-digest/send-now"], handle("The daily report could not be sent. Try again.", async (req, res) => {
  const { overridePhone, date } = req.body || {};
  if (date !== undefined && (!isDay(date) || date > localYmd())) throw refuse(400, "Choose today or an earlier day");
  const phone = overridePhone === undefined ? undefined : phoneOf(overridePhone);
  const result = await runDailyDigestForHospital(req.hospitalId, { overridePhone: phone, targetDate: date });
  await log(req, result.success ? "Sent on WhatsApp" : "Sending failed", { _id: req.hospitalId }, result.message);
  res.json({ success: result.success, message: result.message, results: result.results });
}));

router.put(["/daily-report/settings", "/daily-digest/settings"], handle("The settings were not saved. Try again.", async (req, res) => {
  const { enabled, recipients, scheduledTime } = req.body || {};
  const hospital = await Hospital.findById(req.hospitalId).lean();
  if (!hospital) throw refuse(404, "Hospital not found");
  const old = hospital.settings?.dailyDigest || {};
  const set = {}, unset = {};

  if (enabled !== undefined) {
    if (typeof enabled !== "boolean") throw refuse(400, "Turn the daily report on or off");
    set.enabled = enabled;
  }
  if (scheduledTime !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(scheduledTime))) throw refuse(400, "Choose a valid time");
    set.scheduledTime = scheduledTime;
  }
  if (recipients !== undefined) {
    if (!Array.isArray(recipients)) throw refuse(400, "Add the people as a list");
    if (recipients.length > MAX_PEOPLE) throw refuse(400, `Add up to ${MAX_PEOPLE} people`);
    set.recipients = recipients.map((r) => ({ name: text(r?.name, 60), phone: phoneOf(r?.phone), role: text(r?.role, 40) || "Owner" }));
    if (new Set(set.recipients.map((r) => r.phone)).size !== set.recipients.length) throw refuse(400, "This number is already on the list");
  }
  const next = { ...old, ...set };
  if (next.enabled && set.recipients && !set.recipients.length) throw refuse(400, "Add at least one mobile number, or turn the daily report off");

  // Turned on, or moved, after its time has passed: the first one goes tomorrow.
  const time = next.scheduledTime || "21:00", today = localYmd();
  if (next.enabled && (!old.enabled || time !== (old.scheduledTime || "21:00")) && old.lastSentDate !== today) {
    if (localHm() > time) set.claimedDate = today;
    else unset.claimedDate = 1;
  }
  const at = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [`${FIELD}.${k}`, v]));
  const saved = await Hospital.findByIdAndUpdate(hospital._id, {
    ...(Object.keys(set).length ? { $set: at(set) } : {}),
    ...(Object.keys(unset).length ? { $unset: at(unset) } : {}),
  }, { new: true }).lean();
  await log(req, "Settings changed", { _id: req.hospitalId }, `${saved.settings.dailyDigest.enabled ? `On at ${time}` : "Off"}, ${recipientsOf(saved).length} number(s)`);
  res.json({ success: true, settings: settingsOf(saved) });
}));

module.exports = router;
