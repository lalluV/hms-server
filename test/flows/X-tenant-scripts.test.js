const test = require("node:test"); const assert = require("node:assert/strict"); const path = require("path");
const { boot, SRV } = require("./harness"); let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const login = (code, userId, password) => fetch(S.base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: `http://${code}.localhost:5173` }, body: JSON.stringify({ userId, password }) });
test("B5-001 a newly provisioned isolated hospital has no accounts with built-in passwords", async () => {
  const Admin = S.mongoose.model("AdminUser"); const a = await Admin.create({ username: "aud", email: "aud@example.test", password: "x", role: "SuperAdmin" });
  const t = S.signToken({ adminUser: { id: String(a._id), email: a.email } });
  const r = await S.A.post("/api/hospitals", { name: "Synthetic New", code: "new-iso", tenancyMode: "isolated" }, { token: t });
  assert.ok(r.status < 300, JSON.stringify(r.body).slice(0, 300));
  const { PORTAL_STAFF_SEED } = require(path.join(SRV, "config/portalStaffSeed")); const open = [];
  for (const e of PORTAL_STAFF_SEED) if ((await login("new-iso", e.userId, e.password)).status === 200) open.push(e.type);
  assert.deepEqual(open, []);
});
test("B5-002 two shared hospitals can each have a staff user with the same login name", async () => {
  const mk = (H, id) => H.post("/api/staff", { id, userId: "reception", password: "Audit#12345", name: "R", type: "Receptionist", phone: "9000000009", email: `r@${H.code}.test` });
  const a = await mk(S.A, "EMP-A-900"), b = await mk(S.B, "EMP-B-900");
  assert.ok(a.status < 300, JSON.stringify(a.body)); assert.ok(b.status < 300, `second hospital got ${b.status} ${JSON.stringify(b.body)}`);
});
test("B5-003 a receptionist cannot change the master price list or delete bills", async () => {
  const r = await S.A.del("/api/diagnostics/64b000000000000000000001", { role: "Receptionist" }); assert.equal(r.status, 403);
});
test("B5-004 GET /date-range on receipts is reachable", async () => {
  for (const u of ["/api/pharmacy-receipts/date-range?startDate=2026-12-01&endDate=2026-12-31", "/api/indent-store/date-range?startDate=2026-12-01&endDate=2026-12-31"]) { const r = await S.A.get(u); assert.equal(r.status, 200, u + " " + JSON.stringify(r.body).slice(0, 150)); }
});
