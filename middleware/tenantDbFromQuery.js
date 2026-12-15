const mongoose = require("mongoose");
const { resolveTenantContext } = require("../utils/tenantRouter");
const { runWithTenantScope } = require("../utils/tenantContext");

/**
 * Tenant Database Middleware for PUBLIC routes (e.g. diagnostics login/registration)
 * Gets hospitalId from query param or request body (no auth required).
 * The id is validated as an ObjectId and must belong to an existing hospital,
 * so callers cannot make the server open arbitrary databases.
 */
async function tenantDbFromQuery(req, res, next) {
  const raw = req.query?.hospitalId || req.body?.hospitalId || req.params?.hospitalId;
  if (!raw) {
    return res.status(400).json({
      message:
        "hospitalId is required. Provide it as query param (?hospitalId=...) or in request body.",
    });
  }

  const hospitalId = String(raw);
  if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
    return res.status(400).json({ message: "Invalid hospitalId" });
  }

  let context;
  try {
    context = await resolveTenantContext(hospitalId);
  } catch (error) {
    console.error("❌ Tenant DB (from query) middleware error:", error.message);
    return res.status(404).json({ message: "Hospital not found" });
  }

  req.hospitalId = hospitalId;
  req.tenantDb = context.connection;
  req.getTenantModel = (modelName) => req.tenantDb.model(modelName);

  return runWithTenantScope(
    { hospitalId, connection: context.connection, enforce: context.shared },
    () => next(),
  );
}

module.exports = tenantDbFromQuery;
