// Lead second pass: runtime checks for P0 findings that were only source-confirmed.
const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const doc = (M, d) => { for (const p of Object.keys(M.schema.paths)) { const q = M.schema.paths[p]; if (q.isRequired && d[p] === undefined && !p.includes(".")) d[p] = q.instance === "Number" ? 1 : q.instance === "Date" ? new Date() : q.enumValues?.[0] || "audit-" + p; } return d; };
const mk = async (T, name, d) => { const M = T.db.model(name); return M.create(doc(M, { hospitalId: T.h._id, ...d })); };
const person = (T, n) => mk(T, "Patient", { name: n, gender: "Male", age: "40", phone: "9000000001" });
const visit = (T, p, id, d = {}) => mk(T, "Prescription", { prescriptionId: id, patientId: p._id, UMRNo: p.UMRNo, date: new Date().toISOString(), medicineData: [], ...d });
test("B1-012 a patient with an open admission cannot be deleted", async () => {
  const p = await person(S.A, "Open Stay"); const a = await mk(S.A, "IPAdmission", { patientId: p._id, UMRNo: p.UMRNo, patient_status: "Admitted", ipNumber: "IP-R1" });
  const r = await S.A.del(`/api/patients/${p.UMRNo}`, undefined, { role: "Receptionist" });
  const left = await S.A.db.model("Patient").findById(p._id).lean(); const stay = await S.A.db.model("IPAdmission").findById(a._id).lean();
  assert.ok(left, `DELETE gave ${r.status}; patient gone, stay still ${stay?.patient_status}`);
});
test("B1-018 public prescription carries no stamp from another hospital", async () => {
  await mk(S.B, "Stamp", { id: "STB", name: "HOSPITAL-B STAMP", imageUrl: "https://example.invalid/b.png", category: "hospital", department: "General", isActive: true });
  const p = await person(S.A, "Public Rx"); await visit(S.A, p, "RX-PUB-1", { medicineData: [{ name: "Dolo 650" }] });
  const tok = require("../../utils/prescriptionToken").createPrescriptionToken({ hospitalId: S.A.id, patientId: p.UMRNo, prescriptionId: "RX-PUB-1" }); const url = "/api/prescriptions/public/" + encodeURIComponent(tok); const r = await S.A.get(url, { token: null });
  assert.equal(r.status, 200, `setup: ${url} ${r.status} ${JSON.stringify(r.body).slice(0, 150)}`); assert.equal(JSON.stringify(r.body).includes("HOSPITAL-B STAMP"), false, "Hospital B stamp on Hospital A prescription");
});
test("B1-019 a stale visit save does not remove another user's medicine", async () => {
  const p = await person(S.A, "Stale Rx"); await visit(S.A, p, "RX-ST-1", { doctorId: String(S.A.staff.Doctor._id), medicineData: [{ name: "Aspirin 75" }] });
  const u = "/api/prescriptions/RX-ST-1"; const one = await S.A.put(u, { medicineData: [{ name: "Aspirin 75" }, { name: "Insulin" }] }, { role: "Doctor" }); assert.equal(one.status, 200, JSON.stringify(one.body).slice(0, 150));
  const two = await S.A.put(u, { medicineData: [{ name: "Aspirin 75" }, { name: "Pantop 40" }] }, { role: "Nurse" });
  const now = (await S.A.db.model("Prescription").findOne({ prescriptionId: "RX-ST-1" }).lean()).medicineData.map((m) => m.name); assert.ok(now.includes("Insulin"), `second save ${two.status}; medicines now ${now}`);
});
test("B1-003 a stale admission save does not remove another user's vitals", async () => {
  const p = await person(S.A, "Stale IP"); const a = await mk(S.A, "IPAdmission", { patientId: p._id, UMRNo: p.UMRNo, patient_status: "Admitted", ipNumber: "IP-R2" }); const u = `/api/ip-admissions/${a._id}`;
  const one = await S.A.put(u, { vitals: [{ time: "t1", bp: "90/60" }] }, { role: "Nurse" }); assert.equal(one.status, 200, JSON.stringify(one.body).slice(0, 150)); const two = await S.A.put(u, { vitals: [{ time: "t2", bp: "120/80" }] }, { role: "Doctor" });
  const v = (await S.A.db.model("IPAdmission").findById(a._id).lean()).vitals.map((x) => x.time); assert.ok(v.includes("t1"), `second save ${two.status}; vitals now ${v}`);
});
test("B1-025 shared to isolated migration keeps fields outside the current schema", async () => {
  const H = await S.A.db.model("Patient").collection; const p = await person(S.B, "Legacy"); await H.updateOne({ _id: p._id }, { $set: { legacyOperationNotes: "Appendicectomy 2019" } });
  const { migrateHospitalTenancy } = require("../../services/tenancyMigrationService"); const r = await migrateHospitalTenancy(String(S.B.h._id), "isolated"); assert.equal(r.success, true);
  const { getTenantConnection } = require("../../utils/tenantDb"); const c = await getTenantConnection(String(S.B.h._id)); const moved = await c.model("Patient").collection.findOne({ _id: p._id }); const orig = await H.findOne({ _id: p._id });
  assert.ok(moved, "patient copied"); assert.equal(moved.legacyOperationNotes, "Appendicectomy 2019", `field lost; original still in shared DB: ${!!orig}`);
});
