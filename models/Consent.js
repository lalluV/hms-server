const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const consentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    patientId: { type: String, required: true },
    patientName: { type: String },
    consentType: { type: String, required: true },
    consentId: { type: String },
    fileUrl: { type: String, required: true },
    fileName: { type: String },
    fileSize: { type: Number },
    uploadedAt: { type: String },
    status: { type: String, default: "uploaded" },
    uploadedBy: { type: String },
    notes: { type: String },
    voidedAt: { type: String },
    voidedBy: { type: String },
    voidReason: { type: String },
  },
  { strict: true, timestamps: true }
);

// Belongs to the branch it was made in; without one, to the main branch.
consentSchema.plugin(branchFieldPlugin, { readAll: true });

module.exports = mongoose.model("Consent", consentSchema);
