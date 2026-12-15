const mongoose = require("mongoose");
const { verifyToken, readTokenFromRequest } = require("../utils/jwt");
const { resolveTenantConnection } = require("../utils/tenantRouter");
const { TtlCache } = require("../utils/ttlCache");

/**
 * Staff authentication.
 *
 * - Verifies the JWT (HS256 pinned, expiry enforced).
 * - Rejects patient-app ("diagnostics") tokens: those may only be used on the
 *   routes that explicitly opt in via `auth.allowPatient`.
 * - Re-checks that the staff account still exists and is active (cached for
 *   STAFF_STATUS_CACHE_MS, default 60s) so deactivating a user revokes access
 *   within a minute instead of waiting for the token to expire.
 */

const STAFF_STATUS_TTL = Number(process.env.STAFF_STATUS_CACHE_MS || 60_000);
const staffStatusCache = new TtlCache({ ttlMs: STAFF_STATUS_TTL, maxEntries: 50_000 });

async function isStaffActive(hospitalId, staffId) {
  const key = `${hospitalId}:${staffId}`;
  const cached = staffStatusCache.get(key);
  if (cached !== undefined) return cached;

  if (!mongoose.Types.ObjectId.isValid(String(staffId))) {
    staffStatusCache.set(key, false);
    return false;
  }

  const conn = await resolveTenantConnection(String(hospitalId));
  const Staff = conn.model("Staff");
  const staff = await Staff.findById(staffId).select("active hospitalId").lean();
  const ok = Boolean(
    staff &&
      staff.active !== false &&
      (!staff.hospitalId || String(staff.hospitalId) === String(hospitalId)),
  );
  staffStatusCache.set(key, ok);
  return ok;
}

function invalidateStaffStatus(hospitalId, staffId) {
  staffStatusCache.delete(`${hospitalId}:${staffId}`);
}

function isPatientToken(user) {
  return user && user.userType === "diagnostics";
}

function buildAuth({ allowPatient = false } = {}) {
  return async function auth(req, res, next) {
    const token = readTokenFromRequest(req);
    if (!token) {
      return res.status(401).json({ message: "No token, authorization denied" });
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (err) {
      const expired = err && err.name === "TokenExpiredError";
      return res.status(401).json({
        code: expired ? "TOKEN_EXPIRED" : "TOKEN_INVALID",
        message: expired ? "Session expired. Please log in again." : "Token is not valid",
      });
    }

    const user = decoded && decoded.user;
    if (!user || !user.id || !user.hospitalId) {
      return res.status(401).json({ message: "Token is not valid" });
    }

    if (isPatientToken(user)) {
      if (!allowPatient) {
        return res.status(403).json({ message: "This token cannot access staff APIs" });
      }
    } else {
      try {
        const active = await isStaffActive(user.hospitalId, user.id);
        if (!active) {
          return res.status(401).json({
            code: "ACCOUNT_INACTIVE",
            message: "Your account is inactive or no longer exists.",
          });
        }
      } catch (err) {
        console.error("auth: staff status check failed:", err.message);
        return res.status(503).json({ message: "Authentication service unavailable" });
      }
    }

    req.user = user;
    req.hospitalId = String(user.hospitalId);
    return next();
  };
}

const auth = buildAuth();
auth.allowPatient = buildAuth({ allowPatient: true });
auth.invalidateStaffStatus = invalidateStaffStatus;
auth.clearStaffStatusCache = () => staffStatusCache.clear();
auth.isStaffActive = isStaffActive;

module.exports = auth;
