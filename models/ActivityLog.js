const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

/**
 * Who did which important action to which record. Rows are kept short: the
 * names of what changed, with old and new values only for results, medicines,
 * diagnosis and amounts. No route edits or deletes them; the database removes
 * them after KEEP_DAYS.
 */
const KEEP_DAYS = 365;
const activityLogSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    at: { type: Date, default: Date.now },
    firstAt: { type: Date, default: Date.now },
    // Autosaves by one person in one sitting are kept as a single row.
    saves: { type: Number, default: 1 },
    actor: { id: String, name: String, role: String },
    area: { type: String, required: true },
    action: { type: String, required: true },
    recordId: { type: String },
    umr: { type: String },
    patientName: { type: String },
    detail: { type: String },
    changes: [
      {
        _id: false,
        field: String,
        from: String,
        to: String,
      },
    ],
    moreChanges: { type: Number, default: 0 },
  },
  { strict: true },
);

activityLogSchema.index({ at: 1 }, { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60 });
activityLogSchema.index({ hospitalId: 1, at: -1 });
activityLogSchema.index({ hospitalId: 1, umr: 1, at: -1 });
activityLogSchema.index({ hospitalId: 1, recordId: 1, at: -1 });

// Belongs to the branch it was made in; without one, to the main branch.
activityLogSchema.plugin(branchFieldPlugin, { branchOptional: true });

module.exports = mongoose.model("ActivityLog", activityLogSchema);
