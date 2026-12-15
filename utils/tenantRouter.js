const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const { getTenantConnection, getSharedConnection } = require("./tenantDb");
const { TtlCache } = require("./ttlCache");

// tenancyMode changes only on explicit migration, so a short cache removes a
// master-DB round trip from every authenticated request.
const tenancyCache = new TtlCache({
  ttlMs: Number(process.env.TENANCY_CACHE_MS || 60_000),
  maxEntries: 20_000,
});

async function getTenancyMode(hospitalId) {
  const cached = tenancyCache.get(hospitalId);
  if (cached) return cached;
  const hospital = await Hospital.findById(hospitalId).select("tenancyMode").lean();
  if (!hospital) {
    throw new Error(`Hospital ${hospitalId} not found in master DB`);
  }
  const mode = hospital.tenancyMode === "shared" ? "shared" : "isolated";
  tenancyCache.set(hospitalId, mode);
  return mode;
}

/**
 * Resolve the correct tenant database connection based on hospital tenancyMode.
 *
 * - "shared"   → returns the singleton hms_shared connection pool
 * - "isolated" → returns (or creates) a dedicated hms_hospital_{id} connection
 *
 * @param {string} hospitalId - The hospital ObjectId as a string
 * @returns {Promise<import("mongoose").Connection>} The tenant database connection
 */
async function resolveTenantConnection(hospitalId) {
  if (!hospitalId) {
    throw new Error("Hospital ID is required for tenant routing");
  }
  const id = String(hospitalId);
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new Error("Invalid hospital ID");
  }

  const mode = await getTenancyMode(id);
  if (mode === "shared") {
    return getSharedConnection();
  }
  return getTenantConnection(id);
}

/** Like resolveTenantConnection but also reports whether the DB is shared. */
async function resolveTenantContext(hospitalId) {
  const id = String(hospitalId);
  const connection = await resolveTenantConnection(id);
  const mode = await getTenancyMode(id);
  return { connection, shared: mode === "shared" };
}

function invalidateTenancyCache(hospitalId) {
  if (hospitalId) tenancyCache.delete(String(hospitalId));
  else tenancyCache.clear();
}

module.exports = {
  resolveTenantConnection,
  resolveTenantContext,
  invalidateTenancyCache,
};
