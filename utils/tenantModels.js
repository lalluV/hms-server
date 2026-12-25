const mongoose = require("mongoose");
const { branchPatientPlugin } = require("./branchPatients");
const { branchPricePlugin } = require("./branchPrices");

/**
 * Define all tenant model schemas
 * These schemas will be registered with tenant connections dynamically
 */

// Patient Schema
const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

const patientSchema = new mongoose.Schema(
  {
    outsideReports: [mongoose.Schema.Types.Mixed],
    UMRNo: {
      type: String,
      required: false,
    },
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    name: { type: String, required: true },
    gender: { type: String, required: true },
    age: { type: String, required: true },
    phone: { type: String, required: true },
    email: { type: String },
    street_address: { type: String },
    city: { type: String },
    state: { type: String },
    postal_code: { type: String },
    country: { type: String, default: "India" },
    emergency_contact_name: { type: String },
    emergency_contact_relationship: { type: String },
    emergency_phone: { type: String },
    emergency_email: { type: String },
    emergency_signature: { type: String },

    // Permanent Baseline Medical History
    allergiesHistory: { type: String },
    pastMedicalHistory: { type: String },
    pastMedications: { type: String },
    personalHistory: {
      alcohol: { type: Boolean, default: false },
      smoking: { type: Boolean, default: false },
      illicitDrugs: { type: Boolean, default: false },
      habitsNil: { type: Boolean, default: false },
      other: { type: String },
      maritalStatus: { type: String },
      familyHistory: { type: String },
    },

    // Registration & Audit
    registered_by: { type: String },
    registration_date: { type: String },
    publicRegistrationKey: { type: String },
    appointment_date: { type: String },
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

patientSchema.plugin(branchPatientPlugin);
patientSchema.index({ hospitalId: 1, phone: 1 });
patientSchema.index({ hospitalId: 1, UMRNo: 1 }, { unique: true });
patientSchema.index({ hospitalId: 1, name: 1 });
patientSchema.index(
  { hospitalId: 1, publicRegistrationKey: 1 },
  {
    unique: true,
    // sparse has no effect on a compound index whose hospitalId is always set,
    // so every patient without a key would collide on null.
    partialFilterExpression: { publicRegistrationKey: { $type: "string" } },
    name: "hospitalId_publicRegistrationKey_partial_unique",
  },
);

// Pre-save middleware for UMR number generation.
// The sequence is per hospital so shared-database clinics do not collide.
patientSchema.pre("save", async function (next) {
  if (!this.isNew || this.UMRNo) return next();
  try {
    const Counter = this.db.model("Counter");
    const counterId = `UMRNo:${this.hospitalId}`;
    const existing = await Counter.findById(counterId).lean();
    if (!existing) {
      const latest = await this.constructor
        .findOne({ hospitalId: this.hospitalId, UMRNo: /^UMR\d+$/ })
        .sort({ UMRNo: -1 })
        .select("UMRNo")
        .lean();
      const floor = latest?.UMRNo
        ? parseInt(String(latest.UMRNo).replace(/\D/g, ""), 10) || 0
        : 0;
      await Counter.updateOne(
        { _id: counterId },
        { $max: { seq: floor } },
        { upsert: true },
      );
    }
    const counter = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { new: true },
    );
    this.UMRNo = `UMR${String(counter.seq).padStart(8, "0")}`;
    next();
  } catch (error) {
    next(error);
  }
});

// Staff Schema
const staffSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    userId: { type: String },
    password: { type: String },
    loginPassword: { type: String, select: false },
    name: { type: String, required: true },
    email: { type: String },
    phone: { type: String },
    gender: { type: String },
    dateOfBirth: { type: String },
    joinDate: { type: String },
    location: { type: String },
    position: { type: String },
    qualification: { type: String },
    specialization: { type: String },
    active: { type: Boolean, default: true },
    type: { type: String, required: true },
    department: { type: String },
    imgUrl: { type: String },
    signatureUrl: { type: String },
    passwordChangedAt: { type: Date },
    passwordKeepIat: { type: Number },
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    opCharges: { type: String },
    ipCharges: { type: String },
    licenseNumber: { type: String },
    labCertification: { type: String },
    adminLevel: { type: String },
    receptionistId: { type: String },
    accountantId: { type: String },
    hrManagerId: { type: String },
    itSupportId: { type: String },
    // Branches this staff member may work in. Empty / missing = all branches.
    branchIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Branch" }],
    createdAt: { type: String },
    createdAtOriginal: { type: String },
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

// A doctor can charge a different fee in each branch.
staffSchema.plugin(branchPricePlugin, { fields: ["opCharges", "ipCharges"] });

// Staff IDs only need to be unique inside one hospital.
staffSchema.index({ hospitalId: 1, id: 1 }, { unique: true });
staffSchema.index(
  { hospitalId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { userId: { $type: "string" } } },
);


/**
 * Drop indexes that break shared-database registration:
 * - UMRNo unique by itself (collides across hospitals)
 * - hospitalId + publicRegistrationKey unique without a partial filter
 *   (every patient with a null key collides)
 */
async function dropLegacyGlobalUmrIndex(connection) {
  const Patient = connection.models.Patient;
  if (!Patient) return;
  try {
    const indexes = await Patient.collection.indexes();
    const legacy = (indexes || []).filter((idx) => {
      if (!idx.unique || !idx.key || idx.name === "_id_") return false;
      const keys = Object.keys(idx.key);
      if (keys.length === 1 && idx.key.UMRNo === 1) return true;
      const isPublicKey =
        idx.name === "hospitalId_publicRegistrationKey_unique" ||
        (keys.length === 2 &&
          idx.key.hospitalId === 1 &&
          idx.key.publicRegistrationKey === 1 &&
          !idx.partialFilterExpression);
      return isPublicKey;
    });
    for (const idx of legacy) {
      console.log(
        `Dropping legacy patients index ${idx.name} on ${connection.name || "tenant"}`,
      );
      await Patient.collection.dropIndex(idx.name);
    }
  } catch (err) {
    if (err?.code === 27 || err?.codeName === "IndexNotFound") return;
    console.warn("Legacy patient index drop skipped:", err.message);
  }
}

/**
 * Register all tenant models with a given connection
 * @param {mongoose.Connection} connection - Tenant database connection
 */
function registerTenantModels(connection) {
  // Register Counter model (needed for UMR generation)
  if (!connection.models.Counter) {
    connection.model("Counter", counterSchema);
  }

  // Register Patient model
  if (!connection.models.Patient) {
    connection.model("Patient", patientSchema);
    dropLegacyGlobalUmrIndex(connection);
  } else {
    const patientModel = connection.models.Patient;
    if (!patientModel.schema.paths.publicRegistrationKey) {
      patientModel.schema.add({
        publicRegistrationKey: { type: String },
      });
      patientModel.schema.index(
        { hospitalId: 1, publicRegistrationKey: 1 },
        {
          unique: true,
          partialFilterExpression: { publicRegistrationKey: { $type: "string" } },
          name: "hospitalId_publicRegistrationKey_partial_unique",
        },
      );
    }
    if (!patientModel.schema.paths.procedures) {
      patientModel.schema.add({
        procedures: [mongoose.Schema.Types.Mixed],
      });
    }
    if (!patientModel.schema.paths.insulinChart) {
      patientModel.schema.add({
        insulinChart: [mongoose.Schema.Types.Mixed],
      });
    }
    if (!patientModel.schema.paths.dischargeMedications) {
      patientModel.schema.add({
        dischargeDate: { type: String },
        dischargeTime: { type: String },
        lengthOfStay: { type: Number, default: 1 },
        dischargeCondition: { type: String, default: "Stable" },
        dischargeDestination: { type: String, default: "Home" },
        dischargeTo: { type: String },
        finalDiagnosis: { type: String },
        hospitalCourse: { type: String },
        dischargeInstructions: { type: String },
        dangerSigns: { type: String },
        followUpPlan: { type: String },
        counselling: { type: String },
        summarySections: [mongoose.Schema.Types.Mixed],
        dischargeMedications: [mongoose.Schema.Types.Mixed],
        repeatLabs: [mongoose.Schema.Types.Mixed],
        procedures: [mongoose.Schema.Types.Mixed],
        dischargeVitals: mongoose.Schema.Types.Mixed,
        dischargeSummary: { type: String },
        dischargeSummaryType: { type: String, default: "standard" },
        dischargeSummaryTimestamp: { type: Date },
        signedVersions: [mongoose.Schema.Types.Mixed],
        dischargeSummaryStatus: { type: String, default: "draft" },
        dischargeSummaryMeta: mongoose.Schema.Types.Mixed,
      });
    }
    dropLegacyGlobalUmrIndex(connection);
    // ERA personal history extensions (safe to re-add)
    const ph = patientModel.schema.path("personalHistory");
    if (ph?.schema && !ph.schema.paths.maritalStatus) {
      ph.schema.add({
        maritalStatus: { type: String },
        familyHistory: { type: String },
      });
    }
    if (ph?.schema && !ph.schema.paths.habitsNil) {
      ph.schema.add({ habitsNil: { type: Boolean, default: false } });
    }
  }

  // Register Staff model
  if (!connection.models.Staff) {
    require("./staffStatusCache").watch(staffSchema);
    connection.model("Staff", staffSchema);
  } else {
    if (!connection.models.Staff.schema.paths.loginPassword) {
      connection.models.Staff.schema.add({
        loginPassword: { type: String, select: false },
      });
    }
    if (!connection.models.Staff.schema.paths.branchIds) {
      connection.models.Staff.schema.add({
        branchIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Branch" }],
      });
    }
  }

  // Register all other tenant models from their model files
  // This prevents "Schema hasn't been registered" errors
  const modelFiles = [
    { name: "Consultation", path: "../models/Consultation" },
    { name: "Diagnostic", path: "../models/Diagnostic" },
    { name: "PharmacyInventory", path: "../models/PharmacyInventory" },
    { name: "LabInventory", path: "../models/LabInventory" },
    { name: "Appointment", path: "../models/Appointment" },
    { name: "Department", path: "../models/Department" },
    { name: "Ward", path: "../models/Ward" },
    { name: "Shift", path: "../models/Shift" },
    { name: "Leave", path: "../models/Leave" },
    { name: "Holiday", path: "../models/Holiday" },
    { name: "Expense", path: "../models/Expense" },
    { name: "CashClosing", path: "../models/CashClosing" },
    { name: "ReferralPayout", path: "../models/ReferralPayout" },
    { name: "Adjustment", path: "../models/Adjustment" },
    { name: "PharmacyReceipt", path: "../models/PharmacyReceipt" },
    { name: "DiagnosticsReceipt", path: "../models/DiagnosticsReceipt" },
    { name: "AdvanceReceipt", path: "../models/AdvanceReceipt" },
    { name: "Consent", path: "../models/Consent" },
    { name: "ConsentTemplate", path: "../models/ConsentTemplate" },
    {
      name: "ClinicalOrderPackage",
      path: "../models/ClinicalOrderPackage",
    },
    { name: "ClinicalCase", path: "../models/ClinicalCase" },
    { name: "InsuranceCompany", path: "../models/InsuranceCompany" },
    { name: "InsuranceTariff", path: "../models/InsuranceTariff" },
    { name: "InsuranceExclusion", path: "../models/InsuranceExclusion" },
    { name: "InsuranceSettings", path: "../models/InsuranceSettings" },
    { name: "InsuranceClaim", path: "../models/InsuranceClaim" },
    { name: "Vendor", path: "../models/Vendor" },
    { name: "Stamp", path: "../models/Stamp" },
    { name: "NurseDesc", path: "../models/NurseDesc" },
    { name: "Action", path: "../models/Action" },
    { name: "IndentStore", path: "../models/IndentStore" },
    { name: "DiagnosticsUser", path: "../models/DiagnosticsUser" },
    { name: "PatientCommissionLink", path: "../models/PatientCommissionLink" },
    { name: "Parameter", path: "../models/Parameter" },
    { name: "Prescription", path: "../models/Prescription" },
    { name: "IPAdmission", path: "../models/IPAdmission" },
    { name: "DischargeSummary", path: "../models/DischargeSummary" },
    { name: "DischargeDraft", path: "../models/DischargeDraft" },
    { name: "Branch", path: "../models/Branch" },
    { name: "Certificate", path: "../models/Certificate" },
    { name: "ActivityLog", path: "../models/ActivityLog" },
  ];

  // Register each model if not already registered
  for (const { name, path } of modelFiles) {
    if (!connection.models[name]) {
      try {
        // Require the model file (it's a compiled Mongoose model)
        const Model = require(path);

        // Extract the schema from the compiled model
        // Mongoose models have a .schema property that contains the original schema
        if (Model && Model.schema) {
          connection.model(name, Model.schema);
          // console.log(`✅ Registered model: ${name}`);
        } else {
          console.warn(`⚠️  Model ${name} doesn't have a schema property`);
        }
      } catch (error) {
        // Model file doesn't exist or has errors - skip it
        // This is not critical - the app will continue to work
        console.warn(`⚠️  Could not register model ${name}: ${error.message}`);
      }
    }
  }

  return connection;
}

/**
 * Get a list of all tenant model names
 * These are the models that should exist in tenant databases
 */
const TENANT_MODELS = [
  "Patient",
  "Staff",
  "Consultation",
  "Diagnostic",
  "PharmacyInventory",
  "LabInventory",
  "Appointment",
  "Department",
  "Ward",
  "Shift",
  "Leave",
  "Holiday",
  "Expense",
  "CashClosing",
  "ReferralPayout",
  "Adjustment",
  "PharmacyReceipt",
  "DiagnosticsReceipt",
  "AdvanceReceipt",
  "Consent",
  "ConsentTemplate",
  "ClinicalOrderPackage",
  "ClinicalCase",
  "InsuranceCompany",
  "InsuranceTariff",
  "InsuranceExclusion",
  "InsuranceSettings",
  "InsuranceClaim",
  "Vendor",
  "Stamp",
  "NurseDesc",
  "Action",
  "IndentStore",
  "DiagnosticsUser",
  "PatientCommissionLink",
  "Parameter",
  "Prescription",
  "IPAdmission",
  "DischargeSummary",
  "DischargeDraft",
  "Branch",
  "Certificate",
  "ActivityLog",
];

/**
 * Helper function to get a model from a tenant connection
 * @param {mongoose.Connection} connection - Tenant database connection
 * @param {string} modelName - Name of the model to get
 * @returns {mongoose.Model} The model instance
 */
function getTenantModel(connection, modelName) {
  if (!connection) {
    throw new Error("Tenant connection is required");
  }

  if (!connection.models[modelName]) {
    throw new Error(
      `Model ${modelName} is not registered on this connection. Please check registerTenantModels().`,
    );
  }

  return connection.models[modelName];
}

module.exports = {
  registerTenantModels,
  dropLegacyGlobalUmrIndex,
  getTenantModel,
  TENANT_MODELS,
  // Export schemas for reference
  schemas: {
    counterSchema,
    patientSchema,
    staffSchema,
    prescriptionSchema: require("../models/Prescription").schema,
    ipAdmissionSchema: require("../models/IPAdmission").schema,
  },
};
