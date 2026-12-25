const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

/** The cash drawer counted at the end of a day. */
const cashClosingSchema = new mongoose.Schema(
  {
    hospitalId: { type: mongoose.Schema.Types.ObjectId, ref: "Hospital", required: true },
    /** Calendar day in the hospital's timezone, YYYY-MM-DD. */
    date: { type: String, required: true },
    opening: { type: Number, default: 0 },
    cashIn: { type: Number, default: 0 },
    cashOut: { type: Number, default: 0 },
    expected: { type: Number, default: 0 },
    counted: { type: Number, required: true },
    difference: { type: Number, default: 0 },
    /** Taken out of the drawer to the bank or safe after counting. */
    deposited: { type: Number, default: 0 },
    /** Left in the drawer: the next day's opening cash. */
    closing: { type: Number, default: 0 },
    notes: { type: String, default: "" },
    closedBy: { type: String, default: "" },
    closedAt: { type: Date },
  },
  { strict: true, timestamps: true },
);

cashClosingSchema.plugin(branchFieldPlugin);
cashClosingSchema.index({ hospitalId: 1, branchId: 1, date: 1 }, { unique: true });

module.exports = mongoose.model("CashClosing", cashClosingSchema);
