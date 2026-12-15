const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const { buildEntitlements } = require("../services/entitlementsService");
const { TtlCache } = require("../utils/ttlCache");

// Hospital row + entitlements are read on every request; a short cache keeps
// the master DB off the hot path. Subscription changes apply within the TTL.
const hospitalCache = new TtlCache({
  ttlMs: Number(process.env.ENTITLEMENTS_CACHE_MS || 15_000),
  maxEntries: 20_000,
});

function invalidateHospitalCache(hospitalId) {
  if (hospitalId) hospitalCache.delete(String(hospitalId));
  else hospitalCache.clear();
}

/**
 * After `auth` or `flexibleAuth` — requires `req.hospitalId` from JWT.
 * Attaches `req.entitlements` and `req.hospitalRow` (master DB hospital doc).
 */
async function loadEntitlements(req, res, next) {
  try {
    const hospitalId = req.hospitalId;
    if (!hospitalId) {
      return res.status(400).json({
        message: "Hospital context missing. Ensure you are using a valid tenant session.",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(String(hospitalId))) {
      return res.status(400).json({ message: "Invalid hospital context" });
    }

    let cached = hospitalCache.get(String(hospitalId));
    if (!cached) {
      const hospital = await Hospital.findById(hospitalId);
      if (!hospital) {
        return res.status(404).json({ message: "Hospital not found" });
      }
      cached = { hospital, entitlements: buildEntitlements(hospital) };
      hospitalCache.set(String(hospitalId), cached);
    }

    if (cached.hospital.active === false) {
      return res.status(403).json({ code: "HOSPITAL_INACTIVE", message: "Hospital account is inactive." });
    }

    req.hospitalRow = cached.hospital;
    req.entitlements = cached.entitlements;
    next();
  } catch (error) {
    console.error("loadEntitlements error:", error);
    return res.status(500).json({ message: "Error loading subscription entitlements" });
  }
}

function requireActiveSubscription(req, res, next) {
  if (!req.entitlements) {
    return res.status(500).json({ message: "Entitlements not loaded" });
  }
  if (!req.entitlements.isAccessAllowed) {
    return res.status(403).json({
      code: "SUBSCRIPTION_INACTIVE",
      message: "Subscription is inactive or expired. Please contact your administrator.",
      subscription: req.entitlements.subscription,
    });
  }
  return next();
}

/**
 * @param {string} moduleKey — key from planEntitlements modules (e.g. `ipd`, `lab`)
 */
function requireModule(moduleKey) {
  return (req, res, next) => {
    if (!req.entitlements) {
      return res.status(500).json({ message: "Entitlements not loaded" });
    }
    if (!req.entitlements.isAccessAllowed) {
      return res.status(403).json({
        code: "SUBSCRIPTION_INACTIVE",
        message: "Subscription is inactive or expired. Please contact your administrator.",
        subscription: req.entitlements.subscription,
      });
    }
    const { modules } = req.entitlements;
    if (!modules || !modules[moduleKey]) {
      return res.status(403).json({
        code: "MODULE_NOT_IN_PLAN",
        message: `This feature is not included in your subscription plan.`,
        module: moduleKey,
        subscription: req.entitlements.subscription,
      });
    }
    return next();
  };
}

module.exports = {
  invalidateHospitalCache,
  loadEntitlements,
  requireActiveSubscription,
  requireModule,
};
