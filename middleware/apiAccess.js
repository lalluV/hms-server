const { isAllowed } = require("../config/apiAccess");

/** Enforces config/apiAccess.js for staff requests. Menus alone protect nothing. */
module.exports = function apiAccess(req, res, next) {
  // Patient-app tokens and platform admins are limited by their own routes.
  const user = req.user;
  if (!user || user.userType === "diagnostics" || req.isAdmin) return next();
  const path = `${req.baseUrl}${req.path}`.replace(/\/+$/, "").toLowerCase();
  if (isAllowed(user.type, req.method, path || "/")) return next();
  return res.status(403).json({
    code: "ROLE_PERMISSION_DENIED",
    message: "Your role does not allow this action.",
  });
};
