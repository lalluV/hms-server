const mongoose = require("mongoose");
const { branchPricePlugin } = require("../utils/branchPrices");

const diagnosticSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    diagnosticId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MasterDiagnostic",
      index: true,
      // Optional - for diagnostics created from master
    },
    code: { type: String },
    name: { type: String, required: true },
    deptname: { type: String },
    subdeptname: { type: String },
    description: { type: String },
    mrp: { type: Number },
    price: { type: Number },
    fasting: { type: String },
    reportsIn: { type: String },
    type: { type: String },
    visitType: { type: String },
    /** For type === "Package": catalog tests included in this package */
    includedTests: [mongoose.Schema.Types.Mixed],
    /**
     * Preferred storage: [{ parameterId, order }] linking hospital Parameter.
     * Routes normalize on write and hydrate live Parameter fields on read so
     * Lab Inventory edits reflect on every test. Legacy full snapshots still load.
     * Kept as Mixed for backward compatibility with embedded snapshots.
     */
    parameters: [mongoose.Schema.Types.Mixed],
    testInstructions: [String],
    /** Lab stock used up each time this test is done. */
    reagents: [{ _id: false, item_code: String, name: String, quantity: Number }],
    active: { type: Boolean, default: true },
    isCustom: {
      type: Boolean,
      default: false,
      // true if diagnostic was created without master reference
    },
    modifiedBy: [
      {
        user: String,
        type: { type: String },
        modifiedTime: String,
      },
    ],
  },
  { strict: true, timestamps: true },
);

// Compound index for faster queries
diagnosticSchema.index({ hospitalId: 1, diagnosticId: 1 });
diagnosticSchema.index({ hospitalId: 1, active: 1 });

// Every branch has its own price and its own list.
diagnosticSchema.plugin(branchPricePlugin, { fields: ["price", "mrp"], canLeaveList: true });

module.exports = mongoose.model("Diagnostic", diagnosticSchema);
