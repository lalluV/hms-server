const mongoose = require("mongoose");
const { getTenantScope } = require("../utils/tenantContext");
const {
  BRANCH_HEADER,
  getHospitalBranches,
  getStaffBranchIds,
} = require("../utils/branchScope");

/**
 * Resolves the request's branch (location) after tenantDb.
 *
 * - `x-branch-id` absent (or "all"): no branch → nothing is filtered, new
 *   records carry no branchId (= default branch). Staff restricted to
 *   specific branches instead get their first active allowed branch.
 * - `x-branch-id` present: must be a valid ObjectId of an ACTIVE branch of
 *   this hospital (400 otherwise) that the staff member may access (403).
 *
 * Sets req.branch / req.branchId and puts branchId into the tenant scope so
 * branch-aware models stamp new documents automatically.
 */
async function branchContext(req, res, next) {
  req.branch = null;
  req.branchId = null;

  const conn = req.tenantDb;
  if (!conn || !req.hospitalId) return next();

  const rawHeader = req.get(BRANCH_HEADER);
  const header = typeof rawHeader === "string" ? rawHeader.trim().toLowerCase() : "";
  const isStaff = Boolean(req.user && !req.isAdmin && req.user.userType !== "diagnostics");

  // Patient-app tokens never act on a branch.
  if (req.user && req.user.userType === "diagnostics") return next();
  if ((!header || header === "all") && !isStaff) return next();

  try {
    const allowed = isStaff
      ? await getStaffBranchIds(conn, req.hospitalId, req.user.id)
      : [];

    if (!header || header === "all") {
      if (!allowed.length) return next();
      const branches = await getHospitalBranches(conn, req.hospitalId);
      const first = branches.find(
        (b) => b.active !== false && allowed.includes(String(b._id)),
      );
      if (!first) {
        return res.status(403).json({
          code: "BRANCH_NOT_ALLOWED",
          message: "No active branch is assigned to your account.",
        });
      }
      return attach(req, first, next);
    }

    if (!/^[a-f0-9]{24}$/.test(header) || !mongoose.Types.ObjectId.isValid(header)) {
      return res.status(400).json({ code: "INVALID_BRANCH", message: "Invalid branch ID" });
    }

    const branches = await getHospitalBranches(conn, req.hospitalId);
    const branch = branches.find((b) => String(b._id) === header);
    if (!branch || branch.active === false) {
      return res.status(400).json({
        code: "INVALID_BRANCH",
        message: "Selected branch is not available. Please choose another branch.",
      });
    }
    if (allowed.length && !allowed.includes(String(branch._id))) {
      return res.status(403).json({
        code: "BRANCH_NOT_ALLOWED",
        message: "You do not have access to this branch.",
      });
    }
    return attach(req, branch, next);
  } catch (err) {
    console.error("branchContext error:", err.message);
    return res.status(503).json({ message: "Unable to resolve branch" });
  }
}

function attach(req, branch, next) {
  req.branch = {
    _id: branch._id,
    name: branch.name,
    code: branch.code,
    isDefault: Boolean(branch.isDefault),
  };
  req.branchId = String(branch._id);
  const scope = getTenantScope();
  if (scope) scope.branchId = branch._id;
  return next();
}

module.exports = branchContext;
