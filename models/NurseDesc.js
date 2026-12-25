const mongoose = require("mongoose");
const { branchPricePlugin } = require("../utils/branchPrices");

const nurseDescSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    service_code: { type: String, required: true },
    name: { type: String, required: true },
    category: { type: String, required: true },
    sub_category: { type: String },
    rate: { type: Number, required: true, min: [0, "Rate cannot be negative"] },
    active: { type: Boolean, default: true },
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

// Every branch has its own price and its own list.
nurseDescSchema.plugin(branchPricePlugin, { fields: ["rate"], canLeaveList: true });

module.exports = mongoose.model("NurseDesc", nurseDescSchema);
