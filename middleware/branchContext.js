const mongoose = require("mongoose");
const { acrossBranches, getTenantScope } = require("../utils/tenantContext");
const { SEES_ALL_BRANCHES, needsBranch, readsPatientFile } = require("../config/branchAccess");
const { normalizeRole } = require("../config/rolePermissions");
const {
  BRANCH_HEADER,
  CHOOSE_BRANCH,
  branchRule,
  getHospitalBranches,
  getStaffBranchIds,
  otherBranchRefusal,
} = require("../utils/branchScope");

const refuseBranch = (res, status, code, message) => res.status(status).json({ code, message });

/**
 * Decides, after tenantDb, which branch this request works in.
 *
 * - One branch only: nothing is filtered and nothing has to be chosen.
 * - `x-branch-id` sent: an open branch of this hospital this person may use.
 * - Nothing sent (or "all"): owners look at all their branches together but
 *   cannot save anything there. Everyone else is read as their first branch,
 *   and must choose one before saving when they work in several.
 *
 * Sets req.branch / req.branchId and the scope that keeps every query and new
 * record inside the branch (utils/branchScope.js).
 */
async function branchContext(req, res, next) {
  req.branch = null;
  req.branchId = null;

  const conn = req.tenantDb;
  if (!conn || !req.hospitalId) return next();
  // Patient-app tokens never act on a branch.
  if (req.user && req.user.userType === "diagnostics") return next();

  const rawHeader = req.get(BRANCH_HEADER);
  const header = typeof rawHeader === "string" ? rawHeader.trim().toLowerCase() : "";
  const chosen = header && header !== "all" ? header : "";
  const isStaff = Boolean(req.user && !req.isAdmin);
  if (!chosen && !isStaff) return next();

  try {
    if (chosen && (!/^[a-f0-9]{24}$/.test(chosen) || !mongoose.Types.ObjectId.isValid(chosen))) {
      return refuseBranch(res, 400, "INVALID_BRANCH", "Invalid branch ID");
    }
    const [branches, allowed] = await Promise.all([
      getHospitalBranches(conn, req.hospitalId),
      isStaff ? getStaffBranchIds(conn, req.hospitalId, req.user.id) : [],
    ]);
    const open = branches.filter((b) => b.active !== false);
    const mine = allowed.length ? open.filter((b) => allowed.includes(String(b._id))) : open;

    if (chosen) {
      const branch = open.find((b) => String(b._id) === chosen);
      if (!branch) {
        return refuseBranch(res, 400, "INVALID_BRANCH", "Selected branch is not available. Please choose another branch.");
      }
      if (!mine.includes(branch)) {
        return refuseBranch(res, 403, "BRANCH_NOT_ALLOWED", "You do not have access to this branch.");
      }
      return attach(req, res, next, { branches, branch });
    }

    // Never more than one branch: works as if branches did not exist.
    if (branches.length < 2) return next();
    if (!mine.length) {
      return refuseBranch(res, 403, "BRANCH_NOT_ALLOWED", "No active branch is assigned to your account.");
    }
    const owner = SEES_ALL_BRANCHES.includes(normalizeRole(req.user.type));
    if (mine.length === 1 && !(owner && header === "all")) return attach(req, res, next, { branches, branch: mine[0] });
    if (needsBranch(req)) return res.status(409).json(CHOOSE_BRANCH);
    if (owner) {
      return attach(req, res, next, { branches, viewing: allowed.length ? mine : null });
    }
    return attach(req, res, next, { branches, branch: mine[0], mustChoose: true });
  } catch (err) {
    console.error("branchContext error:", err.message);
    return res.status(503).json({ message: "Unable to resolve branch" });
  }
}

/** `branch` is the one chosen; `viewing` are the ones an owner looks at together. */
function attach(req, res, next, { branches, branch = null, viewing = null, mustChoose = !branch }) {
  if (branch) {
    req.branch = { _id: branch._id, name: branch.name, code: branch.code, isDefault: Boolean(branch.isDefault) };
    req.branchId = String(branch._id);
  }
  const rule = branch ? branchRule([branch]) : viewing && branchRule(viewing);
  req.branchRule = rule;

  const scope = getTenantScope();
  if (!scope) return next();
  Object.assign(scope, {
    branches,
    branchId: branch?._id,
    branchRule: rule,
    mustChoose,
    mainBranchId: branches.find((b) => b.isDefault)?._id,
    severalBranches: branches.length > 1,
    anyBranch: readsPatientFile(req),
  });
  if (rule) explainBranch(req, res, scope, rule);
  return next();
}

/** Amounts on a record. Bills stay with their branch; the medical part is shared. */
const MONEY = [
  "totalAmount", "discount", "paid", "due", "payments", "paymentSplit", "returnedAmount", "setOff", "billTotals",
  "finalBillAmount", "insurance", "preAuthAmount", "approvedAmount",
];

/**
 * Two things for the answer of a request made in one branch: amounts of other
 * branches are left out of a patient's file, and a record that was not found
 * because it belongs to another branch says so.
 */
function explainBranch(req, res, scope, rule) {
  const inBranch = (id) => (rule.$in || [rule]).some((own) => String(own || "") === String(id || ""));
  const isRecord = /^\/api\/(diagnostics-receipts|ip-admissions|prescriptions)$/.test(req.baseUrl);
  const nameOf = (id) => scope.branches.find((b) => (id ? String(b._id) === String(id) : b.isDefault))?.name || "";
  const asOtherBranch = (row) => {
    if (!row || typeof row !== "object" || inBranch(row.branchId)) return row;
    const plain = typeof row.toObject === "function" ? row.toObject() : { ...row };
    for (const key of MONEY) delete plain[key];
    if (Array.isArray(plain.items)) plain.items = plain.items.map(({ price, mrp, ...item }) => item);
    return { ...plain, otherBranch: true, branchName: nameOf(row.branchId) };
  };
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400 && scope.refusal) {
      return res.status(409) && send(scope.refusal);
    }
    if (res.statusCode === 404 && scope.missing && !scope.explained) {
      scope.explained = true;
      findElsewhere(scope).then((found) => (found ? res.status(409) && send(found) : send(body)), () => send(body));
      return res;
    }
    if (scope.anyBranch && isRecord && res.statusCode < 400) {
      if (Array.isArray(body)) return send(body.map(asOtherBranch));
      if (Array.isArray(body?.receipts)) return send({ ...body, receipts: body.receipts.map(asOtherBranch) });
      return send(asOtherBranch(body));
    }
    return send(body);
  };
}

async function findElsewhere(scope) {
  const { model, filter } = scope.missing;
  // Only for one record asked for by its own number, never for a search.
  if (!/"(?!hospitalId|branchId|patientId|doctorId|UMRNo)(_id|id|reference|[a-zA-Z]*(Id|No|Number))"/.test(JSON.stringify(filter))) return null;
  const doc = await acrossBranches(() => model.findOne({ ...filter }).select("branchId").lean());
  return doc ? otherBranchRefusal(scope.branches, doc.branchId) : null;
}

module.exports = branchContext;
