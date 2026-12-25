const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const consultationSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    patientId: {
      type: String,
      ref: "Patient",
      required: true,
    },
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
    receiptId: { type: String },
    paymentStatus: { type: String, default: "pending" },
    paymentType: { type: String },
    type: { type: String },
    discount: { type: Number },
    paymentSplit: { type: mongoose.Schema.Types.Mixed }, // Or specific object structure if consistent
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
    createdAt: { type: String },
    updatedAt: { type: String },
  },
  { strict: false, timestamps: true }
);

consultationSchema.index(
  { hospitalId: 1, receiptId: 1 },
  { unique: true, partialFilterExpression: { receiptId: { $type: "string" } } },
);

consultationSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("Consultation", consultationSchema);
