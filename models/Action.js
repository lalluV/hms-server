const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const actionSchema = new mongoose.Schema(
  {
    receiptId: { type: String, required: true },
    /** Sent by the billing screen, so the same save is never recorded twice. */
    requestId: { type: String },
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    patientId: { type: String, required: true },
    patientName: { type: String },
    patientPhone: { type: String },

    // Visit / stay scope (Phase B)
    visitType: { type: String, default: null },
    prescriptionId: { type: String, default: null },
    admissionId: { type: String, default: null },

    items: [mongoose.Schema.Types.Mixed],
    totalAmount: { type: Number },
    baseTotalAmount: { type: Number },
    doctorData: { type: mongoose.Schema.Types.Mixed },
    paymentStatus: { type: String },
    paymentType: { type: String },
    type: { type: String, default: "action" },
    discount: { type: Number, default: 0 },
    paymentSplit: {
      UPI: { type: Number, default: 0 },
      cash: { type: Number, default: 0 },
      card: { type: Number, default: 0 },
      bank_transfer: { type: Number, default: 0 },
      cheque: { type: Number, default: 0 },
    },
    /** Money received (or paid to the supplier) after the bill was raised. */
    payments: [
      {
        _id: false,
        amount: Number,
        method: { type: String },
        /** "patient" when the patient paid part of a bill sent to the insurer. */
        payer: String,
        reference: String,
        paidAt: Date,
        by: String,
      },
    ],
    /** A cancelled bill stays on record but counts nowhere. */
    cancelledAt: { type: Date, default: null },
    cancellation: {
      reason: String,
      /** Money given back, and how. */
      refund: Number,
      method: { type: String },
      by: String,
      /** Payment status before it was cancelled. */
      statusBefore: String,
    },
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

actionSchema.index(
  { hospitalId: 1, receiptId: 1 },
  { unique: true, partialFilterExpression: { receiptId: { $type: "string" } } },
);

actionSchema.index(
  { hospitalId: 1, requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: "string" } } },
);

actionSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("Action", actionSchema);
