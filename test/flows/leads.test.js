// Trial requests from the docmynd.com form: anyone may send one, only the platform admin may read them.
const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S, admin; test.before(async () => { S = await boot(); admin = S.A.hmsAdmin; }); test.after(() => S.stop());
const lead = { name: "Test Person", phone: "98765 43210", hospital: "Test Hospital", city: "Hyderabad", kind: "Hospital", size: "21 to 50 beds", start: "OPD, Pharmacy", time: "Morning" };
const send = (body) => S.A.post("/api/leads", body, { token: null });

test("a request is saved once and shown to the platform admin", async () => {
  assert.equal((await send(lead)).status, 201);
  assert.equal((await send(lead)).status, 201); // a retry
  const { status, body } = await admin("GET", "/api/leads");
  assert.equal(status, 200); assert.equal(body.total, 1); assert.equal(body.counts.new, 1);
  for (const key of Object.keys(lead)) assert.equal(body.leads[0][key], lead[key]);
});
test("hospital staff and strangers cannot read, change or delete leads", async () => {
  const id = (await admin("GET", "/api/leads")).body.leads[0]._id;
  for (const o of [{ token: null }, { role: "SuperAdmin" }, { role: "Admin" }]) {
    assert.equal((await S.A.get("/api/leads", o)).status, 401);
    assert.equal((await S.A.put(`/api/leads/${id}`, { status: "won" }, o)).status, 401);
    assert.equal((await S.A.del(`/api/leads/${id}`, o)).status, 401);
  }
});
test("bad requests are refused and unknown fields are dropped", async () => {
  for (const bad of [{}, { ...lead, phone: "123" }, { ...lead, name: " " }, { ...lead, name: { $ne: 1 } }, { ...lead, city: "x".repeat(500) }]) assert.equal((await send(bad)).status, 400);
  assert.equal((await send({ ...lead, hospital: "Bot", website: "spam" })).status, 201);
  assert.equal((await send({ ...lead, hospital: "Second", status: "won", note: "hi" })).status, 201);
  const { body } = await admin("GET", "/api/leads");
  assert.equal(body.total, 2); assert.equal(body.leads[0].hospital, "Second"); assert.equal(body.leads[0].status, "new"); assert.equal(body.leads[0].note, "");
});
test("the admin can search, update and delete", async () => {
  const found = await admin("GET", "/api/leads?search=second&status=new"); assert.equal(found.body.total, 1);
  const id = found.body.leads[0]._id;
  const saved = await admin("PUT", `/api/leads/${id}`, { status: "contacted", note: "Call on Monday" });
  assert.equal(saved.body.status, "contacted"); assert.equal(saved.body.note, "Call on Monday");
  assert.equal((await admin("PUT", `/api/leads/${id}`, { status: "nope" })).status, 400);
  assert.equal((await admin("DELETE", `/api/leads/${id}`)).status, 200);
  assert.equal((await admin("DELETE", `/api/leads/${id}`)).status, 404);
  assert.equal((await admin("GET", "/api/leads?search=second")).body.total, 0);
});
