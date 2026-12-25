const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const diagnosticsReceiptSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    receiptId: { type: String, required: true },
    patientId: { type: String },
    patientName: { type: String },
    patientPhone: { type: String },
    doctorData: { type: Object },

    // Visit / stay scope (Phase B)
    visitType: { type: String, default: null },
    prescriptionId: { type: String, default: null },
    admissionId: { type: String, default: null },
    /** Hospital IP number snapshot for IP/ER reports (compliance prints). */
    ipNumber: { type: String, default: null },

    items: [mongoose.Schema.Types.Mixed], // Flexible schema to support both lab-sale and lab-purchase items
    totalAmount: { type: Number },
    baseTotalAmount: { type: Number },
    discount: { type: Number },
    paymentStatus: { type: String },
    /** Clinical mode: report row with no charge. Stays valid after upgrade to full. */
    billingSkipped: { type: Boolean, default: false },
    paymentType: { type: String },
    paymentSplit: { type: Object },
    overallStatus: { type: String },
    sampleCollectedAt: { type: Date },
    sampleCollectedBy: { type: String },
    totalTests: { type: Number },
    completedTests: { type: Number },
    type: { type: String },
    cancelledAt: { type: Date },
    returnReceiptId: { type: String },
    originalReceiptId: { type: String },
    returnedAmount: { type: Number },
    returnedQty: { type: mongoose.Schema.Types.Mixed },
    returnVersion: { type: Number },
    refundAmount: { type: Number },
    returnReason: { type: String },
    /** Tells a repeated save from a new bill. */
    requestId: { type: String },
    /** Ward request this bill came from. */
    indentId: { type: String },
    /** Number on the tube label, e.g. 261223-0001. */
    sampleNo: { type: String },
    sampleRejections: [{ _id: false, reason: String, by: String, at: Date, sampleNo: String }],
    /** A doctor's approval for each section: lab, radiology, cardiology (utils/reportApproval.js) */
    approvals: { type: mongoose.Schema.Types.Mixed },
    /** A finished report on this bill waits for a doctor */
    approvalWaiting: { type: Boolean },
    /** Last time the report went to the patient */
    reportSentAt: { type: Date },
    /** Every value that replaced an earlier one. */
    resultHistory: [
      {
        _id: false, test: String, parameter: String,
        from: mongoose.Schema.Types.Mixed, to: mongoose.Schema.Types.Mixed,
        reason: String, by: String, at: Date,
      },
    ],
    criticalNotices: [{ _id: false, informed: String, note: String, by: String, at: Date }],
    /** Tests whose reagents were already taken from stock. */
    reagentsDone: { type: [String], default: undefined },
    /** Stock used up by these tests. `short` is what the stock could not cover. */
    reagentUsage: [
      { _id: false, test: String, item_code: String, name: String, quantity: Number, short: Number, cost: Number, at: Date },
    ],

    // Patient snapshot (used by both HMS and mobile; mobile sends for display without fetch)
    patientGender: { type: String },
    patientAge: { type: String },
    patientEmail: { type: String },
    accountPhone: { type: String }, // Link to DiagnosticsUser account (mobile)

    // Mobile app booking / appointment
    slotDate: { type: String },
    slotTime: { type: String },
    appointmentDate: { type: String },
    appointmentTime: { type: String },
    bookingType: { type: String },

    // Mobile app address
    address: { type: String },
    area: { type: String },
    city: { type: String },
    flatNo: { type: String },
    addressLabel: { type: String },
    coordinates: { type: mongoose.Schema.Types.Mixed },

    // Mobile app phlebotomist / branch
    phlebotomist: { type: String },
    phlebotomistId: { type: String },
    phlebotomistNumber: { type: String },

    // Purchase specific
    vendorData: { type: mongoose.Schema.Types.Mixed },
    payment: { type: String },
    paid: { type: String },
    due: { type: String },
    paymentMethod: { type: String },
    paymentReference: { type: String },
    dueDate: { type: String },
    /** Part of a purchase return that only reduced an unpaid bill. */
    setOff: { type: Number },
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

    modifiedBy: [
      {
        user: String,
        type: { type: String },
        modifiedTime: String,
        action: String,
      },
    ],
  },
  { strict: true, timestamps: true },
);

// Optional branch (location); records without one belong to the main branch.
diagnosticsReceiptSchema.plugin(branchFieldPlugin);

// Bill numbers are unique within a hospital, not across all of them.
diagnosticsReceiptSchema.index({ hospitalId: 1, receiptId: 1 }, { unique: true });
diagnosticsReceiptSchema.index({ hospitalId: 1, approvalWaiting: 1 }, { partialFilterExpression: { approvalWaiting: true } });

diagnosticsReceiptSchema.index(
  { hospitalId: 1, requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: "string" } } },
);

const DiagnosticsReceipt = mongoose.model(
  "DiagnosticsReceipt",
  diagnosticsReceiptSchema,
);

module.exports = DiagnosticsReceipt;
