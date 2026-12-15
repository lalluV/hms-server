const mongoose = require("mongoose");
const adminAuth = require("./adminAuth");
const auth = require("./auth");
const { verifyToken, readTokenFromRequest } = require("../utils/jwt");

/**
 * Accepts either a platform super-admin token or a staff token.
 * Super admins act on a hospital they name via body/params/query.
 */
module.exports = function flexibleAuth(req, res, next) {
  const token = readTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({ message: "No token, authorization denied" });
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    return res.status(401).json({ message: "Token is not valid" });
  }

  if (decoded && decoded.adminUser) {
    return adminAuth(req, res, (err) => {
      if (err) return next(err);
      const target =
        req.body?.hospitalId || req.params?.hospitalId || req.query?.hospitalId;
      if (target && !mongoose.Types.ObjectId.isValid(String(target))) {
        return res.status(400).json({ message: "Invalid hospitalId" });
      }
      req.hospitalId = target ? String(target) : undefined;
      return next();
    });
  }

  if (decoded && decoded.user) {
    req.isAdmin = false;
    return auth(req, res, next);
  }

  return res.status(401).json({ message: "Invalid token format" });
};
