const mongoose = require("mongoose");

/**
 * Pin a discharge summary to one admission. Uses the given id when it belongs
 * to this patient, otherwise the open stay, otherwise the most recent stay.
 * Returns null only when the patient has no admission at all.
 */
async function resolveAdmissionId(
  IPAdmission,
  { umrNo, hospitalId, admissionId },
) {
  const base = { UMRNo: umrNo, ...(hospitalId ? { hospitalId } : {}) };
  if (mongoose.Types.ObjectId.isValid(admissionId)) {
    const own = await IPAdmission.exists({ ...base, _id: admissionId });
    return own ? String(own._id) : undefined;
  }
  const open = await IPAdmission.findOne({
    ...base,
    patient_status: "Admitted",
  })
    .sort({ createdAt: -1 })
    .select("_id")
    .lean();
  if (open) return String(open._id);
  const latest = await IPAdmission.findOne(base)
    .sort({ createdAt: -1 })
    .select("_id")
    .lean();
  return latest ? String(latest._id) : null;
}

module.exports = { resolveAdmissionId };
