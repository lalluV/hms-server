const mongoose = require("mongoose");
const { getTenantScope } = require("./tenantContext");
const { TtlCache } = require("./ttlCache");
const { noteVisit } = require("./branchPatients");

/**
 * Branches of one hospital. Each branch works like a hospital of its own.
 *
 *   - Exactly one branch isDefault ("Main"), created by ensureDefaultBranch().
 *     Records without a branchId were made before branches and belong to Main.
 *   - While a branch is chosen, branchFieldPlugin keeps every read, change and
 *     delete inside it, so a route that forgets the branch cannot leak or mix.
 *   - Only the patient's file is shared. The routes that may read it across
 *     branches are listed in config/branchAccess.js; code that must look
 *     everywhere (number series, "already admitted") says acrossBranches().
 *   - Prices of services, tests and doctors differ per branch: branchPrices.js.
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

const READ_HOOKS = ["countDocuments", "distinct", "find", "findOne"];
const WRITE_HOOKS = ["deleteMany", "deleteOne", "findOneAndDelete", ...UPDATE_HOOKS];

/** The branch rule that applies to this model now, or null. */
function branchRuleFor(model) {
  const scope = requestScopeFor(model);
  return scope && scope.branchRule && !scope.anyBranch ? scope : null;
}

function keepQueryInBranch() {
  const scope = branchRuleFor(this.model);
  if (!scope || this.$branchKept) return;
  this.$branchKept = true;
  const filter = this.getFilter();
  const { branchId, ...asked } = filter;
  this.$branchAsked = asked;
  if (branchId === undefined) this.where({ branchId: scope.branchRule });
  else this.and([{ branchId: scope.branchRule }]);
}

/** Remembers a record that was not found, so the answer can say which branch has it. */
function noteMissing(doc) {
  const scope = !doc && this.$branchAsked && branchRuleFor(this.model);
  if (scope) scope.missing = { model: this.model, filter: this.$branchAsked };
}

/** Does this branchId fall under the rule? The rule is an id or { $in: [...] }. */
function ruleAllows(rule, branchId) {
  const ids = rule.$in || [rule];
  return ids.some((id) => String(id || "") === String(branchId || ""));
}

/**
 * Adds an optional `branchId` to a schema.
 *
 * `readAll: true` is for papers in the patient's file (summaries, consents,
 * certificates): every branch can read them, only the branch that made one can
 * change it.
 * `branchOptional: true` is for the activity log: a change to the hospital or
 * its staff is noted without a branch.
 *
 * Inside a tenant request the branch comes only from the validated
 * `x-branch-id` header (middleware/branchContext.js): new documents get the
 * selected branch (or none = main branch when no branch is selected), and a
 * client-supplied branchId in a body can neither plant a record in another
 * branch nor move an existing one. Outside requests (scripts, migrations)
 * branchId is left exactly as provided.
 */
function branchFieldPlugin(schema, { readAll = false, branchOptional = false } = {}) {
  if (!schema.path("branchId")) {
    schema.add({
      branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch" },
    });
  }

  schema.pre("save", function stampBranchOnSave() {
    const scope = requestScopeFor(this.constructor);
    if (!scope) return;
    if (this.isNew) {
      if (scope.mustChoose && !scope.anyBranch && !branchOptional) throw branchError(scope, "choose");
      this.set("branchId", (!scope.mustChoose && scope.branchId) || undefined);
      this.$locals.newInBranch = scope;
      return;
    }
    const rule = branchRuleFor(this.constructor);
    if (rule && this.isSelected("branchId") && !ruleAllows(rule.branchRule, savedBranch(this))) {
      throw branchError(scope, "other", savedBranch(this));
    }
    if (this.isModified("branchId")) {
      // Body-driven doc.set(req.body) must not move a record between branches:
      // restore the value loaded from the DB (Mongoose keeps it in savedState).
      this.set("branchId", savedBranch(this));
      this.unmarkModified("branchId");
    }
  });

  schema.post("save", async function listPatientHere() {
    const scope = this.$locals.newInBranch;
    if (!scope) return;
    delete this.$locals.newInBranch;
    await noteVisit(this.db, this, scope).catch((e) => console.error("Patient's branch was not noted:", e.message));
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
  for (const hook of readAll ? WRITE_HOOKS : [...READ_HOOKS, ...WRITE_HOOKS]) {
    schema.pre(hook, keepQueryInBranch);
  }
  for (const hook of ["findOne", "findOneAndUpdate", "findOneAndDelete"]) schema.post(hook, noteMissing);
  if (!readAll) {
    schema.pre("aggregate", function keepAggregateInBranch() {
      const scope = branchRuleFor(this._model);
      if (scope) this.pipeline().unshift({ $match: { branchId: scope.branchRule } });
    });
  }
}

/** The branch a loaded record had in the database, whatever was set on it since. */
function savedBranch(doc) {
  const saved = doc.$__ && doc.$__.savedState;
  if (doc.isModified("branchId")) {
    return saved && Object.prototype.hasOwnProperty.call(saved, "branchId") ? saved.branchId : undefined;
  }
  return doc.get("branchId");
}

const CHOOSE_BRANCH = {
  code: "CHOOSE_BRANCH",
  message: "Choose the branch you are working in first. All branches is only for viewing.",
};

/** The name of the branch a record belongs to when that is not the chosen one, or "". */
function otherBranchName(branchId) {
  const scope = getTenantScope();
  if (!scope?.branchRule || ruleAllows(scope.branchRule, branchId)) return "";
  return branchNamed(scope.branches, branchId)?.name || "another branch";
}

const branchNamed = (branches = [], branchId) =>
  branches.find((b) => (branchId ? String(b._id) === String(branchId) : b.isDefault));

/** Stops a save; branchContext answers the request with scope.refusal. */
function branchError(scope, kind, branchId) {
  const refusal = kind === "choose" ? CHOOSE_BRANCH : otherBranchRefusal(scope.branches, branchId);
  scope.refusal = refusal;
  return Object.assign(new Error(refusal.message), { status: 409, code: refusal.code });
}

/** "This was made in Main…", for a record of another branch. */
function otherBranchRefusal(branches = [], branchId) {
  const name = branchNamed(branches, branchId)?.name || "another branch";
  return {
    code: "OTHER_BRANCH",
    message: `This was made in ${name}. Choose ${name} at the top of the menu to change it.`,
  };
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
  if (!branch || !branch._id) return req?.branchRule ? { branchId: req.branchRule } : {};
  return { branchId: branchRule([branch]) };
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

/**
 * Which branch's stock a change belongs to. Lists on "All branches" show
 * everything, but a new bill is saved in one branch, so its stock must come
 * from that same branch: the chosen one, else Main. `record` (an old bill)
 * decides instead when given.
 * Returns { filter, where }; `where` explains a shortage on "All branches".
 */
async function stockScope(req, record) {
  const filter = { hospitalId: req.hospitalId };
  if (!record && hasBranch(req)) return { filter: applyBranchFilter(req, filter), where: "" };
  const branches = await getHospitalBranches(req.tenantDb, req.hospitalId);
  if (branches.length < 2) return { filter, where: "" };
  const main = branches.find((b) => b.isDefault);
  const own = record?.branchId && branches.find((b) => String(b._id) === String(record.branchId));
  const branch = own || main;
  if (!branch) return { filter, where: "" };
  return {
    filter: applyBranchFilter({ branch }, filter),
    where: record ? "" : ` in ${branch.name}. For another branch's stock, choose that branch at the top of the menu`,
  };
}

/** A return raised on "All branches" belongs to the branch of the bill it returns. */
function followBranch(req, original) {
  if (hasBranch(req) || !original?.branchId) return;
  const scope = getTenantScope();
  if (scope) scope.branchId = original.branchId;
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

/**
 * The branchId rule for a request: one branch, or the branches of an owner who
 * is viewing all of theirs. null = no rule.
 */
function branchRule(branches) {
  const ids = branches.map((b) => new ObjectId(String(b._id)));
  if (branches.some((b) => b.isDefault)) return { $in: [...ids, null] };
  return ids.length === 1 ? ids[0] : { $in: ids };
}

module.exports = {
  BRANCH_HEADER,
  CHOOSE_BRANCH,
  branchRule,
  otherBranchName,
  otherBranchRefusal,
  DEFAULT_BRANCH_NAME,
  DEFAULT_BRANCH_CODE,
  branchFieldPlugin,
  branchFilter,
  applyBranchFilter,
  stockScope,
  followBranch,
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
