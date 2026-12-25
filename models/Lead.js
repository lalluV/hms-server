const mongoose = require("mongoose");

const LEAD_STATUSES = ["new", "contacted", "trial", "won", "lost"];

/** A free trial request sent from the docmynd.com form. Platform data, not tied to a hospital. */
const leadSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    hospital: { type: String, required: true },
    city: { type: String, default: "" },
    kind: { type: String, default: "" },
    size: { type: String, default: "" },
    start: { type: String, default: "" },
    time: { type: String, default: "" },
    status: { type: String, enum: LEAD_STATUSES, default: "new" },
    note: { type: String, default: "" },
  },
  { timestamps: true, collection: "leads" },
);

leadSchema.index({ status: 1, createdAt: -1 });
leadSchema.index({ createdAt: -1 });

module.exports = mongoose.model("Lead", leadSchema);
module.exports.LEAD_STATUSES = LEAD_STATUSES;
