const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { signToken } = require("../utils/jwt");
const Staff = require("../models/Staff");
const Hospital = require("../models/Hospital");
const auth = require("../middleware/auth");
const { resolveTenantConnection } = require("../utils/tenantRouter");
const { listBranchesForStaff } = require("../utils/branchScope");

/** Branches the staff member can switch to; never fails the auth flow. */
async function safeStaffBranches(conn, hospital, staff) {
  try {
    return await listBranchesForStaff(
      conn,
      String(hospital._id || hospital.id),
      staff?.branchIds || [],
      { address: hospital.address, phone: hospital.phone },
    );
  } catch (err) {
    console.error("Branch lookup failed:", err.message);
    return [];
  }
}
const {
  toClientPayloadFromHospital,
} = require("../services/entitlementsService");
const { hasPermission, normalizeRole } = require("../config/rolePermissions");
const { writeAuditLog } = require("../utils/auditLog");
const { diffRecords } = require("../utils/activityDiff");
const { recordActivity } = require("../middleware/activityLogger");
const { checkHospitalDetails, hospitalProfile, PROFILE_FIELDS } = require("../utils/hospitalDetails");
const {
  extractSubdomain,
  requireSubdomain,
} = require("../middleware/subdomain");
const { createRateLimiter } = require("../middleware/rateLimiter");

// Strict auth rate limiter: max 25 attempts per 15-minute window per IP
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  skipSuccessfulRequests: true,
  message: { message: "Too many authentication attempts. Please try again in 15 minutes." },
});

// Per-account limiter (IP-independent) to stop distributed password guessing.
const accountLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) =>
    `acct:${req.hospitalCode || "-"}:${String(req.body?.userId || "").toLowerCase().slice(0, 100)}`,
  message: { message: "Too many failed attempts for this account. Please try again in 15 minutes." },
});

const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 12);
const { MIN_PASSWORD_LENGTH, findByLogin } = require("../utils/staffDetails");
// Equalises response time when the user does not exist (prevents user enumeration).
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);

function isNonEmptyString(v, max = 200) {
  return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}

// @route   POST api/auth/register-hospital
// @desc    Register a new hospital and SuperAdmin Staff user
// @access  Public
router.post("/register-hospital", authLimiter, async (req, res) => {
  try {
    if (process.env.ALLOW_SELF_SERVE_SIGNUP !== "true") {
      return res.status(403).json({ message: "Self-service registration is disabled" });
    }
    const {
      // Hospital data
      hospitalName,
      hospitalCode,
      hospitalAddress,
      hospitalCity,
      hospitalPhone,
      hospitalEmail,
      // Staff/SuperAdmin data
      adminUsername,
      adminEmail,
      adminPassword,
      staffUserId, // Optional, defaults to adminUsername if not provided
    } = req.body;

    // Validate required fields
    if (!hospitalName) {
      return res
        .status(400)
        .json({ message: "Hospital name is required" });
    }

    // If hospitalCode not provided, auto-generate from hospitalName with 4-digit code
    let codeToUse = hospitalCode;
    if (!codeToUse && hospitalName) {
      const cleanSlug = hospitalName
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9\s-]/g, "")
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 24);
      codeToUse = `${cleanSlug || "hospital"}-${Math.floor(1000 + Math.random() * 9000)}`;
    }

    if (
      !isNonEmptyString(hospitalName) ||
      !isNonEmptyString(adminUsername, 100) ||
      !isNonEmptyString(adminEmail) ||
      typeof adminPassword !== "string"
    ) {
      return res
        .status(400)
        .json({ message: "Admin username, email, and password are required" });
    }
    if (adminPassword.length < MIN_PASSWORD_LENGTH || adminPassword.length > 128) {
      return res.status(400).json({
        message: `Password must be ${MIN_PASSWORD_LENGTH}-128 characters`,
      });
    }
    if (hospitalCode !== undefined && typeof hospitalCode !== "string") {
      return res.status(400).json({ message: "Invalid hospital code" });
    }
    if (staffUserId !== undefined && !isNonEmptyString(staffUserId, 100)) {
      return res.status(400).json({ message: "Invalid staff user ID" });
    }

    // Normalize hospital code for subdomain use (lowercase, trimmed)
    const normalizedCode = codeToUse.toLowerCase().trim();

    // Validate hospital code format (alphanumeric, hyphens, underscores only - URL-safe for subdomains)
    const codePattern = /^[a-z0-9_-]+$/;
    if (!codePattern.test(normalizedCode)) {
      return res.status(400).json({
        message:
          "Hospital code must contain only lowercase letters, numbers, hyphens, and underscores (used as subdomain identifier)",
      });
    }

    // Check if hospital with same code already exists
    const existingHospital = await Hospital.findOne({ code: normalizedCode });
    if (existingHospital) {
      return res
        .status(400)
        .json({ message: "Hospital with this code already exists" });
    }

    // Use provided staffUserId or default to adminUsername
    const finalStaffUserId = staffUserId || adminUsername;

    // Check if staff user with same userId already exists
    const existingStaff = await Staff.findOne({ userId: finalStaffUserId });
    if (existingStaff) {
      return res.status(400).json({
        message: `Staff user with ID "${finalStaffUserId}" already exists`,
      });
    }

    // Check if staff user with same email already exists
    const existingStaffEmail = await Staff.findOne({ email: adminEmail });
    if (existingStaffEmail) {
      return res
        .status(400)
        .json({ message: "Staff user with this email already exists" });
    }

    // Create Hospital first
    let hospital;
    try {
      hospital = new Hospital({
        name: hospitalName,
        code: normalizedCode, // Use normalized code for subdomain compatibility
        address: hospitalAddress,
        city: hospitalCity,
        phone: hospitalPhone,
        email: hospitalEmail,
        // Self-serve registrations default to shared tenancy (instant, no DB provisioning)
        tenancyMode: "shared",
        databaseName: "hms_shared",
        databaseStatus: "active",
      });
      await hospital.save();
    } catch (hospitalErr) {
      if (hospitalErr.code === 11000) {
        const duplicateField = Object.keys(hospitalErr.keyPattern || {})[0];
        return res.status(400).json({
          message: `Hospital ${
            duplicateField === "code" ? "code" : duplicateField
          } already exists`,
        });
      }
      throw hospitalErr;
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(adminPassword, BCRYPT_ROUNDS);

    // Generate staff ID
    const staffId = `EMP${Date.now()}`;

    // Create Staff user as SuperAdmin
    let staff;
    try {
      // Login looks in the hospital's own (shared) database, so the account
      // has to be created there.
      const tenantStaff = (
        await resolveTenantConnection(hospital._id.toString())
      ).model("Staff");
      staff = new tenantStaff({
        id: staffId,
        userId: finalStaffUserId,
        password: hashedPassword,
        name: adminUsername,
        email: adminEmail,
        type: "SuperAdmin",
        hospitalId: hospital._id,
        active: true,
        createdAt: new Date().toISOString(),
        createdAtOriginal: new Date().toISOString(),
      });
      await staff.save();
    } catch (staffErr) {
      // Rollback hospital creation if staff creation fails
      await Hospital.findByIdAndDelete(hospital._id);
      if (staffErr.code === 11000) {
        const duplicateField = Object.keys(staffErr.keyPattern || {})[0];
        let fieldName = duplicateField;
        if (duplicateField === "userId") fieldName = "User ID";
        else if (duplicateField === "email") fieldName = "Email";
        else if (duplicateField === "id") fieldName = "Staff ID";
        return res
          .status(400)
          .json({ message: `Staff ${fieldName} already exists` });
      }
      throw staffErr;
    }

    // Update hospital with createdBy field (using staff ID)
    hospital.createdBy = staff._id.toString();
    await hospital.save();

    // Create JWT token for Staff user
    const payload = {
      user: {
        id: staff._id,
        userId: staff.userId,
        type: staff.type,
        hospitalId: staff.hospitalId,
      },
    };

    {
      const token = signToken(payload);
        res.status(201).json({
          token,
          user: {
            id: staff._id,
            userId: staff.userId,
            email: staff.email,
            type: staff.type,
            hospitalId: staff.hospitalId,
          },
          hospital: {
            id: hospital._id,
            name: hospital.name,
            code: hospital.code,
          },
          staff: {
            id: staff._id,
            userId: staff.userId,
            name: staff.name,
            type: staff.type,
          },
        });
    }
  } catch (err) {
    console.error("Error registering hospital:", err.message);
    // Handle duplicate key errors with more specific messages
    if (err.code === 11000) {
      const duplicateField = Object.keys(err.keyPattern || {})[0];
      let fieldName = duplicateField;
      if (duplicateField === "code") fieldName = "Hospital code";
      else if (duplicateField === "email") fieldName = "Email";
      else if (duplicateField === "userId") fieldName = "User ID";
      else if (duplicateField === "username") fieldName = "Username";

      return res.status(400).json({ message: `${fieldName} already exists` });
    }
    res.status(500).json({ message: "Server error" });
  }
});

// @route   POST api/auth/register
// @desc    REMOVED. It let anyone create a staff account with any role and any
//          hospitalId and returned a valid token. Staff are created by an
//          authorised admin through POST /api/staff.
router.post("/register", (req, res) => {
  res.status(410).json({ message: "This endpoint has been removed. Ask your administrator to create your account." });
});

// @route   POST api/auth/login
// @desc    Authenticate staff member & get token (subdomain-based tenant login)
// @access  Public
// @note    This route REQUIRES subdomain identification via Origin/Referer/Host headers
// @note    Only subdomain-based authentication is supported (no query params or custom headers)
router.post("/login", authLimiter, extractSubdomain, requireSubdomain, accountLimiter, async (req, res) => {
  try {
    const { userId, password } = req.body || {};

    // Validate required fields (must be plain strings — blocks operator injection)
    if (!isNonEmptyString(userId, 100) || typeof password !== "string" || !password || password.length > 256) {
      return res.status(400).json({
        message: "User ID and password are required",
      });
    }

    // Hospital is already identified by subdomain middleware and attached to req.hospital
    const hospital = req.hospital;

    if (!hospital) {
      return res.status(400).json({
        message:
          "Tenant hospital not identified. Please access via your tenant subdomain.",
      });
    }

    // Validate hospital is active and database is ready
    if (!hospital.active) {
      return res.status(403).json({
        message: "Hospital account is inactive. Please contact administrator.",
      });
    }

    // Shared-tier hospitals skip databaseStatus check (hms_shared is always ready)
    if (
      hospital.tenancyMode !== "shared" &&
      hospital.databaseStatus !== "active"
    ) {
      return res.status(503).json({
        message: `Hospital database is not yet ready. Status: ${hospital.databaseStatus}. Please contact administrator.`,
        databaseStatus: hospital.databaseStatus,
      });
    }

    // STEP 1: Connect to the correct tenant database (shared or isolated)
    let tenantConnection;
    try {
      tenantConnection = await resolveTenantConnection(hospital._id.toString());
    } catch (error) {
      console.error(
        `Error connecting to tenant database for hospital ${hospital._id}:`,
        error,
      );
      return res.status(503).json({
        message:
          "Unable to connect to tenant database. Please contact administrator.",
      });
    }

    // STEP 2: Search for staff in this specific tenant database only
    let staff = null;
    try {
      const StaffModel = tenantConnection.model("Staff");
      // The same login ID may exist in another hospital of the shared database.
      const own = { hospitalId: hospital._id };
      staff = await findByLogin(
        StaffModel,
        hospital.tenancyMode === "shared" ? own : { $or: [own, { hospitalId: null }] },
        userId,
      );
    } catch (error) {
      console.error(
        `Error searching for staff in hospital ${hospital._id}:`,
        error,
      );
      return res.status(500).json({
        message: "Error searching for user. Please try again.",
      });
    }

    // STEP 3: In the shared database every hospital's staff live together,
    // so the account MUST belong to the hospital of this subdomain. Without
    // this check a user of hospital B could sign in to hospital A.
    if (
      staff &&
      staff.hospitalId &&
      String(staff.hospitalId) !== hospital._id.toString()
    ) {
      staff = null;
    }

    // STEP 4: Compare password (always run bcrypt so timing does not reveal
    // whether the user exists)
    let isMatch = false;
    try {
      isMatch = await bcrypt.compare(
        password,
        staff && staff.password ? staff.password : DUMMY_HASH,
      );
    } catch (error) {
      console.error("Password comparison error:", error.message);
      return res.status(500).json({
        message: "Error validating credentials. Please try again.",
      });
    }

    if (!staff || !staff.password || !isMatch) {
      return res.status(400).json({
        message: "Invalid credentials",
      });
    }

    // STEP 5: Validate staff is active (only revealed after a correct password)
    if (!staff.active) {
      return res.status(403).json({
        message: "Your account is inactive. Please contact administrator.",
      });
    }

    // STEP 7: Create JWT token with hospitalId
    const payload = {
      user: {
        id: staff._id,
        userId: staff.userId,
        type: staff.type,
        hospitalId: hospital._id.toString(),
      },
    };

    const branches = await safeStaffBranches(tenantConnection, hospital, staff);

    {
        const token = signToken(payload);
        res.json({
          token,
          user: {
            id: staff._id,
            userId: staff.userId,
            email: staff.email,
            name: staff.name,
            type: staff.type,
            hospitalId: hospital._id.toString(),
            hospitalName: hospital.name,
            hospitalCode: hospital.code,
            branchIds: (staff.branchIds || []).map(String),
          },
          hospital: {
            id: hospital._id.toString(),
            name: hospital.name,
            code: hospital.code,
          },
          branches,
          entitlements: toClientPayloadFromHospital(hospital),
        });
    }
  } catch (err) {
    console.error("Login error:", err.message);
    res.status(500).json({
      message: "Server error during authentication",
      error: process.env.NODE_ENV === "development" ? err.message : undefined,
    });
  }
});

// @route   GET api/auth/tenant-info
// @desc    Get tenant information from subdomain (for debugging)
// @access  Public
router.get("/tenant-info", extractSubdomain, async (req, res) => {
  try {
    let hospital = req.hospital;
    let hospitalCode = req.hospitalCode;

    // Fallback: If no hospital was identified from subdomain (e.g. accessed on bare localhost or IP),
    // look up the primary active hospital so local login displays real hospital info.
    if (!hospital && process.env.NODE_ENV !== "production") {
      hospital = await Hospital.findOne({ active: true }).sort({ createdAt: 1 });
      if (hospital) {
        hospitalCode = hospital.code;
      }
    }

    res.json({
      detectedHost: req.headers.host || "unknown",
      detectedOrigin: req.headers.origin || null,
      detectedReferer: req.headers.referer || null,
      hospitalCode: hospitalCode || null,
      hospital: hospital
        ? {
            id: hospital._id,
            name: hospital.name,
            code: hospital.code,
            active: hospital.active,
            databaseStatus: hospital.databaseStatus,
          }
        : null,
      detectionMethods: {
        fromHost: !!(req.headers.host && req.hospitalCode),
        fromOrigin: !!(req.headers.origin && req.hospitalCode),
        fromReferer: !!(req.headers.referer && req.hospitalCode),
        fallback: !req.hospital && !!hospital,
      },
    });
  } catch (error) {
    console.error("Error retrieving tenant info:", error);
    res.status(500).json({ message: "Error retrieving tenant info" });
  }
});

// @route   GET api/auth/me
// @desc    Get current staff member
// @access  Private
// @note    Uses JWT token which already contains hospitalId, so subdomain is not required
router.get("/me", auth, async (req, res) => {
  try {
    // Get tenant connection using hospitalId from JWT token
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res.status(400).json({
        message: "Hospital ID not found in token",
      });
    }

    const tenantConnection = await resolveTenantConnection(hospitalId);
    const StaffModel = tenantConnection.model("Staff");

    const staff = await StaffModel.findById(req.user.id).select("-password");
    if (!staff) {
      return res.status(404).json({
        message: "Staff member not found",
      });
    }

    const masterHospital = await Hospital.findById(hospitalId);
    const entitlements = masterHospital
      ? toClientPayloadFromHospital(masterHospital)
      : null;

    const branches = masterHospital
      ? await safeStaffBranches(tenantConnection, masterHospital, staff)
      : [];

    res.json({
      ...staff.toObject(),
      branches,
      entitlements,
      hospitalName: masterHospital?.name || staff.hospitalName || "Hospital",
      hospital: masterHospital
        ? {
            id: masterHospital._id.toString(),
            name: masterHospital.name,
            code: masterHospital.code,
            city: masterHospital.city,
            phone: masterHospital.phone,
            email: masterHospital.email,
          }
        : null,
    });
  } catch (err) {
    console.error("Error fetching current user:", err.message);
    res.status(500).json({
      message: "Server error",
      error: process.env.NODE_ENV === "development" ? err.message : undefined,
    });
  }
});

const isOwnerRole = (type) => ["SuperAdmin", "Admin"].includes(normalizeRole(type));

/** One line in the activity log for each kind of change to the hospital's details. */
async function logHospitalChange(req, before, after) {
  try {
    const log = { user: req.user, hospitalId: req.user.hospitalId, tenantDb: await resolveTenantConnection(req.user.hospitalId) };
    const own = (doc) => {
      const { logoUrl, settings = {}, name, address, city, state, zipCode, phone, email, website } = doc;
      const { gstNumber, pharmacyGstNumber, panNumber, drugLicenseNumber, labLicenseNumber, receiptFooterNote, labApproval, radiologyApproval, cardiologyApproval } = settings;
      return {
        name, address, city, state, zipCode, phone, email, website, logo: logoUrl ? `Picture ${String(logoUrl).split("/").pop()}` : "",
        gstNumber, pharmacyGstNumber, panNumber, drugLicenseNumber, labLicenseNumber, receiptFooterNote, labReportsNeedApproval: Boolean(labApproval),
        xRayReportsNeedApproval: Boolean(radiologyApproval), heartReportsNeedApproval: Boolean(cardiologyApproval),
      };
    };
    const { changes } = diffRecords(own(before), own(after));
    if (changes.length) await recordActivity(log, { area: "Hospital details", action: "Changed", recordId: "hospital", changes });
    if (before.productMode !== after.productMode) {
      await recordActivity(log, { area: "Hospital details", action: after.productMode === "clinical" ? "Billing turned off" : "Billing turned on", recordId: "hospital" });
    }
    const print = (doc) => JSON.stringify(doc.settings?.billPrintSettings || {});
    if (print(before) !== print(after)) await recordActivity(log, { area: "Hospital details", action: "Print settings changed", recordId: "hospital" });
  } catch (error) {
    console.error("hospital change log failed:", error.message);
  }
}

// @route   GET api/auth/hospital-profile
// @desc    Branding profile for printable bills/receipts (JWT)
// @access  Private
router.get("/hospital-profile", auth, async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res
        .status(400)
        .json({ message: "Hospital ID not found in token" });
    }
    const hospital = await Hospital.findById(hospitalId).select(PROFILE_FIELDS);
    if (!hospital) {
      return res.status(404).json({ message: "Hospital not found" });
    }
    res.json(hospitalProfile(hospital, { isAdmin: isOwnerRole(req.user.type) }));
  } catch (err) {
    console.error("hospital-profile error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   PUT api/auth/hospital-profile
// @desc    Update hospital branding for bills/receipts (SuperAdmin / Admin)
// @access  Private
router.put("/hospital-profile", auth, async (req, res) => {
  try {
    if (!isOwnerRole(req.user.type)) {
      return res.status(403).json({
        message: "Only Super Admin or Admin can update hospital branding.",
      });
    }

    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res
        .status(400)
        .json({ message: "Hospital ID not found in token" });
    }

    const hospital = await Hospital.findById(hospitalId);
    if (!hospital) {
      return res.status(404).json({ message: "Hospital not found" });
    }

    const { root, settings, errors, message } = checkHospitalDetails(req.body || {}, hospital);
    if (message) return res.status(400).json({ message, errors });

    const before = hospital.toObject();
    hospital.set(root);
    for (const [key, value] of Object.entries(settings)) hospital.set(`settings.${key}`, value);
    await hospital.save();
    require("../middleware/entitlements").invalidateHospitalCache(hospitalId);
    await logHospitalChange(req, before, hospital.toObject());

    res.json(hospitalProfile(hospital, { isAdmin: true }));
  } catch (err) {
    console.error("hospital-profile update error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET api/auth/entitlements
// @desc    Refresh subscription / module entitlements for current hospital (JWT)
// @access  Private
router.get("/entitlements", auth, async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res
        .status(400)
        .json({ message: "Hospital ID not found in token" });
    }
    const masterHospital = await Hospital.findById(hospitalId);
    if (!masterHospital) {
      return res.status(404).json({ message: "Hospital not found" });
    }
    res.json(toClientPayloadFromHospital(masterHospital));
  } catch (err) {
    console.error("entitlements error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   PUT api/auth/change-password
// @desc    Change password for the currently logged-in staff user
// @access  Private
const decodedIat = (req) => Number(req.tokenIssuedAt) || 0;

router.put("/change-password", auth, async (req, res) => {
  try {
    if (!hasPermission(req.user.type, "self.password.change")) {
      return res.status(403).json({
        code: "ROLE_PERMISSION_DENIED",
        message: "You do not have permission to change password.",
      });
    }

    const { currentPassword, newPassword } = req.body || {};
    if (
      typeof currentPassword !== "string" ||
      !currentPassword ||
      typeof newPassword !== "string" ||
      newPassword.length < MIN_PASSWORD_LENGTH ||
      newPassword.length > 128
    ) {
      return res.status(400).json({
        message: `Current password and a new password of at least ${MIN_PASSWORD_LENGTH} characters are required`,
      });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ message: "New password must be different from the current password" });
    }

    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res
        .status(400)
        .json({ message: "Hospital ID not found in token" });
    }

    const tenantConnection = await resolveTenantConnection(hospitalId);
    const StaffModel = tenantConnection.model("Staff");
    const staff = await StaffModel.findById(req.user.id).select("+password");
    if (!staff) {
      return res.status(404).json({ message: "Staff member not found" });
    }
    if (!staff.password) {
      return res
        .status(400)
        .json({ message: "Password is not set for this account" });
    }

    const isMatch = await bcrypt.compare(currentPassword, staff.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Current password is incorrect" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await StaffModel.findByIdAndUpdate(req.user.id, {
      // Every other session ends; the one making the change carries on.
      $set: {
        password: hashedPassword,
        passwordChangedAt: new Date(),
        passwordKeepIat: decodedIat(req),
      },
      $unset: { loginPassword: 1 },
    });

    await writeAuditLog(
      {
        user: req.user,
        hospitalId,
        tenantDb: tenantConnection,
        actor: {
          id: req.user.id,
          userId: req.user.userId,
          type: req.user.type,
        },
      },
      "self.password.change",
      staff,
    );

    res.json({ message: "Password changed successfully" });
  } catch (err) {
    console.error("change-password error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
