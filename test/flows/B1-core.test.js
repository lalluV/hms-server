// Batch B1. Each test asserts the CORRECT behaviour; a failure demonstrates the finding named in the title.
const test = require("node:test"); const assert = require("node:assert/strict"); const { boot } = require("./harness");
const { serviceReady } = require("./service-fixtures");
let S, A, B, n = 0;
test.before(async () => { S = await boot(); ({ A, B } = S); }); test.after(() => S.stop());
const show = (l, v) => S.log("  #", l, typeof v === "string" ? v : JSON.stringify(v).slice(0, 400));
const uniq = () => ++n;
async function ward(T, beds = 2) {
  const wardId = `W${uniq()}`;
  const r = await T.post("/api/wards", { wardId, wardName: `Ward ${wardId}`, price: 1000, status: "active", beds: Array.from({ length: beds }, (_, i) => ({ bed: `B${i + 1}`, status: "Empty" })) });
  assert.ok(r.status < 300, JSON.stringify(r.body)); return wardId;
}
const bodyFor = (w, bed, k = uniq()) => ({ name: `Synthetic P${k}`, gender: "Male", age: "40", phone: `90001${String(k).padStart(5, "0")}`, doctorId: "d1", consultantDoctor: "Dr Synthetic", ...(w ? { wardId: w, wardName: w, selectedBed: bed } : {}) });
async function admit(T, w, bed, extra = {}) {
  const r = await T.post("/api/ip-admissions", { ...bodyFor(w, bed), ...extra }); assert.ok(r.status < 300, JSON.stringify(r.body));
  return { id: r.body.admission._id, umr: r.body.patient.UMRNo, pid: r.body.patient._id, name: r.body.patient.name };
}
const stay = (T, id) => T.db.model("IPAdmission").findById(id).lean();
const wardDoc = (T, w) => T.db.model("Ward").findOne({ wardId: w, hospitalId: T.h._id }).lean();
const occ = async (T, w) => (await wardDoc(T, w)).beds.filter((b) => b.status === "Occupied").map((b) => b.bed);

test("SOUND concurrent admissions to one bed: exactly one wins", async () => {
  const w = await ward(A, 1);
  const rs = await Promise.all(Array.from({ length: 8 }, () => A.post("/api/ip-admissions", bodyFor(w, "B1"))));
  show("statuses", rs.map((r) => r.status)); assert.equal(rs.filter((r) => r.status < 300).length, 1);
  assert.equal(await A.db.model("IPAdmission").countDocuments({ hospitalId: A.h._id, wardId: w, patient_status: "Admitted" }), 1);
});
test("SOUND same patient admitted concurrently: one open stay", async () => {
  const w = await ward(A, 4); const p = await A.post("/api/patients", { name: "Synthetic Twin", gender: "Male", age: "30", phone: "9000299999", patient_type: "OP" });
  const umr = p.body.UMRNo || p.body.patient?.UMRNo; assert.ok(umr);
  const rs = await Promise.all([1, 2, 3, 4].map((i) => A.post("/api/ip-admissions", { ...bodyFor(w, `B${i}`), name: "Synthetic Twin", phone: "9000299999", UMRNo: umr })));
  show("statuses", rs.map((r) => r.status));
  assert.equal(await A.db.model("IPAdmission").countDocuments({ hospitalId: A.h._id, UMRNo: umr, patient_status: "Admitted" }), 1); assert.equal((await occ(A, w)).length, 1);
});
test("SOUND discharge frees the bed and is idempotent", async () => {
  const w = await ward(A, 1), a = await admit(A, w, "B1"); const r1 = await A.post(`/api/ip-admissions/${a.id}/discharge`, {}); const r2 = await A.post(`/api/ip-admissions/${a.id}/discharge`, {});
  assert.equal(r1.status, 200); assert.equal(r2.body.alreadyDischarged, true); assert.deepEqual(await occ(A, w), []);
});
test("SOUND hospital B cannot read or change hospital A's stay, patient or ward", async () => {
  const w = await ward(A, 1), a = await admit(A, w, "B1");
  const rs = [await B.get(`/api/ip-admissions/${a.id}`), await B.put(`/api/ip-admissions/${a.id}`, { complaints: "x" }), await B.post(`/api/ip-admissions/${a.id}/discharge`, {}), await B.get(`/api/patients/${a.pid}`), await B.del(`/api/wards/${w}`)];
  show("statuses", rs.map((r) => r.status)); assert.ok(rs.every((r) => r.status === 404)); assert.equal((await stay(A, a.id)).patient_status, "Admitted"); assert.ok(await wardDoc(A, w));
});
test("SOUND concurrent registrations get distinct UMR numbers", async () => {
  const rs = await Promise.all(Array.from({ length: 12 }, () => { const k = uniq(); return A.post("/api/patients", { name: `Synthetic R${k}`, gender: "Male", age: "30", phone: `90003${String(k).padStart(5, "0")}`, patient_type: "OP" }); }));
  const u = rs.map((r) => r.body.UMRNo || r.body.patient?.UMRNo); assert.ok(u.every(Boolean)); assert.equal(new Set(u).size, 12);
});
test("B1-001 outside report saved on a patient can be read back", async () => {
  const a = await admit(A); const r = await A.post(`/api/patients/${a.umr}/outside-reports`, { url: "http://127.0.0.1/x.pdf", name: "x.pdf", department: "Lab" });
  const g = await A.get(`/api/patients/${a.umr}/outside-reports`); show("post/get", [r.status, g.status, g.body]); assert.equal(r.status, 201); assert.ok(JSON.stringify(g.body).includes("x.pdf"));
});
test("B1-002 two shared hospitals can each have staff user ID 'reception1'", async () => {
  const mk = (T, id) => T.post("/api/staff", { id, userId: "reception1", password: "Audit#12345", name: "Synthetic R", type: "Receptionist" });
  const a = await mk(A, "EMP-A1"), b = await mk(B, "EMP-B1"), c = await B.post("/api/staff", { id: "EMP-A1", userId: "reception-b", password: "Audit#12345", name: "Synthetic R", type: "Receptionist" });
  show("A,B(same userId),B(same employee id)", [a.status, b.status, b.body, c.status, c.body]); assert.ok(a.status < 300); assert.ok(b.status < 300 && c.status < 300);
});
test("B1-003 doctor and nurse saving vitals from the same loaded chart keeps both", async () => {
  const a = await admit(A); const s0 = (await stay(A, a.id)).vitals || [];
  const v = (t) => ({ time: new Date().toISOString(), temperature: t, heartRate: "80" });
  const rs = await Promise.all([A.put(`/api/ip-admissions/${a.id}`, { vitals: [...s0, v("101")] }, { role: "Nurse" }), A.put(`/api/ip-admissions/${a.id}`, { vitals: [...s0, v("99")] }, { role: "Doctor" })]);
  const got = (await stay(A, a.id)).vitals; show("statuses, stored", [rs.map((r) => r.status), got.map((x) => x.temperature)]); assert.equal(got.length, s0.length + 2);
});
test("B1-003b stale treatment save does not erase another doctor's new medicine", async () => {
  const a = await admit(A); const m = (x) => ({ name: x, dosage: "1" }); await A.put(`/api/ip-admissions/${a.id}`, { treatment: [m("DrugA")] }, { role: "Doctor" });
  await A.put(`/api/ip-admissions/${a.id}`, { treatment: [m("DrugA"), m("DrugB")] }, { role: "Doctor" }); const r = await A.put(`/api/ip-admissions/${a.id}`, { treatment: [m("DrugA"), m("DrugC")] }, { role: "MO" });
  const got = (await stay(A, a.id)).treatment.map((x) => x.name); show("status, stored", [r.status, got]); assert.ok(got.includes("DrugB") || r.status === 409);
});
test("B1-004 general stay update cannot move a patient onto an occupied bed", async () => {
  const w = await ward(A, 2), a = await admit(A, w, "B1"), b = await admit(A, w, "B2"); const r = await A.put(`/api/ip-admissions/${b.id}`, { wardId: w, selectedBed: "B1" }, { role: "Receptionist" });
  const x = await stay(A, b.id); show("status, b bed, occupied", [r.status, x.selectedBed, await occ(A, w)]); assert.notEqual(x.selectedBed, "B1");
});
test("B1-005 ward edit from a form opened before an admission keeps the bed occupied", async () => {
  const w = await ward(A, 2); const form = (await A.get(`/api/wards/${w}`)).body; const a = await admit(A, w, "B1");
  const r = await A.put(`/api/wards/${w}`, { wardName: form.wardName, wardId: w, price: 1200, beds: form.beds, status: "active" }); const o = await occ(A, w); const second = await A.post("/api/ip-admissions", bodyFor(w, "B1"));
  show("ward put, occupied, second admission to same bed", [r.status, o, second.status, a.id]); assert.deepEqual(o, ["B1"]); assert.equal(second.status, 409);
});
test("B1-006 occupied ward cannot be deleted", async () => { const w = await ward(A, 1); await admit(A, w, "B1"); const r = await A.del(`/api/wards/${w}`, { role: "Receptionist" }); show("status", r.status); assert.ok(await wardDoc(A, w)); });
test("B1-009 a staff member demoted from Admin loses admin rights at once", async () => {
  const s = A.staff["IT Support"]; const bc = A.db.model("Staff"); const t = S.signToken({ user: { id: s._id, userId: s.userId, type: "Admin", hospitalId: A.id } });
  const live = (await bc.findById(s._id).lean()).type; const r = await A.post("/api/staff", { id: `EMP-x${uniq()}`, userId: `x${uniq()}`, password: "Audit#12345", name: "Synthetic", type: "Admin" }, { token: t });
  show("db role, status creating an Admin with old token", [live, r.status]); assert.equal(r.status, 403);
});
test("B1-012 patient with an open admission cannot be deleted", async () => {
  const w = await ward(A, 1), a = await admit(A, w, "B1"); const r = await A.del(`/api/patients/${a.pid}`, { role: "Receptionist" });
  const p = await A.db.model("Patient").findById(a.pid).lean(); show("status, patient exists, stay, bed", [r.status, !!p, (await stay(A, a.id))?.patient_status, await occ(A, w)]); assert.ok(p);
});
test("B1-014 readmitted legacy patient with active:false stays on the inpatient list", async () => {
  const a = await admit(A); await A.post(`/api/ip-admissions/${a.id}/discharge`, {}); await A.db.model("Patient").collection.updateOne({ UMRNo: a.umr, hospitalId: A.h._id }, { $set: { active: false } });
  const r = await A.post("/api/ip-admissions", { ...bodyFor(), name: a.name, UMRNo: a.umr }); assert.ok(r.status < 300); const l = await A.get("/api/ip-admissions?limit=200"); const p = await A.get("/api/patients?limit=500&patient_type=IP");
  show("in stays list, in patients list", [JSON.stringify(l.body).includes(a.umr), JSON.stringify(p.body).includes(a.umr)]); assert.ok(JSON.stringify(l.body).includes(a.umr));
});
async function visit(T, extra = {}) { const a = await admit(T); const r = await T.post("/api/prescriptions", { patientId: a.pid, prescriptionId: `RX${uniq()}`, date: new Date().toISOString(), doctorId: "d1", consultantDoctor: "Dr Synthetic", medicineData: [], ...extra }); assert.ok(r.status < 300, JSON.stringify(r.body)); const d = r.body.prescription || r.body; return { ...a, rx: d.prescriptionId, _id: d._id }; }
const rxDoc = (T, rx) => T.db.model("Prescription").findOne({ prescriptionId: rx, hospitalId: T.h._id }).lean();
test("B1-018 public prescription never shows another hospital's stamp", async () => {
  const v = await visit(B); await A.db.model("Stamp").create({ hospitalId: A.h._id, name: "HOSPITAL-A-SEAL", department: "General", category: "hospital", imageUrl: "http://127.0.0.1/a-seal.png", isActive: true });
  const { createPrescriptionToken } = require("../../utils/prescriptionToken"); const t = createPrescriptionToken({ hospitalId: B.id, patientId: v.umr, prescriptionId: v.rx });
  const r = await (await fetch(`${S.base}/api/prescriptions/public/${t}`)).json(); show("body", JSON.stringify(r).slice(-300)); assert.ok(r.prescription); assert.ok(!JSON.stringify(r).includes("a-seal.png"));
});
test("B1-019 pharmacy billed flag saved from a stale copy does not erase the doctor's medicine", async () => {
  const v = await visit(A, { medicineData: [{ name: "DrugA" }] }); const stale = (await rxDoc(A, v.rx)).medicineData;
  await A.put(`/api/prescriptions/${v.rx}`, { medicineData: [...stale, { name: "DrugB" }] }, { role: "Doctor" }); const r = await A.put(`/api/prescriptions/${v.rx}`, { medicineData: stale.map((m) => ({ ...m, pharmacyBilled: true })) }, { role: "Pharmacist" });
  const got = (await rxDoc(A, v.rx)).medicineData.map((m) => m.name); show("status, stored", [r.status, got]); assert.ok(got.includes("DrugB") || r.status === 409);
});
test("B1-020 receptionist cannot hard-delete a doctor's prescription", async () => { const v = await visit(A, { medicineData: [{ name: "DrugA" }] }); const r = await A.del(`/api/prescriptions/${v.rx}`, { role: "Receptionist" }); const d = await rxDoc(A, v.rx); show("status, exists", [r.status, !!d]); assert.ok(d); });
test("B1-029 service price and service bill can be edited by the id the API returns", async () => {
  const s = await A.post("/api/nurse-desc", { service_code: `S${uniq()}`, name: "Dressing", category: "Nursing", rate: 100 }); const id = s.body.id || s.body._id; const r = await A.put(`/api/nurse-desc/${id}`, { rate: 150 });
  await serviceReady(A, { patients: ["X"], services: [["TEN", "Ten", 10]] }); const a = await A.post("/api/actions", { receiptId: `A${uniq()}`, patientId: "X", items: [{ service_code: "TEN", name: "Ten", rate: 10, quantity: 1 }], paymentType: "cash", totalAmount: 10 }); const aid = a.body.id || a.body._id; const g = await A.get(`/api/actions/${aid}`); show("create, edit, bill create, bill get", [s.status, r.status, a.status, g.status, g.body]); assert.equal(r.status, 200); assert.equal(g.status, 200);
});
test("B1-030 discharge without payment fields does not mark the stay settled", async () => {
  const a = await admit(A); await A.db.model("IPAdmission").updateOne({ _id: a.id }, { $set: { discount: 500, insurance: 2000 } }); await A.post(`/api/ip-admissions/${a.id}/discharge`, {});
  const x = await stay(A, a.id); show("payment, discount, insurance", [x.paymentStatus, x.discount, x.insurance]); assert.notEqual(String(x.paymentStatus).toLowerCase(), "settled"); assert.equal(Number(x.discount), 500);
});
test("SOUND control: a transfer on its own moves the bed, and an ordinary readmission is listed", async () => {
  const w = await ward(A, 2), a = await admit(A, w, "B1"); const r = await A.post(`/api/ip-admissions/${a.id}/transfer-bed`, { toWardId: w, toWardName: w, toBed: "B2" }); show("transfer", [r.status, r.status < 300 ? (await stay(A, a.id)).selectedBed : r.body, await occ(A, w)]); assert.deepEqual(await occ(A, w), ["B2"]);
  const b = await admit(A); await A.post(`/api/ip-admissions/${b.id}/discharge`, {}); await A.post("/api/ip-admissions", { ...bodyFor(), name: b.name, UMRNo: b.umr }); const l = await A.get("/api/ip-admissions?limit=200"); show("listed", JSON.stringify(l.body).includes(b.umr)); assert.ok(JSON.stringify(l.body).includes(b.umr));
});
test("B1-031 transfer racing discharge or transfer never leaves a ghost bed", async () => {
  const bad = { td: 0, tt: 0 }, N = 25;
  for (let i = 0; i < N; i++) { const w = await ward(A, 2), a = await admit(A, w, "B1"); await Promise.all([A.post(`/api/ip-admissions/${a.id}/transfer-bed`, { toWardId: w, toWardName: w, toBed: "B2" }), A.post(`/api/ip-admissions/${a.id}/discharge`, {})]); const x = await stay(A, a.id), o = await occ(A, w); if (i === 0) show("first discharge race", [x.patient_status, x.selectedBed, o]); if (x.patient_status === "Discharged" ? o.length : o.length !== 1) bad.td++; }
  for (let i = 0; i < N; i++) { const w = await ward(A, 3), a = await admit(A, w, "B1"); await Promise.all(["B2", "B3"].map((b) => A.post(`/api/ip-admissions/${a.id}/transfer-bed`, { toWardId: w, toWardName: w, toBed: b }))); const x = await stay(A, a.id), o = await occ(A, w); if (i === 0) show("first transfer race", [x.selectedBed, o]); if (o.length !== 1 || o[0] !== x.selectedBed) bad.tt++; }
  show(`bad of ${N}`, bad); assert.deepEqual(bad, { td: 0, tt: 0 });
});
test("B1-034 same doctor, date and time cannot be booked twice", async () => { const ap = () => ({ name: `Synthetic ${uniq()}`, phone: "9000000000", doctor: "Dr S", doctorId: "d1", date: "2030-01-01", time: "10:00" }); const a = await A.post("/api/appointments", ap()), b = await A.post("/api/appointments", ap()); show("statuses", [a.status, b.status]); assert.ok(a.status < 300); assert.equal(b.status, 409); });
test("B1-036 two wards cannot share a wardId", async () => { const w = await ward(A, 1); const r = await A.post("/api/wards", { wardId: w, wardName: "dup", price: 1, beds: [] }); show("status", r.status); assert.ok(r.status >= 400); });
test("B1-037 doctor cannot change own consultation fee", async () => { const s = A.staff.Doctor; const r = await A.put(`/api/staff/${s.id}`, { opCharges: "9999" }, { role: "Doctor" }); const d = await A.db.model("Staff").findById(s._id).lean(); show("status, fee", [r.status, d.opCharges]); assert.notEqual(String(d.opCharges), "9999"); });
test("B1-038 final bill can still be recorded after a doctor discharges from the summary screen", async () => {
  const a = await admit(A); await A.post(`/api/ip-admissions/${a.id}/discharge`, { paymentStatus: "not_applicable", finalBillAmount: 0, discount: 0, insurance: 0 }, { role: "Doctor" });
  const r = await A.post(`/api/ip-admissions/${a.id}/discharge`, { paymentStatus: "Paid", finalBillAmount: 12000, discount: 100, insurance: 0 }, { role: "Accountant" }); const x = await stay(A, a.id); show("status, stored", [r.status, x.paymentStatus, x.finalBillAmount]); assert.equal(Number(x.finalBillAmount), 12000);
});
