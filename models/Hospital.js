const mongoose = require("mongoose");

const hospitalSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    code: {
      type: String,
      required: true,
      unique: true,
      lowercase: true, // Ensure lowercase for subdomain consistency
      trim: true,
      // Validate: alphanumeric, hyphens, underscores only (URL-safe for subdomains)
      validate: {
        validator: function (v) {
          return /^[a-z0-9_-]+$/.test(v);
        },
        message:
          "Hospital code must contain only lowercase letters, numbers, hyphens, and underscores",
      },
    }, // Unique slug for the hospital (used as subdomain identifier)
    address: { type: String },
    city: { type: String },
    state: { type: String },
    zipCode: { type: String },
    phone: { type: String },
    email: { type: String },
    website: { type: String },
    logoUrl: { type: String },
    active: { type: Boolean, default: true },
    subscriptionPlan: { type: String, default: "pro" },
    subscriptionExpiry: { type: Date },
    subscriptionStatus: {
      type: String,
      enum: ["active", "trialing", "past_due", "canceled", "expired"],
      default: "active",
    },
    /** Merges with plan; support can toggle booleans to unlock modules */
    moduleOverrides: { type: mongoose.Schema.Types.Mixed, default: {} },
    /** full = billing in this HMS. clinical = care and reports only. */
    productMode: {
      type: String,
      enum: ["full", "clinical"],
      default: "full",
    },
    settings: {
      currency: { type: String, default: "INR" },
      timezone: { type: String, default: "Asia/Kolkata" },
      dateFormat: { type: String, default: "DD-MM-YYYY" },
      /** Primary hospital GSTIN on printed bills */
      gstNumber: { type: String },
      /** Pharmacy unit GSTIN when different from hospital */
      pharmacyGstNumber: { type: String },
      panNumber: { type: String },
      drugLicenseNumber: { type: String },
      labLicenseNumber: { type: String },
      /** A doctor approves these reports before they are sent */
      labApproval: { type: Boolean, default: false },
      radiologyApproval: { type: Boolean, default: false },
      cardiologyApproval: { type: Boolean, default: false },
      /** The usual doctor for each: { lab, radiology, cardiology }, staff ids */
      reportApprovers: { type: mongoose.Schema.Types.Mixed },
      /** Shown above footer disclaimer on receipts */
      receiptFooterNote: { type: String },
      /** Bill Print Configuration (TatvaPractice / modern clinic format) */
      billPrintSettings: { type: mongoose.Schema.Types.Mixed, default: {} },
      /** PRO bonus: extra share after monthly bills cross the threshold */
      proCommission: {
        threshold: { type: Number, default: 500000 },
        bonusPercentage: { type: Number, default: 5 },
      },
      /** Usual share of each kind of referrer, 0 to 1 for each department */
      referralShares: { type: mongoose.Schema.Types.Mixed },
      /** Daily report on WhatsApp */
      dailyDigest: {
        enabled: { type: Boolean, default: false },
        recipients: [
          {
            name: { type: String },
            phone: { type: String, required: true },
            role: { type: String, default: "Owner" },
          },
        ],
        scheduledTime: { type: String, default: "21:00" }, // 24-hr format HH:mm
        lastSentDate: { type: String }, // YYYY-MM-DD
        claimedDate: { type: String }, // YYYY-MM-DD, atomic send lock across instances
        lastSentAt: { type: Date },
        failure: { type: mongoose.Schema.Types.Mixed }, // { date, tries, message } of the last report not sent
      },
    },
    // Tenant Database Fields
    /** "shared" = data in hms_shared (multi-tenant); "isolated" = dedicated hms_hospital_{id} DB */
    tenancyMode: {
      type: String,
      enum: ["shared", "isolated"],
      default: "isolated",
    },
    databaseName: { type: String }, // Name of the tenant database
    databaseStatus: {
      type: String,
      enum: ["pending", "provisioning", "active", "error", "migrating"],
      default: "pending",
    },
    databaseProvisionedAt: { type: Date },
    databaseUrl: { type: String }, // Optional: if using separate connection strings
    databaseStats: {
      collections: { type: Number },
      dataSize: { type: Number },
      storageSize: { type: Number },
      lastUpdated: { type: Date },
    },
    createdBy: { type: String }, // Super Admin ID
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

module.exports = mongoose.model("Hospital", hospitalSchema);
