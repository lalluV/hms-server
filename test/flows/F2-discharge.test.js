// F2: inpatient chart + discharge. Tests assert the CORRECT behaviour; a failure demonstrates the finding id.
const test = require("node:test"); const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"); const { boot } = require("./harness");
let S, n = 0; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const admit = async (extra = {}) => {
  n += 1;
  const r = await S.A.post("/api/ip-admissions", { name: `Synthetic F2 ${n}`, gender: "Female", age: "40", phone: `90000001${String(n).padStart(2, "0")}`, doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a", ...extra }, { role: "Doctor" });
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  return { id: r.body.admission._id, umr: r.body.UMRNo, patientId: r.body.patient._id };
};
const stay = (id) => S.A.db.model("IPAdmission").findById(id).lean();
const sum = (id) => S.A.db.model("DischargeSummary").findOne({ admissionId: id }).lean();
const save = (a, body, role = "Doctor") => S.A.post(`/api/discharge-draft/${a.umr}`, { admissionId: a.id, ...body }, { role });
const sign = async (a, role = "Doctor") => save(a, { finalDiagnosis: "Dengue", dischargeSummaryStatus: "approved", statusTransition: true, dischargeSummaryMeta: { status: "approved", approvedBy: { name: "Dr Invented", qualification: "MD" } } }, role);

test("control: a plain save cannot change a signed summary", async () => {
  const a = await admit(); assert.equal((await save(a, { finalDiagnosis: "Dengue" })).status, 200); assert.equal((await sign(a)).status, 200);
  assert.equal((await save(a, { finalDiagnosis: "changed" })).status, 409); assert.equal((await sum(a.id)).finalDiagnosis, "Dengue");
});
test("F2-002 a stale save must not overwrite a newer summary", async () => {
  const a = await admit();
  await save(a, { finalDiagnosis: "old", dischargeMedications: [] });
  const stale = await S.A.get(`/api/discharge-draft/${a.umr}?admissionId=${a.id}`, { role: "Nurse" });
  await save(a, { finalDiagnosis: "Dengue", dischargeMedications: [{ name: "Doctor medicine" }] });
  const r = await save(a, { ...stale.body.draft, admissionId: a.id }, "Nurse");
  const d = await sum(a.id); assert.equal(d.finalDiagnosis, "Dengue", `stale save returned ${r.status}`); assert.equal(d.dischargeMedications.length, 1);
});
test("F2-001 a blank save must not erase a populated draft", async () => {
  const a = await admit();
  await save(a, { finalDiagnosis: "Dengue", summarySections: [{ id: "c", title: "Course", body: "text" }], dischargeMedications: [{ name: "Doctor medicine" }] });
  const r = await save(a, { finalDiagnosis: "", summarySections: [], dischargeMedications: [] });
  const d = await sum(a.id); assert.equal(d.finalDiagnosis, "Dengue", `blank save returned ${r.status}`);
});
for (const role of ["Receptionist", "Pharmacist", "Accountant"]) test(`F2-005 ${role} must not sign a discharge summary`, async () => {
  const a = await admit(); await save(a, { finalDiagnosis: "Dengue" });
  const r = await sign(a, role); const d = await sum(a.id);
  assert.equal(r.status, 403, `got ${r.status}, status ${d.dischargeSummaryStatus}, signer printed as ${d.dischargeSummaryMeta?.approvedBy?.name}`);
});
test("F2-009 two overlapping chart saves must keep both entries", async () => {
  const a = await admit();
  const one = (await S.A.get(`/api/ip-admissions/${a.id}`, { role: "Nurse" })).body.vitals || [], two = (await S.A.get(`/api/ip-admissions/${a.id}`, { role: "Doctor" })).body.vitals || [];
  const r1 = await S.A.put(`/api/ip-admissions/${a.id}`, { vitals: [...one, { time: "t1", spo2: "88" }] }, { role: "Nurse" });
  const r2 = await S.A.put(`/api/ip-admissions/${a.id}`, { vitals: [...two, { time: "t2", spo2: "97" }] }, { role: "Doctor" });
  assert.equal(r1.status, 200); assert.equal(r2.status, 200);
  assert.deepEqual((await stay(a.id)).vitals.map((v) => v.time), ["t1", "t2"]);
});
test("F2-016 Receptionist must not rewrite treatment and doctor notes", async () => {
  const a = await admit();
  await S.A.put(`/api/ip-admissions/${a.id}`, { treatment: [{ name: "Doctor medicine", isActive: true }], doctorNotes: [{ content: "note" }] }, { role: "Doctor" });
  const r = await S.A.put(`/api/ip-admissions/${a.id}`, { treatment: [], doctorNotes: [] }, { role: "Receptionist" });
  const d = await stay(a.id); assert.equal(r.status, 403, `got ${r.status}; treatment ${d.treatment.length}, notes ${d.doctorNotes.length}`);
});
test("F2-016 a discharged stay's chart must be closed to ordinary edits", async () => {
  const a = await admit();
  await S.A.post(`/api/ip-admissions/${a.id}/discharge`, {}, { role: "Doctor" });
  const r = await S.A.put(`/api/ip-admissions/${a.id}`, { treatment: [{ name: "Added later" }] }, { role: "Nurse" });
  assert.ok(r.status >= 400, `got ${r.status}; treatment ${(await stay(a.id)).treatment.length}`);
});
test("F2-017 discharge from the summary screen must keep recorded bill values", async () => {
  const a = await admit();
  await S.A.put(`/api/ip-admissions/${a.id}`, { finalBillAmount: 52000, discount: 2000, insurance: 30000, paymentStatus: "pending" }, { role: "Accountant" });
  const before = await stay(a.id); assert.equal(Number(before.finalBillAmount), 52000);
  const r = await S.A.post(`/api/ip-admissions/${a.id}/discharge`, { dischargeCondition: "Stable", dischargeTo: "Home", dischargeDestination: "Home", paymentStatus: "not_applicable", finalBillAmount: 0, discount: 0, insurance: 0 }, { role: "Doctor" });
  assert.equal(r.status, 200); const d = await stay(a.id);
  assert.deepEqual([d.finalBillAmount, d.discount, d.insurance, d.paymentStatus].map(String), ["52000", "2000", "30000", "pending"]);
});
test("F2-017 the cashier's bill must be recorded after a doctor discharged from the summary screen", async () => {
  const a = await admit(); const zero = { paymentStatus: "not_applicable", finalBillAmount: 0, discount: 0, insurance: 0 };
  await S.A.post(`/api/ip-admissions/${a.id}/discharge`, zero, { role: "Doctor" });
  const r = await S.A.post(`/api/ip-admissions/${a.id}/discharge`, { finalBillAmount: 52000, paymentStatus: "Paid", discount: 2000, insurance: 0 }, { role: "Receptionist" });
  assert.equal(Number((await stay(a.id)).finalBillAmount), 52000, `cashier got ${r.status} "${r.body.message}"; bill stored as 0`);
});
test("F2-023 unquoted event handlers must not pass the public summary sanitiser", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../routes/dischargeDraft.js"), "utf8");
  assert.match(src, /safeHtml\(draft\?\.summary/, "the public summary goes through the cleaner");
  const { safeHtml: clean } = require("../../utils/safeHtml");
  assert.ok(!/onerror/i.test(clean("<img src=x onerror=console.log(1)>")));
  assert.ok(!/onload/i.test(clean("<b/onload=alert(1)>x</b>")));
  assert.ok(!/<script/i.test(clean("<scr<script></script>ipt>alert(1)</script>")));
  assert.equal(clean("<p><b>Stable</b></p>"), "<p><b>Stable</b></p>");
});
test("F2-018 discharge must not change a signed summary", async () => {
  const a = await admit(); await save(a, { finalDiagnosis: "Dengue", dischargeCondition: "Critical", dischargeDate: "2026-01-02", dischargeTime: "10:00" }); await sign(a);
  const before = await sum(a.id); await S.A.post(`/api/ip-admissions/${a.id}/discharge`, { dischargeDate: "2026-01-05", dischargeTime: "18:00", dischargeCondition: "Stable" }, { role: "Receptionist" });
  const d = await sum(a.id); assert.equal(d.dischargeSummaryStatus, "approved");
  assert.deepEqual([d.dischargeDate, d.dischargeTime, d.dischargeCondition], [before.dischargeDate, before.dischargeTime, before.dischargeCondition]);
});
test("F2-011 admitting with B's UMR and A's identity must be refused", async () => {
  const P = S.A.db.model("Patient");
  const r0 = await S.A.post("/api/patients", { name: "Synthetic Bravo", gender: "Male", age: "70", phone: "9000000901", patient_type: "OP", allergiesHistory: "Penicillin" });
  const b = await P.findOne({ name: "Synthetic Bravo" }).lean(); assert.ok(b, JSON.stringify(r0.body).slice(0, 200));
  const r = await S.A.post("/api/ip-admissions", { UMRNo: b.UMRNo, name: "Synthetic Alpha", gender: "Female", age: "25", phone: "9000000902", allergiesHistory: "None", doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a" }, { role: "Doctor" });
  const d = await P.findById(b._id).lean(); assert.equal(d.name, "Synthetic Bravo", `got ${r.status}; allergy now ${d.allergiesHistory}`);
});
test("F2-015 ER edit form payload must keep consultant history", async () => {
  const a = await admit({ consultantHistory: [{ doctorId: "d1" }, { doctorId: "d2" }] });
  await S.A.put(`/api/ip-admissions/${a.id}/era`, { ernote: "x", consultantHistory: [{ doctorId: "d2" }] }, { role: "Doctor" });
  assert.equal((await stay(a.id)).consultantHistory.length, 2);
});

// Run the real lab table builder, cut out of the screen source.
const labTable = (receipts, patient) => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../../hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx"), "utf8");
  const from = src.indexOf("const buildComparativeLabFlowsheetHtml"), to = src.indexOf("// Text reports (radiology + narrative studies)");
  assert.ok(from > 0 && to > from);
  // The low / high check the screen uses, also the real one.
  const lab = fs.readFileSync(path.resolve(__dirname, "../../../hms/src/services/mongoDiagnosticsReceiptsService.js"), "utf8");
  const a = lab.indexOf("const squash ="), b = lab.indexOf("export const getResultLabel"), ages = lab.indexOf("export function parsePatientAgeYears");
  assert.ok(a > 0 && b > a && ages > b);
  const check = new Function((lab.slice(a, b) + lab.slice(ages)).replace(/^export /gm, "") + ";return validateTestResult;")();
  return new Function("validateTestResult", "receiptDateForSummary", "receiptForDischargeSummary", "isRadiologyInvestigation", "escapeHtml", src.slice(from, to) + ";return buildComparativeLabFlowsheetHtml;")(check, (r) => new Date(r.createdAt), () => true, () => false, String)(receipts, patient);
};
const rec = (createdAt, result, range = "3.5-5.1") => ({ patientId: "U1", createdAt, items: [{ name: "Electrolytes", parameters: [{ name: "Potassium", result, normal_range: range }] }] });
test("F2-019 the latest same-day result must be printed", () => {
  // API order is createdAt descending.
  const html = labTable([rec("2026-01-02T12:00:00Z", "6.8"), rec("2026-01-02T04:00:00Z", "4.1")], { UMRNo: "U1" });
  assert.ok(html.includes("6.8"), `printed 4.1 only: ${html.includes("4.1")}`);
});
test("F2-020 a female patient's range must not be the adult male range", () => {
  const html = labTable([rec("2026-01-02T04:00:00Z", "12.5", { adult_male: "13-17", adult_female: "12-15" })], { UMRNo: "U1", gender: "Female" });
  assert.ok(html.includes("12-15") && !html.includes("13-17"));
});
