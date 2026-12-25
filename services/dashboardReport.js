/**
 * What the dashboard and the daily report show beside the billing figures:
 * patients seen, beds, money that moved, what is still due and the latest work.
 */
const mongoose = require("mongoose");
const { computeDashboardStatistics, dayKeyExpr, dayText, eventDateExpr, firstDateExpr } = require("./dashboardStats");
const { dayBook, openDues, profitAndLoss } = require("./accountsService");
const { localYmd } = require("../utils/localDate");
const { round } = require("../utils/billBalance");

const CLOSED = ["Discharged", "Expired", "LAMA", "Transferred"];
const REFUSED = "Refused Admission";
const NO_CANCELLED = { $nin: ["cancelled", "Cancelled"] };

const scopeFor = (hospitalId, branch = {}) => ({ hospitalId: new mongoose.Types.ObjectId(String(hospitalId)), ...branch });

async function countBetween(Model, match, date, start, end) {
  const [row] = await Model.aggregate([
    { $match: match },
    { $project: { _at: date } },
    { $match: { $expr: { $and: [{ $gte: [dayKeyExpr("$_at"), start] }, { $lte: [dayKeyExpr("$_at"), end] }] } } },
    // Records without a date come out as "unknown", which sorts after every day.
    { $count: "total" },
  ]);
  return row?.total || 0;
}

/** Patients in hospital at the end of a day. A planned admission counts from its own day. */
async function inHospital(db, scope, day) {
  const stays = await db.model("IPAdmission")
    .find({
      ...scope,
      $or: [
        { patient_status: "Admitted" },
        { patient_status: { $in: CLOSED }, $or: [{ dischargeDate: { $gte: day } }, { dischargedAt: { $gte: day } }] },
      ],
    })
    .select("patient_status admissionDate dischargeDate dischargedAt createdAt").lean();
  return stays.filter((s) => {
    if (dayText(s.admissionDate || s.createdAt) > day) return false;
    return s.patient_status === "Admitted" || (dayText(s.dischargeDate) || dayText(s.dischargedAt)) > day;
  }).length;
}

async function patientActivity(db, scope, start, end) {
  const billed = eventDateExpr("$createdAt", "$date");
  const count = (name, match, date) => countBetween(db.model(name), match, date, start, end);
  const [registrations, visits, appointments, consultations, labBills, pharmacyBills, admissions, discharges, inpatients] = await Promise.all([
    // Counted in the branch where they were registered.
    count("Patient", scope, firstDateExpr("$registration_date", "$createdAt")),
    count("Prescription", scope, firstDateExpr("$date", "$createdAt")),
    count("Appointment", { ...scope, status: NO_CANCELLED }, firstDateExpr("$appointmentDate", "$createdAt")),
    count("Consultation", { ...scope, cancelledAt: null }, billed),
    count("DiagnosticsReceipt", { ...scope, type: "lab-sale" }, billed),
    count("PharmacyReceipt", { ...scope, type: { $in: ["pharmacy-sale", "pharmacy"] } }, billed),
    count("IPAdmission", { ...scope, patient_status: { $ne: REFUSED } }, firstDateExpr("$admissionDate", "$createdAt")),
    count("IPAdmission", { ...scope, patient_status: { $in: CLOSED } }, firstDateExpr("$dischargeDate", "$dischargedAt")),
    inHospital(db, scope, end),
  ]);
  return { registrations, visits, appointments, consultations, labBills, pharmacyBills, admissions, discharges, inpatients };
}

async function bedsByWard(db, scope) {
  const wards = await db.model("Ward").find({ hospitalId: scope.hospitalId, ...(scope.branchId ? { branchId: scope.branchId } : {}) })
    .select("wardName beds.status").lean();
  return wards
    .map((w) => ({ name: w.wardName || "Ward", total: (w.beds || []).length, occupied: (w.beds || []).filter((b) => b.status === "Occupied").length }))
    .filter((w) => w.total)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Unpaid amounts by who owes them, as of now. */
async function duesByGroup(db, scope) {
  const owed = {};
  for (const row of await openDues(db, scope)) {
    owed[row.group] = owed[row.group] || { amount: 0, count: 0 };
    owed[row.group].amount = round(owed[row.group].amount + row.due);
    owed[row.group].count += 1;
  }
  return owed;
}

/** The last few things done anywhere in the hospital, newest first. */
async function latestWork(db, scope, { clinical = false, limit = 8 } = {}) {
  const last = (name, match, fields) => db.model(name).find(match).sort({ _id: -1 }).limit(limit).select(`createdAt patientName ${fields}`).lean();
  const bill = { ...scope, cancelledAt: null };
  const [patients, consultations, services, labs, medicines, stays] = await Promise.all([
    last("Patient", scope, "name"),
    clinical ? [] : last("Consultation", bill, "totalAmount"),
    clinical ? [] : last("Action", bill, "totalAmount"),
    last("DiagnosticsReceipt", { ...scope, type: "lab-sale" }, "totalAmount"),
    clinical ? [] : last("PharmacyReceipt", { ...scope, type: { $in: ["pharmacy-sale", "pharmacy"] } }, "totalAmount"),
    last("IPAdmission", { ...scope, patient_status: { $ne: REFUSED } }, ""),
  ]);
  const rows = (kind, list) => list.map((d) => {
    const at = new Date(d.createdAt || NaN);
    return {
      kind,
      name: String(d.patientName || d.name || "").trim(),
      ...(!clinical && typeof d.totalAmount === "number" ? { amount: d.totalAmount } : {}),
      at: (Number.isNaN(at.getTime()) ? d._id.getTimestamp() : at).toISOString(),
    };
  });
  return [
    ...rows("patient", patients), ...rows("consultation", consultations), ...rows("service", services),
    ...rows("lab", labs), ...rows("pharmacy", medicines), ...rows("admission", stays),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** Money received and paid out for each point of the dashboard's charts. */
function moneyTrend(points, byDay) {
  const trend = points.map(({ key, month }) => ({ key, month, in: 0, out: 0 }));
  const at = new Map(trend.map((t) => [t.key, t]));
  for (const row of byDay) {
    const point = at.get(row.day) || at.get(row.day.slice(0, 7));
    if (!point) continue;
    point.in = round(point.in + row.in);
    point.out = round(point.out + row.out);
  }
  return trend;
}

/** Everything on the dashboard. A clinical hospital does no billing, so it gets no money. */
async function dashboardOverview(db, hospitalId, timeframe, { branch = {}, clinical = false } = {}) {
  const scope = scopeFor(hospitalId, branch);
  const stats = await computeDashboardStatistics(db, hospitalId, timeframe, undefined, branch);
  const start = stats.period?.start || "0000-01-01";
  const end = stats.period?.end || localYmd();
  const withMoney = !clinical && stats.period;
  // Today's charts also show the six days before it.
  const firstPoint = stats.monthlyData?.[0]?.key || start;
  const week = withMoney && timeframe === "today" ? dayBook(db, scope, firstPoint, end) : null;
  const [activity, beds, latest, book, profit, dues, trendBook] = await Promise.all([
    patientActivity(db, scope, start, end),
    bedsByWard(db, scope),
    latestWork(db, scope, { clinical }),
    withMoney ? dayBook(db, scope, start, end) : null,
    withMoney ? profitAndLoss(db, scope, start, end, stats) : null,
    clinical ? null : duesByGroup(db, scope),
    week,
  ]);
  return {
    ...stats, activity, beds, latest, dues,
    money: book && { in: book.totals.in, out: book.totals.out, net: book.totals.net, byMethod: book.totals.byMethod, trend: moneyTrend(stats.monthlyData, (trendBook || book).totals.byDay) },
    profit: profit && profit.profit,
  };
}

module.exports = { dashboardOverview, duesByGroup, patientActivity, scopeFor };
