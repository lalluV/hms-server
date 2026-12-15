const mongoose = require("mongoose");
const { getTenantScope } = require("./tenantContext");
const { TtlCache } = require("./ttlCache");

/**
 * Multi-branch support for hospital tenants.
 *
 * Model:
 *   - Each hospital has one or more Branch documents; exactly one isDefault
 *     ("Main"), created lazily by ensureDefaultBranch().
 *   - Operational records carry an OPTIONAL branchId (branchFieldPlugin).
 *     Records without one belong to the default branch, so data written
 *     before branches existed keeps behaving exactly as it did.
 *   - Patients are hospital-wide and never branch-scoped.
 *
 * Request flow (middleware/branchContext.js):
 *   - The client sends the selected branch as `x-branch-id` (optional).
 *   - When a branch is selected, new records are stamped with it and list
 *     endpoints filter with branchFilter(req). Without a header, nothing is
 *     filtered (today's behaviour), unless the staff member is restricted to
 *     specific branches.
 */

const BRANCH_HEADER = "x-branch-id";
const DEFAULT_BRANCH_NAME = "Main";
const DEFAULT_BRANCH_CODE = "MAIN";

const { ObjectId } = mongoose.Types;

// ---------------------------------------------------------------------------
// Schema plugin
// ---------------------------------------------------------------------------

/**
 * The request scope that applies to this model's connection, or null when
 * running outside a tenant request (scripts, jobs) or on another connection.
 */
function requestScopeFor(model) {
  const scope = getTenantScope();
  if (!scope) return null;
  if (scope.connection && model && model.db && model.db !== scope.connection) {
    return null;
  }
  return scope;
}

const UPDATE_HOOKS = [
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "updateMany",
  "updateOne",
];

function stripBranchFromUpdate() {
  if (!requestScopeFor(this.model)) return;
  const update = this.getUpdate && this.getUpdate();
  if (!update || typeof update !== "object" || Array.isArray(update)) return;
  delete update.branchId;
  for (const op of ["$set", "$setOnInsert", "$unset"]) {
    if (update[op] && typeof update[op] === "object") delete update[op].branchId;
  }
}

/**
 * Adds an optional `branchId` to a schema.
 *
 * Inside a tenant request the branch comes only from the validated
 * `x-branch-id` header (middleware/branchContext.js): new documents get the
 * selected branch (or none = main branch when no branch is selected), and a
 * client-supplied branchId in a body can neither plant a record in another
 * branch nor move an existing one. Outside requests (scripts, migrations)
 * branchId is left exactly as provided.
 */
function branchFieldPlugin(schema) {
  if (!schema.path("branchId")) {
    schema.add({
      branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch" },
    });
  }

  schema.pre("save", function stampBranchOnSave() {
    const scope = requestScopeFor(this.constructor);
    if (!scope) return;
    if (this.isNew) {
      this.set("branchId", scope.branchId || undefined);
    } else if (this.isModified("branchId")) {
      // Body-driven doc.set(req.body) must not move a record between branches:
      // restore the value loaded from the DB (Mongoose keeps it in savedState).
      const saved = this.$__ && this.$__.savedState;
      const original =
        saved && Object.prototype.hasOwnProperty.call(saved, "branchId")
          ? saved.branchId
          : undefined;
      this.set("branchId", original);
      this.unmarkModified("branchId");
    }
  });

  schema.pre("insertMany", function stampBranchOnInsertMany(next, docs) {
    const scope = requestScopeFor(this);
    if (scope) {
      const list = Array.isArray(docs) ? docs : [docs];
      for (const doc of list) {
        if (!doc || typeof doc !== "object") continue;
        if (typeof doc.set === "function") doc.set("branchId", scope.branchId || undefined);
        else if (scope.branchId) doc.branchId = scope.branchId;
        else delete doc.branchId;
      }
    }
    return next();
  });

  for (const hook of UPDATE_HOOKS) {
    schema.pre(hook, stripBranchFromUpdate);
  }
}

// ---------------------------------------------------------------------------
// List filtering
// ---------------------------------------------------------------------------

/**
 * Mongo filter fragment for the request's selected branch.
 * - No branch selected → {} (no filtering; current behaviour).
 * - Default branch     → its id OR no branchId (legacy records are Main's).
 * - Other branch       → exactly that branch.
 */
function branchFilter(req) {
  const branch = req && req.branch;
  if (!branch || !branch._id) return {};
  const id = new ObjectId(String(branch._id));
  if (branch.isDefault) {
    return { branchId: { $in: [id, null] } };
  }
  return { branchId: id };
}

/** Merges branchFilter(req) into an existing filter object (mutates + returns). */
function applyBranchFilter(req, filter = {}) {
  const extra = branchFilter(req);
  if (!extra.branchId) return filter;
  if (filter.branchId === undefined) {
    filter.branchId = extra.branchId;
  } else {
    filter.$and = [...(filter.$and || []), { branchId: extra.branchId }];
  }
  return filter;
}

/** True when the request has a selected branch. */
function hasBranch(req) {
  return Boolean(req && req.branch && req.branch._id);
}

// ---------------------------------------------------------------------------
// Branch lookups (cached per hospital)
// ---------------------------------------------------------------------------

const branchCache = new TtlCache({
  ttlMs: Number(process.env.BRANCH_CACHE_MS || 30_000),
  maxEntries: 20_000,
});
const staffBranchCache = new TtlCache({
  ttlMs: Number(process.env.STAFF_BRANCH_CACHE_MS || 60_000),
  maxEntries: 50_000,
});

function getBranchModel(conn) {
  if (conn.models.Branch) return conn.models.Branch;
  return conn.model("Branch", require("../models/Branch").schema);
}

function toHospitalObjectId(hospitalId) {
  return new ObjectId(String(hospitalId));
}

function sortBranches(list) {
  return [...list].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

/** All branches of a hospital (active and inactive), default first. */
async function getHospitalBranches(conn, hospitalId) {
  const key = String(hospitalId);
  const cached = branchCache.get(key);
  if (cached) return cached;
  const Branch = getBranchModel(conn);
  const list = await Branch.find({ hospitalId: toHospitalObjectId(hospitalId) }).lean();
  const sorted = sortBranches(list);
  branchCache.set(key, sorted);
  return sorted;
}

function invalidateBranchCache(hospitalId) {
  if (hospitalId) branchCache.delete(String(hospitalId));
  else branchCache.clear();
}

/**
 * Idempotently creates the hospital's default "Main" branch and returns all
 * branches. Safe under concurrency (unique partial index on isDefault).
 */
async function ensureDefaultBranch(conn, hospitalId, defaults = {}) {
  const existing = await getHospitalBranches(conn, hospitalId);
  if (existing.some((b) => b.isDefault)) return existing;

  const Branch = getBranchModel(conn);
  const hid = toHospitalObjectId(hospitalId);
  const insert = {
    hospitalId: hid,
    name: DEFAULT_BRANCH_NAME,
    code: DEFAULT_BRANCH_CODE,
    active: true,
    isDefault: true,
  };
  if (defaults.address) insert.address = String(defaults.address).slice(0, 500);
  if (defaults.phone) insert.phone = String(defaults.phone).slice(0, 30);

  // A hospital may already use the MAIN code for a non-default branch.
  const codeTaken = existing.some((b) => b.code === DEFAULT_BRANCH_CODE);
  if (codeTaken) insert.code = `MAIN-${String(hid).slice(-4).toUpperCase()}`;

  try {
    await Branch.updateOne(
      { hospitalId: hid, isDefault: true },
      { $setOnInsert: insert },
      { upsert: true },
    );
  } catch (err) {
    // Concurrent creator won the race: the default branch now exists.
    if (err?.code !== 11000) throw err;
  }
  invalidateBranchCache(hospitalId);
  return getHospitalBranches(conn, hospitalId);
}

/** Branch ids a staff member is restricted to ([] = all branches). */
async function getStaffBranchIds(conn, hospitalId, staffId) {
  const key = `${hospitalId}:${staffId}`;
  const cached = staffBranchCache.get(key);
  if (cached !== undefined) return cached;
  let ids = [];
  if (ObjectId.isValid(String(staffId))) {
    const Staff = conn.model("Staff");
    const staff = await Staff.findOne({
      _id: new ObjectId(String(staffId)),
      hospitalId: toHospitalObjectId(hospitalId),
    })
      .select("branchIds")
      .lean();
    ids = Array.isArray(staff?.branchIds) ? staff.branchIds.map(String) : [];
  }
  staffBranchCache.set(key, ids);
  return ids;
}

function invalidateStaffBranches(hospitalId, staffId) {
  if (hospitalId && staffId) staffBranchCache.delete(`${hospitalId}:${staffId}`);
  else staffBranchCache.clear();
}

/** Client-safe shape for a branch. */
function toClientBranch(b) {
  return {
    _id: String(b._id),
    id: String(b._id),
    name: b.name,
    code: b.code,
    address: b.address || "",
    phone: b.phone || "",
    active: b.active !== false,
    isDefault: Boolean(b.isDefault),
  };
}

/**
 * Active branches a staff member may switch to (ensures Main exists).
 * @param {string[]} [staffBranchIds] restriction list; empty = all branches
 */
async function listBranchesForStaff(conn, hospitalId, staffBranchIds = [], defaults = {}) {
  const all = await ensureDefaultBranch(conn, hospitalId, defaults);
  const allowed = (staffBranchIds || []).map(String);
  return all
    .filter((b) => b.active !== false)
    .filter((b) => !allowed.length || allowed.includes(String(b._id)))
    .map(toClientBranch);
}

/**
 * Validates and normalises a branchIds array from a request body against the
 * hospital's branches. Returns { ok, value } or { ok: false, message }.
 */
async function normalizeBranchIdsInput(conn, hospitalId, input) {
  if (input === undefined) return { ok: true, value: undefined };
  if (input === null || input === "") return { ok: true, value: [] };
  if (!Array.isArray(input)) {
    return { ok: false, message: "branchIds must be an array of branch IDs" };
  }
  const ids = [...new Set(input.map((v) => String(v || "").trim()).filter(Boolean))];
  if (ids.some((id) => !ObjectId.isValid(id))) {
    return { ok: false, message: "branchIds contains an invalid branch ID" };
  }
  if (!ids.length) return { ok: true, value: [] };
  const branches = await getHospitalBranches(conn, hospitalId);
  const known = new Set(branches.map((b) => String(b._id)));
  if (ids.some((id) => !known.has(id))) {
    return { ok: false, message: "branchIds contains a branch that does not belong to this hospital" };
  }
  return { ok: true, value: ids.map((id) => new ObjectId(id)) };
}

module.exports = {
  BRANCH_HEADER,
  DEFAULT_BRANCH_NAME,
  DEFAULT_BRANCH_CODE,
  branchFieldPlugin,
  branchFilter,
  applyBranchFilter,
  hasBranch,
  getBranchModel,
  getHospitalBranches,
  invalidateBranchCache,
  ensureDefaultBranch,
  getStaffBranchIds,
  invalidateStaffBranches,
  listBranchesForStaff,
  normalizeBranchIdsInput,
  toClientBranch,
};
