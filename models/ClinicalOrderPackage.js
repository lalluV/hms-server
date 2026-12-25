const mongoose = require("mongoose");

const clinicalOrderPackageSchema = new mongoose.Schema(
  // Declared so the tenant plugin scopes every query to the hospital.
  { hospitalId: { type: mongoose.Schema.Types.ObjectId, ref: "Hospital" } },
  { strict: false, timestamps: true }
);

module.exports = mongoose.model(
  "ClinicalOrderPackage",
  clinicalOrderPackageSchema
);
