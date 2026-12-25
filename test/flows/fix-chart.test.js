// Fix check: chart edits work from fresh data and are refused from stale data (B1-003)
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env;
test.before(async () => { env = await boot(); });
test.after(async () => { await env.stop(); });

test("edit and delete work with a fresh base, not with a stale one", async () => {
  const M = env.A.db.model("IPAdmission");
  const patient = await env.A.db.model("Patient").create({ hospitalId: env.A.h._id, name: "Chart", gender: "Male", age: "40", phone: "9000000001" });
  const stay = await M.create({ hospitalId: env.A.h._id, patientId: patient._id, UMRNo: "U-CHART", patientName: "Chart", patient_status: "Admitted", ipNumber: "IP-C1", admissionDate: new Date() });
  const url = `/api/ip-admissions/${stay._id}`;
  const put = (body) => env.A.put(url, body, { role: "Nurse" });
  const stored = async () => JSON.parse(JSON.stringify((await M.findById(stay._id).lean()).vitals));
  assert.equal((await put({ vitals: [{ time: "t1", bp: "90/60" }], base: { vitals: [] } })).status, 200);
  const first = await stored();
  assert.equal((await put({ vitals: [{ time: "t1", bp: "100/60" }], base: { vitals: first } })).status, 200);
  assert.equal((await put({ vitals: [], base: { vitals: first } })).status, 409);
  assert.equal((await put({ vitals: [], base: { vitals: await stored() } })).status, 200);
  assert.deepEqual(await stored(), []);
});
