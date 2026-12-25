const { acrossBranches } = require("./tenantContext");

/** Records that keep a patient, with the words staff see. */
const KEEPS_PATIENT = [
  ["DiagnosticsReceipt", "lab bills"],
  ["PharmacyReceipt", "pharmacy bills"],
  ["AdvanceReceipt", "advances"],
  ["Consultation", "consultation bills"],
  ["Action", "procedure or service bills"],
  ["IPAdmission", "admissions"],
  ["DischargeSummary", "discharge summaries"],
  ["Appointment", "appointments"],
  ["Consent", "consent forms"],
  ["Certificate", "certificates"],
  ["InsuranceClaim", "insurance claims"],
  ["IndentStore", "medicine requests"],
];
const WRITTEN = [
  "vitals", "doctorNotes", "nurseNotes", "diagnosticData", "medicineData", "outsideReports",
  "symptoms", "provisionalDiagnosis", "weight", "height", "receiptId", "dispensedAt", "followUpDate",
];
const isEmpty = (value) =>
  value === undefined || value === null || (Array.isArray(value) ? value.length === 0 : !String(value).trim());

/** The visit made by registering, with nothing written on it yet. */
const isUntouched = (visit) => WRITTEN.every((key) => isEmpty(visit[key]));

/**
 * Removes a registration made by mistake. Anyone with a bill, a stay, or a
 * visit that has something written on it is kept.
 */
const deletePatientIfUnused = (tenantDb, hospitalId, patient) =>
  acrossBranches(() => removeUnused(tenantDb, hospitalId, patient));

async function removeUnused(tenantDb, hospitalId, patient) {
  const id = patient._id;
  const umr = patient.UMRNo;
  const match = {
    hospitalId,
    $or: [
      { patientId: { $in: [String(id), ...(umr ? [umr] : [])] } },
      ...(umr ? [{ UMRNo: umr }, { umrNo: umr }, { patientUmr: umr }] : []),
    ],
  };
  const Prescription = tenantDb.model("Prescription");
  const [counts, visits] = await Promise.all([
    Promise.all(KEEPS_PATIENT.map(([name]) => countLinked(tenantDb.model(name), match, id))),
    Prescription.find({ hospitalId, $or: [{ patientId: id }, ...(umr ? [{ UMRNo: umr }] : [])] }).lean(),
  ]);
  const found = KEEPS_PATIENT.filter((_, i) => counts[i] > 0).map(([, words]) => words);
  if (visits.some((visit) => !isUntouched(visit))) found.push("visits with notes, medicines or tests");
  if (patient.outsideReports?.length) found.push("uploaded reports");
  if (found.length) return { found };

  await Prescription.deleteMany({ hospitalId, _id: { $in: visits.map((visit) => visit._id) } });
  const removed = await tenantDb.model("Patient").findOneAndDelete({ _id: id, hospitalId });
  return { removed, visits: visits.length };
}

/** Some records link by the patient's own id, others by its text or the UMR. */
function countLinked(Model, match, id) {
  const path = Model.schema.path("patientId");
  if (path?.instance !== "ObjectId" && path?.instance !== "ObjectID") return Model.countDocuments(match);
  const [, ...byUmr] = match.$or;
  return Model.countDocuments({ ...match, $or: [{ patientId: id }, ...byUmr] });
}

module.exports = { deletePatientIfUnused };
