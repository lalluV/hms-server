const mongoose = require("mongoose");

/**
 * A physical location (branch) of a hospital tenant.
 *
 * Every hospital has exactly one default branch ("Main"), created lazily the
 * first time branches are read (see utils/branchScope.ensureDefaultBranch) or
 * by scripts/migrateDefaultBranches.js. Records without a branchId belong to
 * the default branch, so hospitals that never add a second branch behave
 * exactly as before.
 */
const branchSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 },
    address: { type: String, trim: true, maxlength: 500 },
    phone: { type: String, trim: true, maxlength: 30 },
    active: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true },
);

branchSchema.index({ hospitalId: 1, code: 1 }, { unique: true });
// At most one default branch per hospital (guards the lazy-create race).
branchSchema.index(
  { hospitalId: 1, isDefault: 1 },
  {
    unique: true,
    partialFilterExpression: { isDefault: true },
    name: "hospitalId_default_branch_unique",
  },
);

module.exports = mongoose.model("Branch", branchSchema);
