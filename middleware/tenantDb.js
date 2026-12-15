const mongoose = require("mongoose");
const { resolveTenantContext } = require("../utils/tenantRouter");
const { runWithTenantScope } = require("../utils/tenantContext");

/**
 * Tenant Database Middleware
 * Attaches the tenant database connection to the request and, for hospitals on
 * the shared database, runs the rest of the request inside a tenant scope so
 * every query is automatically restricted to this hospital (see
 * utils/tenantContext.js).
 * Requires an auth middleware to run first to set req.hospitalId.
 */
async function tenantDbMiddleware(req, res, next) {
  let hospitalId = req.hospitalId;

  // Platform super admins name the hospital they act on.
  if (!hospitalId && req.isAdmin) {
    hospitalId =
      req.body?.hospitalId || req.params?.hospitalId || req.query?.hospitalId;
  }

  if (!hospitalId) {
    return res.status(400).json({
      message:
        "Hospital ID not found in request. Please provide hospitalId in body, params, or query.",
    });
  }

  hospitalId = String(hospitalId);
  if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
    return res.status(400).json({ message: "Invalid hospital ID" });
  }

  let context;
  try {
    context = await resolveTenantContext(hospitalId);
  } catch (error) {
    console.error("❌ Tenant DB middleware error:", error.message);
    return res.status(503).json({ message: "Error connecting to tenant database" });
  }

  if (!context || !context.connection) {
    return res.status(503).json({ message: "Failed to connect to tenant database" });
  }

  req.hospitalId = hospitalId;
  req.tenantDb = context.connection;
  req.getTenantModel = (modelName) => req.tenantDb.model(modelName);

  return runWithTenantScope(
    {
      hospitalId,
      connection: context.connection,
      enforce: context.shared,
    },
    () => next(),
  );
}

module.exports = tenantDbMiddleware;
