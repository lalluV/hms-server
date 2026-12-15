const mongoose = require("mongoose");
const AdminUser = require("../models/AdminUser");
const { verifyToken, readTokenFromRequest } = require("../utils/jwt");
const { TtlCache } = require("../utils/ttlCache");

const adminExistsCache = new TtlCache({ ttlMs: 60_000, maxEntries: 1_000 });

async function adminStillExists(id) {
  if (!mongoose.Types.ObjectId.isValid(String(id))) return false;
  const cached = adminExistsCache.get(String(id));
  if (cached !== undefined) return cached;
  const exists = Boolean(await AdminUser.exists({ _id: id }));
  adminExistsCache.set(String(id), exists);
  return exists;
}

/** Platform super-admin authentication. */
module.exports = async function adminAuth(req, res, next) {
  const token = readTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({ msg: "No token, authorization denied" });
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    return res.status(401).json({ msg: "Token is not valid" });
  }

  if (!decoded || !decoded.adminUser || !decoded.adminUser.id) {
    return res.status(401).json({ msg: "Token is not for Super Admin" });
  }

  try {
    if (!(await adminStillExists(decoded.adminUser.id))) {
      return res.status(401).json({ msg: "Admin user not found" });
    }
  } catch (err) {
    console.error("adminAuth lookup failed:", err.message);
    return res.status(503).json({ msg: "Authentication service unavailable" });
  }

  req.adminUser = decoded.adminUser;
  req.isAdmin = true;
  return next();
};
