const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const advanceReceiptSchema = new mongoose.Schema(
  {
    receiptId: { type: String, required: true },
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    patientId: { type: String, required: true },
    patientName: { type: String },
    patientPhone: { type: String },
    advanceAmount: { type: Number, required: true },
    totalAmount: { type: Number },
    remarks: { type: String },
    paymentStatus: { type: String },
    type: { type: String, default: "advance" },
    receiptType: { type: String },
    discount: { type: Number, default: 0 },
    insurance: { type: Number, default: 0 },
    totalBill: { type: Number, default: 0 },
    totalBillAfterDiscount: { type: Number, default: 0 },
    totalPaid: { type: Number, default: 0 },
    wardCharges: { type: Number, default: 0 },
    consultationCharges: { type: Number, default: 0 },
    investigationCharges: { type: Number, default: 0 },
    procedureCharges: { type: Number, default: 0 },
    serviceCharges: { type: Number, default: 0 },
    pharmacyCharges: { type: Number, default: 0 },
    dischargeDate: { type: String },
    paymentMethod: { type: String },
    /** Money from the insurer after discharge, and what it refused to pay. */
    insurancePayments: [
      {
        _id: false,
        amount: Number,
        disallowed: Number,
        method: { type: String },
        reference: String,
        paidAt: Date,
        by: String,
      },
    ],
    /** Sequential number issued once, when the final bill is saved. */
    billNumber: { type: String },

    // Visit / stay scope (Phase B) — advances usually attach to IP stay
    visitType: { type: String, default: null },
    prescriptionId: { type: String, default: null },
    admissionId: { type: String, default: null },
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
advanceReceiptSchema.plugin(branchFieldPlugin);

// One receipt number per hospital, so a double submit cannot record twice.
advanceReceiptSchema.index({ hospitalId: 1, receiptId: 1 }, { unique: true });

module.exports = mongoose.model("AdvanceReceipt", advanceReceiptSchema);
