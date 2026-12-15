const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const wardSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    wardName: { type: String, required: true },
    wardId: { type: String, required: true },
    price: { type: Number, required: true },
    status: { type: String, default: "active" },
    beds: [
      {
        bed: String,
        status: { type: String, default: "Empty" },
        UMRNo: String,
        name: String,
        age: String,
        gender: String,
      },
    ],
    updatedAt: { type: String },
    createdAt: { type: String },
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
wardSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("Ward", wardSchema);
