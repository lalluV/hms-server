const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const { acrossBranches } = require("../utils/tenantContext");
const { DEFAULT_RULES, DEPARTMENTS, buildRows, hasReferrer } = require("../utils/referralBook");

const { ObjectId } = mongoose.Types;
const text = (v) => String(v ?? "").trim();
const refuse = (status, message) => Object.assign(new Error(message), { status });

/** Hospital's own staff, people outside it, and earlier patients. */
const STAFF_TYPE = { RPM_Doctor: "Doctor", PRO: "PRO" };
const TYPES = ["RPM_Doctor", "Outside_Doctor", "PRO", "Patient", "Insurance"];
const doctorShares = { consultation: 0.3, surgery: 0.4, pharmacy: 0.05, lab: 0.1 };
const otherShares = { consultation: 0.1, surgery: 0.15, pharmacy: 0.05, lab: 0.1 };
const DEFAULT_SHARES = {
  RPM_Doctor: doctorShares, Outside_Doctor: doctorShares,
  PRO: { consultation: 0.2, surgery: 0.3, pharmacy: 0.1, lab: 0.15 },
  Patient: otherShares, Insurance: otherShares,
};

/** Shares as sent, checked: each a number from 0 to 1. */
function readShares(sent = {}) {
  return Object.fromEntries(DEPARTMENTS.map((key) => {
    const raw = sent?.[key];
    const share = raw === undefined || raw === null || raw === "" ? 0 : Number(raw);
    if (!(share >= 0 && share <= 1)) throw refuse(400, "Each share must be from 0 to 100%");
    return [key, Math.round(share * 10000) / 10000];
  }));
}

async function loadSettings(hospitalId) {
  const hospital = await Hospital.findById(hospitalId).select("settings.proCommission settings.referralShares").lean();
  const rule = hospital?.settings?.proCommission || {};
  const threshold = Number(rule.threshold), bonus = Number(rule.bonusPercentage);
  const saved = hospital?.settings?.referralShares || {};
  return {
    threshold: threshold > 0 ? threshold : DEFAULT_RULES.threshold,
    bonusPercentage: rule.bonusPercentage !== undefined && bonus >= 0 && bonus <= 100 ? bonus : DEFAULT_RULES.bonusPercentage,
    shares: Object.fromEntries(TYPES.map((type) => [type, { ...DEFAULT_SHARES[type], ...saved[type] }])),
  };
}

async function saveSettings(hospitalId, body = {}) {
  const set = {};
  if (body.threshold !== undefined || body.bonusPercentage !== undefined) {
    const threshold = Number(body.threshold), bonusPercentage = Number(body.bonusPercentage);
    if (!(threshold > 0) || threshold > 1e10) throw refuse(400, "Enter a monthly target above zero");
    if (!(bonusPercentage >= 0 && bonusPercentage <= 100) || body.bonusPercentage === "") throw refuse(400, "Enter a bonus from 0 to 100%");
    set["settings.proCommission"] = { threshold, bonusPercentage };
  }
  for (const type of TYPES) {
    if (body.shares?.[type]) set[`settings.referralShares.${type}`] = readShares(body.shares[type]);
  }
  if (Object.keys(set).length) {
    const done = await Hospital.updateOne({ _id: hospitalId }, { $set: set });
    if (!done.matchedCount) throw refuse(404, "Hospital not found");
    require("../middleware/entitlements").invalidateHospitalCache(hospitalId);
  }
  return loadSettings(hospitalId);
}

const nameKey = (name) => text(name).toLowerCase().replace(/\s+/g, " ");
const named = { commissionEarnerId: { $nin: [null, ""] } };

/** Outside people used before, so one person is not saved under two spellings. */
async function knownReferrers(db, hospitalId, type) {
  const found = await acrossBranches(() => Promise.all(["Prescription", "IPAdmission"].map((name) =>
    db.model(name).find({ hospitalId, ...named, commissionEarnerType: type }).select("commissionEarnerId commissionEarnerName").sort({ _id: 1 }).lean())));
  const people = new Map();
  for (const row of found.flat()) {
    const name = text(row.commissionEarnerName || row.commissionEarnerId);
    if (!people.has(nameKey(name))) people.set(nameKey(name), { id: row.commissionEarnerId, name });
  }
  return [...people.values()];
}

/** The referrer as the hospital knows them, or an error saying what is wrong. */
async function checkReferrer(db, hospitalId, { type, id, name }, umr) {
  if (!TYPES.includes(type)) throw refuse(400, "Choose who referred the patient");
  if (STAFF_TYPE[type]) {
    const staff = text(id) && (await db.model("Staff").findOne({ hospitalId, id: text(id), type: STAFF_TYPE[type] }).select("id name").lean());
    if (!staff) throw refuse(400, `Choose a ${STAFF_TYPE[type]} from the staff list`);
    return { type, id: staff.id, name: staff.name };
  }
  if (type === "Patient") {
    const patient = text(id) && (await db.model("Patient").findOne({ hospitalId, UMRNo: text(id) }).select("UMRNo name").lean());
    if (!patient) throw refuse(400, "Choose the referring patient from the list");
    if (patient.UMRNo === umr) throw refuse(400, "A patient cannot refer themselves");
    return { type, id: patient.UMRNo, name: patient.name };
  }
  const clean = text(name || id).replace(/\s+/g, " ").slice(0, 100);
  if (clean.length < 3) throw refuse(400, "Enter the referrer's name");
  const same = (await knownReferrers(db, hospitalId, type)).find((p) => nameKey(p.name) === nameKey(clean));
  return { type, ...(same || { id: nameKey(clean), name: clean }) };
}

/**
 * The referrer sent while registering or admitting. The shares are always the
 * hospital's own, and a wrong referrer never stops the patient being seen.
 */
async function referralOnEntry(db, hospitalId, body = {}, umr) {
  if (!body.commissionEarnerType || !(body.commissionEarnerId || body.commissionEarnerName)) return {};
  try {
    const person = await checkReferrer(db, hospitalId, { type: body.commissionEarnerType, id: body.commissionEarnerId, name: body.commissionEarnerName }, umr);
    const { shares } = await loadSettings(hospitalId);
    return { commissionEarnerType: person.type, commissionEarnerId: person.id, commissionEarnerName: person.name, commissionRates: shares[person.type] };
  } catch (error) {
    if (error.status) return {};
    throw error;
  }
}

const VISIT = "prescriptionId patientId UMRNo date createdAt doctorName commissionEarnerType commissionEarnerId commissionEarnerName commissionRates";
const STAY = "patientId UMRNo patientName admissionDate dischargeDate createdAt patient_status ipNumber consultantDoctor commissionEarnerType commissionEarnerId commissionEarnerName commissionRates";
const LAB = ["lab-purchase", "lab-purchase-return"];

/** Everything the referral screens need, read only for patients who were referred. */
async function loadBook(db, hospitalId) {
  const [Patient, Prescription, IPAdmission] = ["Patient", "Prescription", "IPAdmission"].map((n) => db.model(n));
  const [referredVisits, referredStays, oldStyle, payouts, rules] = await Promise.all([
    Prescription.find({ hospitalId, ...named }).select("patientId").lean(),
    IPAdmission.find({ hospitalId, ...named }).select("patientId").lean(),
    // Long ago the referrer was kept on the patient. Not in the schema, so read directly.
    Patient.collection.find({ hospitalId: { $in: [new ObjectId(String(hospitalId)), String(hospitalId)] }, ...named })
      .project({ commissionEarnerType: 1, commissionEarnerId: 1, commissionEarnerName: 1, commissionRates: 1 }).toArray(),
    db.model("ReferralPayout").find({ hospitalId }).sort({ date: -1, _id: -1 }).lean(),
    loadSettings(hospitalId),
  ]);
  const ids = [...new Set([...referredVisits, ...referredStays].map((e) => String(e.patientId)).concat(oldStyle.map((p) => String(p._id))))].filter((id) => ObjectId.isValid(id));
  const patients = await Patient.find({ hospitalId, _id: { $in: ids } }).select("UMRNo name phone").lean();
  const keys = patients.flatMap((p) => [String(p._id), p.UMRNo]).filter(Boolean);
  const whose = { hospitalId, patientId: { $in: keys } };
  const [visits, stays, consultations, actions, labs, medicines, finals] = await Promise.all([
    Prescription.find({ hospitalId, patientId: { $in: ids } }).select(VISIT).lean(),
    IPAdmission.find({ hospitalId, patientId: { $in: ids }, patient_status: { $ne: "Refused Admission" } }).select(STAY).lean(),
    db.model("Consultation").find({ ...whose, cancelledAt: null }).lean(),
    db.model("Action").find({ ...whose, cancelledAt: null }).lean(),
    db.model("DiagnosticsReceipt").find({ ...whose, type: { $nin: LAB } }).select("-items.parameters -items.result").lean(),
    db.model("PharmacyReceipt").find({ ...whose, type: { $in: ["pharmacy-sale", "pharmacy-sale-return"] } }).lean(),
    db.model("AdvanceReceipt").find({ ...whose, receiptType: "Final Bill" }).lean(),
  ]);
  const old = new Map(oldStyle.map((p) => [String(p._id), p]));
  const withOld = (event) => {
    const before = old.get(String(event.patientId));
    if (hasReferrer(event) || event.commissionEarnerType === "None" || !hasReferrer(before)) return event;
    const { commissionEarnerType, commissionEarnerId, commissionEarnerName, commissionRates } = before;
    return { ...event, commissionEarnerType, commissionEarnerId: String(commissionEarnerId), commissionEarnerName, commissionRates };
  };
  const people = new Map(patients.flatMap((p) => [[String(p._id), p], [p.UMRNo, p]]));
  const rows = buildRows({
    visits: visits.map(withOld), stays: stays.map(withOld), people, finals, payouts, rules,
    bills: [
      ...consultations.map((bill) => ({ kind: "consultation", bill })), ...actions.map((bill) => ({ kind: "action", bill })),
      ...labs.map((bill) => ({ kind: "lab", bill })), ...medicines.map((bill) => ({ kind: "pharmacy", bill })),
    ],
  });
  return { rows, payouts, rules };
}

module.exports = { STAFF_TYPE, TYPES, STAY, VISIT, checkReferrer, knownReferrers, loadBook, loadSettings, readShares, referralOnEntry, refuse, saveSettings };
