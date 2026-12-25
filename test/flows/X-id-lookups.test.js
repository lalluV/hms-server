const test = require("node:test"); const assert = require("node:assert/strict"); const fs = require("fs"), path = require("path"); const { boot, SRV } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
test("X-001 every route that looks a record up by `id` uses a model that has an `id` field", () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(SRV, "routes"))) { const t = fs.readFileSync(path.join(SRV, "routes", f), "utf8");
    for (const m of t.matchAll(/(\w+)\.(findOne\w*|updateOne|deleteOne)\(\s*\{\s*id: ?req\.params/g)) { const model = S.A.db.models[m[1]] || S.A.db.models[m[1].replace(/Model$/, "")]; if (model && !model.schema.path("id")) bad.push(`${f}:${t.slice(0, m.index).split("\n").length} ${m[1]}.${m[2]}`); } }
  assert.deepEqual(bad, []);
});
for (const [name, base, seed] of [
  ["AdvanceReceipt", "/api/advance-receipts", { receiptId: "AR9", patientId: "p", advanceAmount: 100 }], ["Holiday", "/api/holidays", null], ["Action", "/api/actions", null], ["Shift", "/api/shifts", null], ["Leave", "/api/leaves", null], ["NurseDesc", "/api/nurse-desc", null], ["Stamp", "/api/stamps", null],
]) test(`X-002 ${name}: a record can be read by the _id the list returns`, async () => {
  const M = S.A.db.model(name); const doc = { hospitalId: S.A.h._id, ...(seed || {}) };
  for (const p of Object.keys(M.schema.paths)) { const q = M.schema.paths[p]; if (q.isRequired && doc[p] === undefined) doc[p] = q.instance === "Number" ? 1 : q.instance === "Date" ? new Date() : q.enumValues?.[0] || "audit-" + p; }
  const r = await M.create(doc); const res = await S.A.get(`${base}/${r._id}`, { role: "SuperAdmin" }); assert.equal(res.status, 200, `${name} has id path: ${!!M.schema.path("id")}; GET by _id gives ${res.status} ${JSON.stringify(res.body).slice(0, 90)}`);
});
