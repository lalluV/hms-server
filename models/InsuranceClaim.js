const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

/**
 * The hospital's dealings with the insurer for one insured stay or visit.
 * What was billed, received and refused is not kept here: it is read from the
 * bills, so a claim can never disagree with the accounts.
 */
const insuranceClaimSchema = new mongoose.Schema(
  {
    hospitalId: { type: mongoose.Schema.Types.ObjectId, ref: "Hospital", required: true },
    claimNo: { type: String, required: true },
    /** "IP" with the admission's id, or "OP" with the prescription number. */
    source: { type: String, enum: ["IP", "OP"], required: true },
    caseId: { type: String, required: true },
    patientId: { type: String, default: "" },
    companyId: { type: String, default: "" },
    companyName: { type: String, default: "" },
    policyNumber: { type: String, default: "" },
    stage: { type: String, enum: ["requested", "approved", "query", "rejected", "submitted", "cancelled"], required: true },
    requestedAmount: { type: Number, default: 0 },
    approvedAmount: { type: Number, default: 0 },
    approvalNo: { type: String, default: "" },
    submittedAmount: { type: Number, default: 0 },
    /** Calendar days, YYYY-MM-DD. */
    submittedOn: { type: String, default: "" },
    submissionRef: { type: String, default: "" },
    documents: [{ _id: false, name: String, by: String, at: Date }],
    history: [
      {
        _id: false,
        action: String,
        amount: Number,
        reference: String,
        note: String,
        day: String,
        by: String,
        at: Date,
      },
    ],
  },
  { strict: true, timestamps: true },
);

insuranceClaimSchema.plugin(branchFieldPlugin);
insuranceClaimSchema.index({ hospitalId: 1, claimNo: 1 }, { unique: true });
insuranceClaimSchema.index({ hospitalId: 1, source: 1, caseId: 1 }, { unique: true });

module.exports = mongoose.model("InsuranceClaim", insuranceClaimSchema);
