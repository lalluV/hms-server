const express = require("express");
const router = express.Router();
const auth = require("../middleware/auth");
const tenantDb = require("../middleware/tenantDb");
const tenantDbFromQuery = require("../middleware/tenantDbFromQuery");
const { signToken } = require("../utils/jwt");

/**
 * Helper to create JWT for diagnostics user (for mobile app login/registration)
 */
function createDiagnosticsToken(user) {
  const hospitalId = user.hospitalId?.toString?.() || user.hospitalId;
  const payload = {
    user: {
      id: user._id.toString(),
      phone: user.phone,
      hospitalId,
      userType: "diagnostics",
    },
  };
  return signToken(payload, {
    expiresIn: process.env.PATIENT_JWT_EXPIRES_IN || "30d",
  });
}

/**
 * The phone-number login below has NO real OTP: send-otp returns the code in
 * the response and the /phone routes issue a token for any phone number. That
 * is account takeover for anyone who knows a patient's number, so these routes
 * are disabled unless ENABLE_INSECURE_PATIENT_PHONE_LOGIN=true (development
 * only). Replace with an SMS/WhatsApp OTP provider before enabling in production.
 */
function requireInsecurePhoneLoginEnabled(req, res, next) {
  if (process.env.ENABLE_INSECURE_PATIENT_PHONE_LOGIN === "true" && process.env.NODE_ENV !== "production") {
    return next();
  }
  return res.status(403).json({ message: "Phone login is not available" });
}

const loginCodes = new Map();
const codeKey = (req) => `${req.body?.hospitalId || ""}:${req.body?.phoneNumber}`;

// ========== PUBLIC ROUTES (no auth - for login/registration flow) ==========
// These must be defined BEFORE router.use(auth)
// Uses tenantDbFromQuery to get hospitalId from query param or body

// @route   POST api/diagnostics-users/send-otp
router.post("/send-otp", requireInsecurePhoneLoginEnabled, tenantDbFromQuery, async (req, res) => {
  try {
    const { phoneNumber } = req.body;

    if (!phoneNumber) {
      return res.status(400).json({ message: "Phone number is required" });
    }

    const otp = require("crypto").randomInt(100000, 1000000).toString();
    loginCodes.set(codeKey(req), { otp, expires: Date.now() + 5 * 60_000, tries: 0 });
    res.json({
      message: "OTP sent successfully",
      otp: otp, // Remove in production
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   POST api/diagnostics-users/verify-otp
router.post("/verify-otp", requireInsecurePhoneLoginEnabled, tenantDbFromQuery, async (req, res) => {
  try {
    const { phoneNumber, otp } = req.body;

    if (!phoneNumber || !otp) {
      return res.status(400).json({
        message: "Phone number and OTP are required",
      });
    }

    const issued = loginCodes.get(codeKey(req));
    if (!issued || issued.expires < Date.now() || issued.tries >= 5) {
      return res.status(400).json({ message: "Code expired. Request a new one." });
    }
    if (issued.otp !== String(otp)) {
      issued.tries += 1;
      return res.status(400).json({ message: "Incorrect code" });
    }
    loginCodes.delete(codeKey(req));

    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const query = { phone: phoneNumber };
    if (req.body.hospitalId) query.hospitalId = req.body.hospitalId;

    let user = await DiagnosticsUser.findOne(query);

    if (!user) {
      user = new DiagnosticsUser({
        phone: phoneNumber,
        userType: "Patient",
        name: "",
        age: "",
        gender: "",
        email: "",
        addresses: [],
        familyMembers: [],
        hospitalId: req.body.hospitalId,
      });
      await user.save();
    }

    const token = createDiagnosticsToken(user);

    res.json({
      message: "OTP verified successfully",
      token,
      user: user,
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   GET api/diagnostics-users/phone/:phoneNumber
router.get("/phone/:phoneNumber", requireInsecurePhoneLoginEnabled, tenantDbFromQuery, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const query = { phone: req.params.phoneNumber };
    if (req.query.hospitalId) query.hospitalId = req.query.hospitalId;
    const user = await DiagnosticsUser.findOne(query);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    const token = createDiagnosticsToken(user);
    res.json({ ...user.toObject(), token });
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   POST api/diagnostics-users/phone
router.post("/phone", requireInsecurePhoneLoginEnabled, tenantDbFromQuery, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const { phone, ...userData } = req.body;

    if (!phone) {
      return res.status(400).json({ message: "Phone number is required" });
    }

    const query = { phone };
    if (req.body.hospitalId) query.hospitalId = req.body.hospitalId;
    let user = await DiagnosticsUser.findOne(query);

    if (user) {
      const token = createDiagnosticsToken(user);
      return res.json({ ...user.toObject(), token });
    }

    const newUser = new DiagnosticsUser({
      phone,
      ...userData,
      hospitalId: req.body.hospitalId || req.hospitalId,
    });
    await newUser.save();

    const token = createDiagnosticsToken(newUser);
    res.json({ ...newUser.toObject(), token });
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   PUT api/diagnostics-users/phone/:phoneNumber
router.put("/phone/:phoneNumber", requireInsecurePhoneLoginEnabled, tenantDbFromQuery, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const query = { phone: req.params.phoneNumber };
    if (req.body.hospitalId) query.hospitalId = req.body.hospitalId;

    const user = await DiagnosticsUser.findOneAndUpdate(query, req.body, {
      new: true,
    });

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.json(user);
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// ========== PRIVATE ROUTES (require auth) ==========
const {
  loadEntitlements,
  requireActiveSubscription,
  requireModule,
} = require("../middleware/entitlements");
router.use(auth);
router.use(require("../middleware/apiAccess"));
router.use(loadEntitlements);
router.use(requireActiveSubscription);
router.use(requireModule("lab"));
router.use(tenantDb);

// @route   GET api/diagnostics-users
// @desc    Get all diagnostics users
// @access  Private
router.get("/", async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const users = await DiagnosticsUser.find({ hospitalId: req.hospitalId });
    res.json(users);
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   GET api/diagnostics-users/:id
// @desc    Get diagnostics user by ID
// @access  Private
router.get("/:id", auth, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const user = await DiagnosticsUser.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.json(user);
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   POST api/diagnostics-users
// @desc    Create a new diagnostics user
// @access  Private
router.post("/", auth, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const user = new DiagnosticsUser({
      ...req.body,
      hospitalId: req.hospitalId,
    });
    await user.save();
    res.json(user);
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   PUT api/diagnostics-users/:id
// @desc    Update diagnostics user
// @access  Private
router.put("/:id", auth, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const user = await DiagnosticsUser.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId },
      req.body,
      { new: true },
    );
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.json(user);
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

// @route   DELETE api/diagnostics-users/:id
// @desc    Delete diagnostics user
// @access  Private
router.delete("/:id", auth, async (req, res) => {
  try {
    const DiagnosticsUser = req.tenantDb.model("DiagnosticsUser");
    const user = await DiagnosticsUser.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    res.json({ message: "User deleted successfully" });
  } catch (err) {
    console.error(err.message);
    res.status(500).send("Server error");
  }
});

module.exports = router;
