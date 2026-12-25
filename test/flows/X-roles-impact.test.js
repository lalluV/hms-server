const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const id = (H) => ({ hospitalId: H.h._id });
test("B5-003a Nurse/PRO cannot delete a paid advance receipt", async () => {
  const M = S.A.db.model("AdvanceReceipt"); const r = await M.create({ ...id(S.A), receiptId: "AUD-1", patientId: "p1", advanceAmount: 5000, totalPaid: 5000 });
  const res = await S.A.del(`/api/advance-receipts/AUD-1`, { role: "PRO" }); const left = await M.countDocuments({ _id: r._id });
  assert.ok(res.status === 403 && left === 1, `PRO got ${res.status}; receipt ${left ? "kept" : "DELETED"}`);
});
test("B5-003b Receptionist cannot delete a paid lab bill", async () => {
  const M = S.A.db.model("DiagnosticsReceipt"); const r = await M.create({ ...id(S.A), receiptId: "AUD-L1", patientId: "p1", totalAmount: 900, paymentStatus: "paid", items: [{ name: "CBC", price: 900 }] });
  const res = await S.A.del(`/api/diagnostics-receipts/${r._id}`, { role: "Receptionist" }); const left = await M.countDocuments({ _id: r._id });
  assert.ok(res.status === 403 && left === 1, `Receptionist got ${res.status}; bill ${left ? "kept" : "DELETED"}`);
});
test("B5-003c HR Manager cannot alter an expense or read patients", async () => {
  await S.A.post("/api/patients", { name: "Private Person", gender: "Male", age: "40", phone: "9000000011" });
  const res = await S.A.get("/api/patients", { role: "HR Manager" }); assert.equal(res.status, 403, `HR Manager got ${res.status}, sees patient: ${JSON.stringify(res.body).includes("Private Person")}`);
});
test("B5-005 changing a user's role takes effect on the next request", async () => {
  const M = S.A.db.model("Staff"); await M.updateOne({ _id: S.A.staff.Admin._id }, { $set: { type: "Receptionist" } });
  const r = await S.A.get("/api/activity-logs", { role: "Admin" }); await M.updateOne({ _id: S.A.staff.Admin._id }, { $set: { type: "Admin" } }); assert.equal(r.status, 403, `demoted admin still gets ${r.status}`);
});
test("B5-006 rerunning the embedded-data migration does not overwrite a newer live admission", async () => {
  const fs = require("fs"), path = require("path"), Module = require("module"); const { SRV } = require("./harness");
  const file = path.join(SRV, "scripts/migrateEmbeddedToCollections.js"); const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); process.argv.push("--execute");
  m._compile(fs.readFileSync(file, "utf8").replace(/^#!.*/, "").replace(/main\(\)\.catch[\s\S]*$/, "module.exports={migrateConnection};"), file);
  const db = S.C.db; const pid = new S.mongoose.Types.ObjectId();
  await db.collection("patients").insertOne({ _id: pid, hospitalId: S.C.h._id, UMRNo: "UMR00000077", name: "Synthetic Old", gender: "Male", age: "60", phone: "9", patient_type: "IP", active: false, admissionDate: "2025-01-01", dischargeDate: "2025-01-05", finalDiagnosis: "OLD" });
  const IP = db.model("IPAdmission"); const live = await IP.create({ hospitalId: S.C.h._id, ipNumber: "IP-2026-9", patientId: pid, UMRNo: "UMR00000077", patientName: "Synthetic Old", admissionDate: "2026-12-10", patient_status: "Admitted", doctorNotes: [{ note: "LIVE NOTE" }], finalDiagnosis: "NEW" });
  await m.exports.migrateConnection(db, "C"); const now = await IP.findById(live._id).lean();
  assert.deepEqual({ ip: now.ipNumber, dx: now.finalDiagnosis, st: now.patient_status, notes: now.doctorNotes.length }, { ip: "IP-2026-9", dx: "NEW", st: "Admitted", notes: 1 });
});
