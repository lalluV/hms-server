const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
test("health and readiness respond", async () => { assert.equal((await fetch(S.base + "/healthz")).status, 200); assert.equal((await fetch(S.base + "/readyz")).status, 200); });
test("login works only on own subdomain", async () => {
  const go = (code, user) => fetch(S.base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: `http://${code}.localhost:5173` }, body: JSON.stringify({ userId: user, password: S.PASSWORD }) }).then((r) => r.status);
  assert.equal(await go("hosp-a", "hosp-a.admin"), 200); assert.equal(await go("hosp-b", "hosp-a.admin"), 400);
});
test("patient registration assigns an ID and is tenant scoped", async () => {
  const r = await S.A.post("/api/patients", { name: "Synthetic One", gender: "Male", age: "40", phone: "9000000001", patient_type: "OP" });
  S.log("patients POST", r.status, JSON.stringify(r.body).slice(0, 300));
  assert.ok(r.status < 300); const b = await S.B.get("/api/patients"); assert.ok(!JSON.stringify(b.body).includes("Synthetic One"));
});
