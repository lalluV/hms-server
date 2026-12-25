const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const adjustmentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    /** Whose stock was corrected. */
    module: { type: String, default: "pharmacy" },
    reference: { type: String, index: true },
    date: { type: Date, default: Date.now },
    items: [mongoose.Schema.Types.Mixed],
    totalItems: { type: Number, default: 0 },
    reason: { type: String, default: "" },
    status: { type: String, default: "completed" },
    createdBy: { type: String, default: "" },
  },
  { strict: true, timestamps: true, collection: "adjustments" },
);

adjustmentSchema.index({ hospitalId: 1, createdAt: -1 });

// Belongs to the branch it was made in; without one, to the main branch.
adjustmentSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("Adjustment", adjustmentSchema);
