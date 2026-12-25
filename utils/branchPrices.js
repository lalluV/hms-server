const mongoose = require("mongoose");
const { getTenantScope } = require("./tenantContext");

/**
 * Prices that differ per branch: services, lab and scan tests, doctors' fees.
 *
 * The item is shared, so its name, tests and parameters are kept once. Its
 * normal price fields hold the main branch's price; `branchPrices` holds what
 * another branch charges instead. A branch starts with Main's prices, and from
 * the first change on either side the two go their own way.
 *
 * Reading and saving work as if the item had only one price: these hooks put
 * the chosen branch's price in the normal fields, and save it where it belongs.
 */

const RAW = "rawPrices"; // query option: leave the stored prices as they are

function scopeOf(model) {
  const scope = getTenantScope();
  if (!scope?.severalBranches || (scope.connection && model.db !== scope.connection)) return null;
  // Nobody has chosen a branch (an owner looking at all of them): Main's prices.
  return { ...scope, branchId: scope.mustChoose ? scope.mainBranchId : scope.branchId };
}

const isMain = (scope) => String(scope.branchId) === String(scope.mainBranchId);
const entryOf = (list, branchId) => (list || []).find((e) => String(e.branchId) === String(branchId));
const pick = (fields, from) =>
  Object.fromEntries(fields.filter((f) => from?.[f] !== undefined && from[f] !== null).map((f) => [f, from[f]]));

/** The branchPrices list after this branch changed its price from `before`. */
function listAfterChange(scope, fields, stored, before, changed) {
  const list = (stored || []).map((e) => ({ branchId: e.branchId, ...pick(fields, e) }));
  if (!isMain(scope)) {
    const next = { ...pick(fields, before), ...pick(fields, entryOf(list, scope.branchId)), ...changed };
    return [...list.filter((e) => String(e.branchId) !== String(scope.branchId)), { branchId: scope.branchId, ...next }];
  }
  // Main changes its price: branches that never set their own keep today's.
  const others = (scope.branches || []).filter((b) => !b.isDefault && !entryOf(list, b._id));
  return [...list, ...others.map((b) => ({ branchId: b._id, ...pick(fields, before) }))];
}

/** Adds per-branch prices for `fields`. `canLeaveList`: a branch can take the item off its own list. */
function branchPricePlugin(schema, { fields, canLeaveList = false }) {
  const type = (field) => ({ type: schema.path(field).instance === "Number" ? Number : String });
  schema.add({
    branchPrices: {
      type: [{ _id: false, branchId: mongoose.Schema.Types.ObjectId, ...Object.fromEntries(fields.map((f) => [f, type(f)])) }],
      select: false,
      default: undefined,
    },
    ...(canLeaveList ? { offBranches: { type: [mongoose.Schema.Types.ObjectId], select: false, default: undefined } } : {}),
  });

  // Not with select(): after select("-password") Mongoose would leave the prices out as well.
  const withPrices = (query) => {
    query._fields = { ...query._fields, "+branchPrices": 1 };
  };
  const wantsPrices = (query) => {
    const shown = Object.entries(query.projection() || {}).filter(([k]) => k !== "_id" && !k.startsWith("+"));
    const only = shown.some(([, v]) => v === 1 || v === true);
    return !only || shown.some(([k]) => fields.includes(k));
  };

  function beforeRead() {
    const scope = scopeOf(this.model);
    if (!scope?.branchId || this.getOptions()[RAW]) return;
    if (canLeaveList && !Object.hasOwn(this.getFilter(), "offBranches")) this.where({ offBranches: { $ne: scope.branchId } });
    if (["countDocuments", "distinct"].includes(this.op) || !wantsPrices(this)) return;
    withPrices(this);
  }
  for (const hook of ["find", "findOne", "countDocuments", "distinct"]) schema.pre(hook, beforeRead);

  /** Shows the branch's price in the normal fields and remembers the stored ones. */
  function show(doc, scope) {
    if (!doc) return;
    const hydrated = typeof doc.$set === "function";
    const own = isMain(scope) ? null : entryOf(hydrated ? doc.get("branchPrices") : doc.branchPrices, scope.branchId);
    if (!hydrated) {
      if (own) Object.assign(doc, pick(fields, own));
      delete doc.branchPrices;
      return;
    }
    doc.$locals.storedPrices = Object.fromEntries(fields.map((f) => [f, doc.get(f)]));
    doc.$locals.branchPrices = JSON.parse(JSON.stringify(doc.get("branchPrices") || []));
    if (own) {
      for (const [field, value] of Object.entries(pick(fields, own))) {
        doc.$set(field, value);
        doc.unmarkModified(field);
      }
    }
  }
  function afterRead(result) {
    const scope = scopeOf(this.model);
    if (!scope?.branchId || this.getOptions()[RAW]) return;
    for (const doc of Array.isArray(result) ? result : [result]) if (doc && typeof doc === "object") show(doc, scope);
  }
  for (const hook of ["find", "findOne", "findOneAndUpdate"]) schema.post(hook, afterRead);

  // A changed price is saved for the chosen branch only.
  schema.pre("save", function savePrice() {
    const scope = scopeOf(this.constructor);
    const before = this.$locals.storedPrices;
    if (this.isNew || !scope?.branchId || !before) return;
    const changed = Object.fromEntries(fields.filter((f) => this.isModified(f)).map((f) => [f, this.get(f)]));
    if (!Object.keys(changed).length) return;
    const list = listAfterChange(scope, fields, this.$locals.branchPrices, before, changed);
    this.$locals.shownPrices = Object.fromEntries(fields.map((f) => [f, this.get(f)]));
    this.$locals.branchPrices = JSON.parse(JSON.stringify(list));
    this.set("branchPrices", list);
    if (isMain(scope)) {
      this.$locals.storedPrices = { ...before, ...changed };
      return;
    }
    for (const field of Object.keys(changed)) {
      this.set(field, before[field]);
      this.unmarkModified(field);
    }
  });
  schema.post("save", function showPrice() {
    const shown = this.$locals.shownPrices;
    if (!shown) return;
    delete this.$locals.shownPrices;
    for (const [field, value] of Object.entries(shown)) {
      this.set(field, value);
      this.unmarkModified(field);
    }
  });
  schema.pre("findOneAndUpdate", async function updatePrice() {
    const scope = scopeOf(this.model);
    const update = this.getUpdate();
    if (!scope?.branchId || this.getOptions()[RAW] || !update || Array.isArray(update)) return;
    if (wantsPrices(this)) withPrices(this);
    const from = [update, update.$set || {}];
    const sent = Object.assign({}, ...from.map((part) => pick(fields, part)));
    if (!Object.keys(sent).length) return;
    const stored = await this.model.findOne(this.getFilter()).setOptions({ [RAW]: true }).select("+branchPrices").lean();
    if (!stored) return;
    const now = { ...pick(fields, stored), ...(isMain(scope) ? {} : pick(fields, entryOf(stored.branchPrices, scope.branchId))) };
    const changed = Object.fromEntries(Object.entries(sent).filter(([f, v]) => String(v) !== String(now[f] ?? "")));
    if (!isMain(scope)) for (const part of from) for (const field of fields) delete part[field];
    if (!Object.keys(changed).length) return;
    this.set("branchPrices", listAfterChange(scope, fields, stored.branchPrices, stored, changed));
  });
}

/**
 * Takes an item off the chosen branch's list only. False when the hospital has
 * one branch, or no other branch still has it: then it goes for everyone.
 */
async function leaveBranchList(Model, id) {
  const scope = scopeOf(Model);
  if (!scope?.branchId) return false;
  const item = await Model.findOne({ _id: id }).setOptions({ [RAW]: true }).select("+offBranches").lean();
  const off = new Set([...(item?.offBranches || []), scope.branchId].map(String));
  if (!(scope.branches || []).some((b) => b.active !== false && !off.has(String(b._id)))) return false;
  await Model.updateOne({ _id: id }, { $addToSet: { offBranches: scope.branchId } });
  return true;
}

/** An item this branch had removed goes back on its list, so it is never kept twice. */
async function rejoinBranchList(Model, match) {
  const scope = scopeOf(Model);
  if (!scope?.branchId) return null;
  const item = await Model.findOne({ ...match, offBranches: scope.branchId }).setOptions({ [RAW]: true }).select("_id").lean();
  if (!item) return null;
  await Model.updateOne({ _id: item._id }, { $pull: { offBranches: scope.branchId } });
  return Model.findById(item._id);
}

module.exports = { branchPricePlugin, leaveBranchList, rejoinBranchList };
