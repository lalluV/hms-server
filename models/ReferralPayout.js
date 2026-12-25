const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

/** Money paid to one referrer, and the visits, stays and bonuses it was for. */
const referralPayoutSchema = new mongoose.Schema(
  {
    hospitalId: { type: mongoose.Schema.Types.ObjectId, ref: "Hospital", required: true },
    /** RP-2627-00001 */
    payoutNo: { type: String },
    earnerType: { type: String, required: true },
    earnerId: { type: String, required: true },
    earnerName: { type: String },
    amount: { type: Number, required: true },
    /** What each row was paid. A minus takes back what was paid extra earlier. */
    lines: [
      {
        _id: false,
        key: String,
        patientName: String,
        UMRNo: String,
        label: String,
        billed: Number,
        amount: Number,
      },
    ],
    /** YYYY-MM-DD in the hospital's timezone. */
    date: { type: String, required: true },
    method: { type: String, default: "" },
    reference: { type: String, default: "" },
    /** Paid before it was recorded here, so accounts gets no new expense. */
    alreadyPaid: { type: Boolean, default: false },
    expenseId: { type: mongoose.Schema.Types.ObjectId, default: null },
    voucherNo: { type: String, default: "" },
    paidBy: { type: String },
    requestId: { type: String },
    /** This referrer's 1st, 2nd… payment: two people paying together cannot both save. */
    turn: { type: Number, required: true },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String },
    cancelReason: { type: String },
  },
  { strict: true, timestamps: true },
);

referralPayoutSchema.index({ hospitalId: 1, earnerType: 1, earnerId: 1, turn: 1 }, { unique: true });
referralPayoutSchema.index(
  { hospitalId: 1, payoutNo: 1 },
  { unique: true, partialFilterExpression: { payoutNo: { $type: "string" } } },
);
referralPayoutSchema.index(
  { hospitalId: 1, requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: "string" } } },
);

// Belongs to the branch it was made in; without one, to the main branch.
referralPayoutSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("ReferralPayout", referralPayoutSchema);
