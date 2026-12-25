const mongoose = require("mongoose");
const { verifyToken, readTokenFromRequest } = require("../utils/jwt");
const { resolveTenantConnection } = require("../utils/tenantRouter");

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

const staffStatusCache = require("../utils/staffStatusCache");

/** The account as it is now: a token never outlives a role change. */
async function staffStatus(hospitalId, staffId) {
  const key = `${hospitalId}:${staffId}`;
  const cached = staffStatusCache.get(key);
  if (cached !== undefined) return cached;

  if (!mongoose.Types.ObjectId.isValid(String(staffId))) {
    return { active: false };
  }

  const conn = await resolveTenantConnection(String(hospitalId));
  const Staff = conn.model("Staff");
  const staff = await Staff.findById(staffId).select("active hospitalId type passwordChangedAt passwordKeepIat")
    .lean();
  const status = {
    active: Boolean(
      staff &&
        staff.active !== false &&
        (!staff.hospitalId || String(staff.hospitalId) === String(hospitalId)),
    ),
    type: staff?.type,
    changedAt: staff?.passwordChangedAt
      ? Math.floor(new Date(staff.passwordChangedAt).getTime() / 1000)
      : 0,
    keepIat: staff?.passwordKeepIat || 0,
  };
  staffStatusCache.set(key, status);
  return status;
}

async function isStaffActive(hospitalId, staffId) {
  return (await staffStatus(hospitalId, staffId)).active;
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
        const status = await staffStatus(user.hospitalId, user.id);
        if (status.type) user.type = status.type;
        const issued = decoded.iat || 0;
        if (status.changedAt > issued && issued !== status.keepIat) {
          return res.status(401).json({
            code: "TOKEN_EXPIRED",
            message: "Your password was changed. Please log in again.",
          });
        }
        if (!status.active) {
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
    req.tokenIssuedAt = decoded.iat;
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
