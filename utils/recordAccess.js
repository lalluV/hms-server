/** Field-level rules that a route-wide role check cannot express. */
const { normalizeRole } = require("../config/rolePermissions");
const { CLINICAL, PRESCRIBERS } = require("../config/apiAccess");
const { resolveRequestDoctorIds } = require("./doctorPatientAccess");

const CHART_KEYS = [
  "vitals", "doctorNotes", "nurseNotes", "insulinChart", "treatment",
  "otNotes", "surgeryNotes", "ernote", "consciousness", "gcs", "pupils",
];
// Orders and their billed/paid marks are also written by billing staff.
const ORDER_KEYS = ["investigations", "procedures"];
const BILLING_FLAGS = ["pharmacyBilled", "labBilled", "indentSent", "billed", "paid", "paymentStatus"];

const isAdmin = (req) => ["SuperAdmin", "Admin"].includes(normalizeRole(req.user?.type));
const isClinical = (req) => isAdmin(req) || CLINICAL.includes(normalizeRole(req.user?.type));
const canSign = (req) => isAdmin(req) || PRESCRIBERS.includes(normalizeRole(req.user?.type));

function stayEditRefusal(req, stay, patch) {
  const chart = CHART_KEYS.filter((key) => patch[key] !== undefined);
  if (chart.length && !isClinical(req)) {
    return { status: 403, message: "Only clinical staff can change the patient chart." };
  }
  const closed = String(stay.patient_status || "") === "Discharged";
  const clinicalChange = chart.length || ORDER_KEYS.some((key) => patch[key] !== undefined);
  if (closed && clinicalChange && !canSign(req)) {
    return { status: 409, message: "This stay is discharged. Only a doctor can amend its chart." };
  }
  return null;
}

/** True when the lines are the same orders with only billing marks changed. */
function onlyBillingMarks(before = [], after = []) {
  const bare = (rows) =>
    JSON.stringify(
      (rows || []).map((row) => {
        const copy = { ...row };
        for (const key of [...BILLING_FLAGS, "_id", "updatedAt"]) delete copy[key];
        return Object.keys(copy).sort().map((key) => [key, copy[key]]);
      }),
    );
  return bare(before) === bare(after);
}

async function visitEditRefusal(req, visit, patch) {
  if (isAdmin(req)) return null;
  const role = normalizeRole(req.user?.type);
  const orders = ["medicineData", "diagnosticData"].filter(
    (key) => patch[key] !== undefined && !onlyBillingMarks(visit[key], patch[key]),
  );
  const notes = ["doctorNotes", "vitals", "symptoms", "provisionalDiagnosis"].filter(
    (key) => patch[key] !== undefined,
  );
  if (!orders.length && !notes.length) return null;
  if (!CLINICAL.includes(role)) {
    return { status: 403, message: "Only clinical staff can change this visit." };
  }
  if (role === "Doctor" && visit.doctorId) {
    const mine = await resolveRequestDoctorIds(req);
    if (mine.length && !mine.includes(String(visit.doctorId))) {
      return { status: 403, message: "This visit belongs to another doctor." };
    }
  }
  return null;
}

module.exports = { isAdmin, isClinical, canSign, stayEditRefusal, visitEditRefusal, onlyBillingMarks };
