const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S, P; test.before(async () => { S = await boot(); P = S.A.db.model("Patient"); }); test.after(() => S.stop());
const doc = { role: "Doctor" };
const admit = (body) => S.A.post("/api/ip-admissions", { doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a", gender: "Male", age: "70", ...body }, doc);
const make = (UMRNo, name, phone) => P.create({ hospitalId: S.A.h._id, UMRNo, name, phone, gender: "Male", age: "70", allergiesHistory: "Penicillin" });
test("another person's name and phone are refused and nothing changes", async () => {
  const b = await make("UMRER001", "Synthetic Bravo", "9000000901");
  const r = await admit({ UMRNo: b.UMRNo, name: "Synthetic Alpha", phone: "9000000902", allergiesHistory: "None" });
  assert.equal(r.status, 409); assert.equal(r.body.code, "IDENTITY_MISMATCH");
  const after = await P.findById(b._id).lean(); assert.equal(after.name, "Synthetic Bravo"); assert.equal(after.allergiesHistory, "Penicillin");
  assert.equal(await S.A.db.model("IPAdmission").countDocuments({ patientId: b._id }), 0);
});
for (const [label, umr, edit] of [["a corrected spelling", "UMRER002", { name: "Synthetic Charley", phone: "9000000903" }], ["a new phone number", "UMRER003", { name: "Synthetic Charlie", phone: "9000000999" }], ["a +91 prefix", "UMRER004", { name: "synthetic  charlie", phone: "+91 90000 00903" }]])
  test(`${label} is still accepted`, async () => {
    await make(umr, "Synthetic Charlie", "9000000903");
    const r = await admit({ UMRNo: umr, ...edit });
    assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  });
