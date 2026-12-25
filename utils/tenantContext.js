const { AsyncLocalStorage } = require("async_hooks");
const mongoose = require("mongoose");

/**
 * Request-scoped tenant isolation for the SHARED multi-tenant database.
 *
 * Shared-tier hospitals all live in one database (hms_shared). Any query that
 * forgets `hospitalId` in its filter would read or modify another hospital's
 * records. This module installs a global Mongoose plugin that, while a request
 * is running against the shared connection, forces `hospitalId` onto every
 * query, update, delete, aggregate and new document for models that have a
 * `hospitalId` path.
 *
 * Isolated-tier hospitals (one DB each) are not touched — legacy documents in
 * those DBs may lack `hospitalId`, and the DB boundary already isolates them.
 *
 * This file MUST be required before any model is compiled (top of server.js),
 * because Mongoose only applies global plugins to schemas compiled afterwards.
 */

const storage = new AsyncLocalStorage();

function runWithTenantScope(scope, fn) {
  return storage.run(scope, fn);
}

/**
 * Runs work that must see every branch of the hospital: the patient's medical
 * history, number series, "already admitted" checks and removing a patient.
 * Everything else stays inside the chosen branch (utils/branchScope.js).
 */
function acrossBranches(fn) {
  const scope = storage.getStore();
  if (!scope || scope.anyBranch) return Promise.resolve().then(fn);
  // Awaited inside, because a query only runs when it is awaited.
  return storage.run({ ...scope, anyBranch: true }, async () => await fn());
}

function getTenantScope() {
  return storage.getStore() || null;
}

function castHospitalId(schema, hospitalId) {
  const path = schema.path("hospitalId");
  if (!path) return null;
  if (path.instance === "ObjectId") {
    if (!mongoose.Types.ObjectId.isValid(hospitalId)) return null;
    return new mongoose.Types.ObjectId(String(hospitalId));
  }
  return String(hospitalId);
}

/** Returns the scope if it applies to this model's connection, else null. */
function activeScopeFor(model) {
  const scope = getTenantScope();
  if (!scope || !scope.enforce || !scope.connection || !scope.hospitalId) {
    return null;
  }
  if (!model || model.db !== scope.connection) return null;
  if (!model.schema || !model.schema.path("hospitalId")) return null;
  return scope;
}

function scopeQuery() {
  const scope = activeScopeFor(this.model);
  if (!scope) return;
  const hid = castHospitalId(this.model.schema, scope.hospitalId);
  if (hid === null) return;
  // Overwrites any caller-supplied hospitalId condition: within a tenant
  // request only that tenant's rows are ever visible.
  this.where({ hospitalId: hid });

  // Upserts / replacements must not plant a document under another tenant.
  const update = this.getUpdate && this.getUpdate();
  if (update && typeof update === "object" && !Array.isArray(update)) {
    if (update.$set && update.$set.hospitalId !== undefined) {
      update.$set.hospitalId = hid;
    }
    if (update.hospitalId !== undefined) {
      update.hospitalId = hid;
    }
    if (update.$setOnInsert && update.$setOnInsert.hospitalId !== undefined) {
      update.$setOnInsert.hospitalId = hid;
    }
  }
}

function scopeAggregate() {
  const model = this._model;
  const scope = activeScopeFor(model);
  if (!scope) return;
  const hid = castHospitalId(model.schema, scope.hospitalId);
  if (hid === null) return;
  const pipeline = this.pipeline();
  const first = pipeline[0] || {};
  // $geoNear / $search / $vectorSearch must stay first; insert right after.
  const mustBeFirst = ["$geoNear", "$search", "$searchMeta", "$vectorSearch"];
  const insertAt = mustBeFirst.some((k) => k in first) ? 1 : 0;
  pipeline.splice(insertAt, 0, { $match: { hospitalId: hid } });
}

function scopeSave() {
  const scope = activeScopeFor(this.constructor);
  if (!scope) return;
  const hid = castHospitalId(this.constructor.schema, scope.hospitalId);
  if (hid === null) return;
  if (this.isNew) {
    this.set("hospitalId", hid);
  } else if (String(this.get("hospitalId")) !== String(hid)) {
    throw new Error("Cross-tenant write blocked");
  }
}

function scopeInsertMany(next, docs) {
  const scope = activeScopeFor(this);
  if (!scope) return next();
  const hid = castHospitalId(this.schema, scope.hospitalId);
  if (hid === null) return next();
  const list = Array.isArray(docs) ? docs : [docs];
  for (const doc of list) {
    if (doc && typeof doc === "object") {
      if (typeof doc.set === "function") doc.set("hospitalId", hid);
      else doc.hospitalId = hid;
    }
  }
  return next();
}

const QUERY_HOOKS = [
  "countDocuments",
  "deleteMany",
  "deleteOne",
  "distinct",
  "find",
  "findOne",
  "findOneAndDelete",
  "findOneAndReplace",
  "findOneAndUpdate",
  "replaceOne",
  "updateMany",
  "updateOne",
];

function tenantScopePlugin(schema) {
  for (const hook of QUERY_HOOKS) {
    schema.pre(hook, scopeQuery);
  }
  schema.pre("aggregate", scopeAggregate);
  schema.pre("save", scopeSave);
  schema.pre("insertMany", scopeInsertMany);
}

let installed = false;
function installTenantScopePlugin() {
  if (installed) return;
  mongoose.plugin(tenantScopePlugin);
  installed = true;
}

installTenantScopePlugin();

module.exports = {
  acrossBranches,
  runWithTenantScope,
  getTenantScope,
  tenantScopePlugin,
  installTenantScopePlugin,
};
