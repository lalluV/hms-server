const auth = require("../middleware/auth");
const flexibleAuth = require("../middleware/flexibleAuth");
const tenantDb = require("../middleware/tenantDb");
const branchContext = require("../middleware/branchContext");
const { activityLogger } = require("../middleware/activityLogger");
const apiAccess = require("../middleware/apiAccess");
const { loadEntitlements, requireActiveSubscription, requireModule } = require("../middleware/entitlements");

/**
 * @param {import("express").Router} router
 * @param {object} options
 * @param {string} options.moduleKey
 * @param {"auth"|"flexible"} [options.useAuth="auth"]
 * @param {boolean} [options.includeTenantDb=true]
 */
function applyTenantEntitlements(router, options) {
  const { moduleKey, useAuth = "auth", includeTenantDb = true } = options;
  const authMiddleware = useAuth === "flexible" ? flexibleAuth : auth;
  router.use(authMiddleware);
  router.use(apiAccess);
  router.use(loadEntitlements);
  router.use(requireActiveSubscription);
  router.use(requireModule(moduleKey));
  if (includeTenantDb) {
    router.use(tenantDb);
    // Optional x-branch-id → req.branch (no-op when no branch is selected).
    router.use(branchContext);
    // Records who changed what for the routes listed in activityLogger.
    router.use(activityLogger);
  }
}

/**
 * For routes like upload (no tenant DB) but need subscription + module check.
 * @param {import("express").Router} router
 * @param {object} options
 * @param {string} options.moduleKey
 * @param {"auth"|"flexible"} [options.useAuth="flexible"]
 */
function applyEntitlementsNoTenantDb(router, options) {
  applyTenantEntitlements(router, { ...options, includeTenantDb: false });
}

module.exports = { applyTenantEntitlements, applyEntitlementsNoTenantDb };
