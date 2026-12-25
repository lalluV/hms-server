const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const expenseSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    /** EXP-2627-00001; entries made before numbering have none. */
    voucherNo: { type: String },
    category: { type: String, required: true },
    amount: { type: Number, required: true },
    /** Day the expense belongs to, YYYY-MM-DD. Without one, the day it was entered. */
    expenseDate: { type: String, default: null },
    paidTo: { type: String },
    billNo: { type: String },
    paymentStatus: { type: String },
    paymentMethod: { type: String },
    paymentReference: { type: String },
    dueDate: { type: String },
    /** Money paid later on an expense entered as unpaid. */
    payments: [
      {
        _id: false,
        amount: Number,
        method: { type: String },
        reference: String,
        paidAt: Date,
        by: String,
      },
    ],
    /** "stock": medicine used inside the hospital, a cost no money was paid for. */
    source: { type: String },
    remarks: { type: String },
    createdAtOriginal: { type: String },
    description: { type: String },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String },
    cancelReason: { type: String },
    modifiedBy: [
      {
        user: String,
        type: { type: String },
        modifiedTime: String,
      },
    ],
  },
  { strict: true, timestamps: true }
);

// Optional branch (location); records without one belong to the main branch.
expenseSchema.plugin(branchFieldPlugin);

expenseSchema.index(
  { hospitalId: 1, voucherNo: 1 },
  { unique: true, partialFilterExpression: { voucherNo: { $type: "string" } } },
);

module.exports = mongoose.model("Expense", expenseSchema);
