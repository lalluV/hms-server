const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const pharmacyReceiptSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    receiptId: { type: String },
    // Sent by the billing screen; the same request can never bill twice.
    requestId: { type: String },
    items: [mongoose.Schema.Types.Mixed],
    totalAmount: { type: Number },
    baseTotalAmount: { type: Number },
    paymentStatus: { type: String },
    status: { type: String },
    paymentType: { type: String },
    type: { type: String },
    pharmacy: { type: String, default: "pharmacy1" },
    discount: { type: Number },
    paymentSplit: { type: mongoose.Schema.Types.Mixed }, // Or specific object structure if consistent
    description: { type: String },

    // Purchase specific
    vendorData: { type: mongoose.Schema.Types.Mixed },
    payment: { type: String },
    paid: { type: String },
    due: { type: String },
    paymentMethod: { type: String },
    paymentReference: { type: String },
    dueDate: { type: String },

    // Returns: link on the return bill, running totals on the original bill
    originalReceiptId: { type: String },
    returnedAmount: { type: Number },
    returnedQty: { type: mongoose.Schema.Types.Mixed },
    returnVersion: { type: Number },
    // On a return: the part taken off an unpaid bill instead of being paid back
    setOff: { type: Number },
    // Money received (or paid to the supplier) after the bill was raised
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

    // Sale specific
    patientId: { type: String },
    patientName: { type: String },
    patientPhone: { type: String },
    doctorData: { type: mongoose.Schema.Types.Mixed },

    // Visit / stay scope (Phase B)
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
pharmacyReceiptSchema.plugin(branchFieldPlugin);

// One bill per request and one bill per number in each hospital.
pharmacyReceiptSchema.index(
  { hospitalId: 1, requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: "string" } } },
);
pharmacyReceiptSchema.index(
  { hospitalId: 1, receiptId: 1 },
  { unique: true, partialFilterExpression: { receiptId: { $type: "string" } } },
);

module.exports = mongoose.model("PharmacyReceipt", pharmacyReceiptSchema);
