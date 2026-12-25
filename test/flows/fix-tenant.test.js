// Hospital B must never read or change hospital A's records (both on the shared database).
const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const su = { role: "SuperAdmin" };
async function make(name, extra) {
  const M = S.A.db.model(name); const doc = { hospitalId: S.A.h._id, ...extra };
  for (const [p, q] of Object.entries(M.schema.paths)) if (q.isRequired && doc[p] === undefined) doc[p] = q.enumValues?.[0] ?? (q.instance === "Number" ? 1 : q.instance === "Date" ? new Date() : /Object/.test(q.instance) ? new S.mongoose.Types.ObjectId() : "x" + Math.random());
  return M.create(doc);
}
const raw = (name, id) => S.A.db.model(name).findById(id).lean();
// The other hospital gets a refusal and the record is untouched.
async function refused(name, id, method, url, body) {
  const before = JSON.stringify(await raw(name, id));
  const res = await S.B.call(method, url, body, su);
  assert.ok(res.status >= 400, `${method} ${url} -> ${res.status} ${JSON.stringify(res.body).slice(0, 150)}`);
  assert.equal(JSON.stringify(await raw(name, id)), before, `${method} ${url} changed hospital A's record`);
}
test("prescription", async () => {
  const p = await make("Prescription", { prescriptionId: "RX-T1", UMRNo: "UMRT1", doctorNotes: [{ content: "private" }] });
  for (const id of [p._id, "RX-T1"]) {
    await refused("Prescription", p._id, "GET", `/api/prescriptions/${id}`);
    await refused("Prescription", p._id, "PUT", `/api/prescriptions/${id}`, { symptoms: "overwritten" });
    await refused("Prescription", p._id, "DELETE", `/api/prescriptions/${id}`);
  }
  assert.equal((await S.A.get("/api/prescriptions/RX-T1", su)).status, 200);
  assert.equal((await S.A.put("/api/prescriptions/RX-T1", { symptoms: "ok" }, su)).status, 200);
});
test("patient looked up by id, UMR or phone", async () => {
  const p = await make("Patient", { name: "Secret Person", UMRNo: "UMRZZ9001", phone: "9111100000" });
  for (const id of [p._id, "UMRZZ9001", "umrzz9001", "9111100000"]) {
    await refused("Patient", p._id, "GET", `/api/patients/${id}`);
    await refused("Patient", p._id, "PUT", `/api/patients/${id}`, { name: "Changed" });
    await refused("Patient", p._id, "DELETE", `/api/patients/${id}`);
  }
  assert.equal((await S.A.get("/api/patients/UMRZZ9001", su)).status, 200);
});
test("department", async () => {
  const d = await make("Department", { name: "Cardio" });
  await refused("Department", d._id, "GET", `/api/departments/${d._id}`);
  await refused("Department", d._id, "PUT", `/api/departments/${d._id}`, { name: "Gone" });
  await refused("Department", d._id, "PUT", `/api/departments/${d._id}/status`, { status: "Inactive" });
  await refused("Department", d._id, "DELETE", `/api/departments/${d._id}`);
  assert.equal((await S.A.put(`/api/departments/${d._id}`, { name: "Cardiology", hospitalId: S.B.id }, su)).status, 200);
  assert.equal(String((await raw("Department", d._id)).hospitalId), S.A.id, "update moved the record to another hospital");
});
test("pharmacy stock", async () => {
  const i = await make("PharmacyInventory", { item_code: "TEN1", batches: [] });
  await refused("PharmacyInventory", i._id, "PUT", `/api/pharmacy/${i._id}/quantity`, { quantity: 0 });
  await refused("PharmacyInventory", i._id, "DELETE", `/api/pharmacy/${i._id}`);
});
test("pharmacy receipt", async () => {
  const r = await make("PharmacyReceipt", { receiptId: "PR-T1", type: "pharmacy-sale" });
  await refused("PharmacyReceipt", r._id, "PATCH", `/api/pharmacy-receipts/${r._id}/status`, { status: "cancelled" });
  for (const id of [r._id, "PR-T1"]) {
    await refused("PharmacyReceipt", r._id, "GET", `/api/pharmacy-receipts/${id}`);
    await refused("PharmacyReceipt", r._id, "PUT", `/api/pharmacy-receipts/${id}`, { status: "x" });
    await refused("PharmacyReceipt", r._id, "DELETE", `/api/pharmacy-receipts/${id}`);
  }
});
