const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const bcrypt = require("bcryptjs");
const AdminUser = require("../models/AdminUser");
const adminAuth = require("../middleware/adminAuth");
const { signToken } = require("../utils/jwt");
const { createRateLimiter } = require("../middleware/rateLimiter");

const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 12);
const ADMIN_TOKEN_TTL = process.env.ADMIN_JWT_EXPIRES_IN || "8h";

const adminLoginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { msg: "Too many login attempts. Please try again in 15 minutes." },
});

const adminRegisterLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { msg: "Too many attempts. Please try again later." },
});

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ab.length === bb.length && ab.length > 0 && crypto.timingSafeEqual(ab, bb);
}

function isNonEmptyString(v, max = 200) {
  return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}

// A real bcrypt hash used to equalise timing when the email is unknown.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);

// @route   POST api/admin/auth/register
// @desc    Create a platform Super Admin.
// @access  Restricted: requires the `x-admin-secret` header to match
//          ADMIN_SECRET_KEY, and is only open while no admin exists unless
//          ALLOW_ADMIN_REGISTRATION=true. Prefer `node scripts/createAdminUser.js`.
router.post("/register", adminRegisterLimiter, async (req, res) => {
  try {
    const configuredSecret = process.env.ADMIN_SECRET_KEY;
    if (!configuredSecret || !safeEqual(req.get("x-admin-secret"), configuredSecret)) {
      return res.status(403).json({ msg: "Admin registration is disabled" });
    }

    const adminCount = await AdminUser.estimatedDocumentCount();
    if (adminCount > 0 && process.env.ALLOW_ADMIN_REGISTRATION !== "true") {
      return res.status(403).json({ msg: "Admin registration is disabled" });
    }

    const { username, email, password } = req.body || {};
    if (!isNonEmptyString(username, 100) || !isNonEmptyString(email, 200)) {
      return res.status(400).json({ msg: "Username and email are required" });
    }
    if (typeof password !== "string" || password.length < 12 || password.length > 128) {
      return res.status(400).json({ msg: "Password must be 12-128 characters" });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (await AdminUser.findOne({ email: normalizedEmail })) {
      return res.status(400).json({ msg: "Admin already exists" });
    }

    const admin = new AdminUser({
      username: username.trim(),
      email: normalizedEmail,
      password: await bcrypt.hash(password, BCRYPT_ROUNDS),
    });
    await admin.save();

    const token = signToken({ adminUser: { id: admin.id } }, { expiresIn: ADMIN_TOKEN_TTL });
    return res.status(201).json({
      token,
      adminUser: {
        id: admin.id,
        username: admin.username,
        email: admin.email,
        role: admin.role,
      },
    });
  } catch (err) {
    console.error("admin register error:", err.message);
    return res.status(500).json({ msg: "Server error" });
  }
});

// @route   POST api/admin/auth/login
// @desc    Authenticate Super Admin & get token
// @access  Public (rate limited)
router.post("/login", adminLoginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!isNonEmptyString(email, 200) || typeof password !== "string" || !password) {
      return res.status(400).json({ msg: "Invalid Credentials" });
    }

    const trimmed = email.trim();
    const admin =
      (await AdminUser.findOne({ email: trimmed })) ||
      (trimmed !== trimmed.toLowerCase()
        ? await AdminUser.findOne({ email: trimmed.toLowerCase() })
        : null);

    const isMatch = await bcrypt.compare(password, admin ? admin.password : DUMMY_HASH);
    if (!admin || !isMatch) {
      return res.status(400).json({ msg: "Invalid Credentials" });
    }

    const token = signToken({ adminUser: { id: admin.id } }, { expiresIn: ADMIN_TOKEN_TTL });
    return res.json({
      token,
      adminUser: {
        id: admin.id,
        username: admin.username,
        email: admin.email,
        role: admin.role,
      },
    });
  } catch (err) {
    console.error("admin login error:", err.message);
    return res.status(500).json({ msg: "Server error" });
  }
});

// @route   GET api/admin/auth/me
// @desc    Get logged in Super Admin
// @access  Private (AdminAuth)
router.get("/me", adminAuth, async (req, res) => {
  try {
    const admin = await AdminUser.findById(req.adminUser.id).select("-password");
    if (!admin) return res.status(404).json({ msg: "Admin not found" });
    return res.json(admin);
  } catch (err) {
    console.error("admin me error:", err.message);
    return res.status(500).json({ msg: "Server error" });
  }
});

module.exports = router;
