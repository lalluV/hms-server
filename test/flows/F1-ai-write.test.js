const test = require("node:test"); const assert = require("node:assert/strict"); const path = require("path");
const { SRV, boot } = require("./harness"); const { loadPanel } = require("./F1-bundle");
// Stub the AI provider: every follow-up returns whatever `delta` holds.
let delta = {}; const aiPath = require.resolve(path.join(SRV, "utils/aiCompletionWithFallback"));
require.cache[aiPath] = { id: aiPath, filename: aiPath, loaded: true, exports: { aiCompletionWithFallback: async () => ({ data: { choices: [{ message: { content: JSON.stringify(delta) } }] } }) } };
let S, P; test.before(async () => { P = await loadPanel(); S = await boot(); }); test.after(() => S.stop());
// Same pipeline as applyFollowUpResult -> PrescriptionScreen.processExtractedMedicines.
const toSaved = (m) => P.buildManualMedicineFromAi(P.normalizeReviewMedicine(P.buildManualMedicineFromAi(m, 0, {}), {}), 0, { pharmacyBilled: false, indentSent: false });
const ask = async (instruction, currentChart, d, url = "/api/opd-ai/review-followup", extra = {}) => { delta = d; const r = await S.A.post(url, { instruction, currentChart, ...extra }, { role: "Doctor" }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
let n = 0; const visit = async (extra = {}) => { const p = await S.A.db.model("Patient").create({ hospitalId: S.A.h._id, name: "Syn", UMRNo: "UF1" + ++n, phone: "90000000" + (10 + n), gender: "Male", age: "40" }); return S.A.db.model("Prescription").create({ hospitalId: S.A.h._id, patientId: p._id, UMRNo: p.UMRNo, prescriptionId: "RX-F1-" + n, doctorId: "hosp-a-Doctor", date: "2026-12-16", ...extra }); };

test("F1-001 nurse leaving the visit screen must not erase what the doctor saved meanwhile", async () => {
  const v = await visit(); // nurse opens it now: empty medicineData/doctorNotes in her copy
  await S.A.put(`/api/prescriptions/${v.prescriptionId}`, { medicineData: [{ name: "Ceftriaxone 1g" }], diagnosticData: [{ name: "CBC" }], doctorNotes: [{ id: "hosp-a-Doctor", content: "Diagnosis: Sepsis" }] }, { role: "Doctor" });
  // Exact patch savePrescriptionAll builds for the unmount/back flush of the nurse's stale copy.
  const r = await S.A.put(`/api/prescriptions/${v.prescriptionId}`, { symptoms: "", pastMedicalHistory: "", provisionalDiagnosis: "", medicineData: [], diagnosticData: [], doctorNotes: [] }, { role: "Nurse" });
  const after = await S.A.db.model("Prescription").findById(v._id).lean();
  assert.deepEqual([after.medicineData.length, after.diagnosticData.length, after.doctorNotes.length], [1, 1, 1], `PUT ${r.status}; doctor's medicines, labs and note are gone`);
});
test("F1-002 a once-weekly medicine keeps a weekly quantity", () => {
  const s = toSaved({ name: "Methotrexate 7.5mg", type: "Tablet", duration: "8 weeks", directions: "Once weekly", quantity: 8, dosages: [{ time: "Morning", amount: 1 }] });
  assert.deepEqual([s.quantity, s.frequency.unit], ["8", "/Week"]);
});
test("F1-002 insulin pen quantity is not units x days", () => { assert.equal(toSaved({ name: "Lantus", type: "Injection", duration: "30 days", quantity: 1, dosages: [{ time: "Night", amount: 15, unit: "IU" }] }).quantity, "1"); });
test("F1-002 stat dose is not turned into a 5 day course", () => { const s = toSaved({ name: "Aspirin 325", type: "Tablet", directions: "stat", quantity: 1, dosages: [{ time: "Morning", amount: 1 }] }); assert.equal(s.quantity, "1", JSON.stringify(s.duration)); });
test("F1-003 an AI edit that changes only duration keeps the dose schedule", async () => {
  const chart = { medicines: [{ name: "Amlodipine 5", type: "Tablet", duration: "15 days", directions: "1 tablet at night", quantity: 15, dosages: [{ time: "Night", amount: 1 }] }], labTests: [], doctorNotes: "" };
  const b = await ask("amlodipine for 30 days", chart, { medicineOps: [{ op: "edit", match: "Amlodipine 5", medicine: { name: "Amlodipine 5", duration: "30 days" } }] });
  const s = toSaved(b.medicines[0]); assert.deepEqual(s.dosages.map((d) => d.time), ["Night"], `saved directions: "${s.patientDirections}"`);
});
test("F1-004 a partial AI note must not delete other sections", async () => {
  const b = await ask("add advice plenty of fluids", { medicines: [], labTests: [], doctorNotes: "Complaints:\n• Fever 3 days\n\nHistory:\n• Penicillin anaphylaxis 2019\n\nDiagnosis:\n• Dengue" }, { doctorNotes: "Diagnosis:\n• Dengue\n\nAdvice:\n• Plenty of fluids" });
  assert.match(b.doctorNotes, /Penicillin anaphylaxis/, b.doctorNotes);
});
test("F1-005 AI must not report a medicine stopped when it is still on the chart", async () => {
  const b = await ask("stop dolo", { medicines: [{ name: "Dolo 650", dosages: [] }], labTests: [], doctorNotes: "" }, { assistantReply: "Dolo stopped.", medicineOps: [{ op: "stop", match: "Dolo" }] });
  assert.ok(!(b.medicines.length === 1 && /stopped/i.test(b.assistantReply)), `reply "${b.assistantReply}" but chart still has ${b.medicines.map((m) => m.name)}`);
});
test("F1-006 allergy check flags same-class and same-molecule medicines", () => {
  const hit = (a, m) => Boolean(P.medicineHasAllergyConflict({ name: m }, P.parseAllergyList(a)));
  const missed = [["Penicillin", "Augmentin 625"], ["Penicillin", "Amoxicillin 500"], ["Penicillin - rash", "Penicillin V"], ["Sulfa", "Septran DS"], ["NSAIDs", "Brufen 400"], ["Aspirin", "Ecosprin 75"]].filter(([a, m]) => !hit(a, m));
  assert.deepEqual(missed, []);
});
test("F1-006 'NKDA (No Known Allergies)' is not listed as an allergy", () => { assert.deepEqual(P.parseAllergyList("NKDA (No Known Allergies)"), []); });
test("F1-010 a ward lab the doctor stops is not handed back as a lab to order", async () => {
  const b = await ask("stop CBC", { medicines: [], labTests: [{ name: "CBC", action: "on_visit", origin: "visit" }], doctorNotes: "" }, { labOps: [{ op: "stop", match: "CBC" }] }, "/api/ipd-ai/review-followup", { clinicalSetting: "ipd" });
  assert.deepEqual(b.labTestsToApply, [], `stop list: ${JSON.stringify(b.labTestsToStop)}`);
});
test("F1-011 'stop pan' on the ward does not remove a different drug", async () => {
  const b = await ask("remove pan", { medicines: [{ name: "Pantop 40", action: "add", origin: "review" }, { name: "Spandex Forte", action: "add", origin: "review" }], labTests: [], doctorNotes: "" }, { medicineOps: [{ op: "remove", match: "Pan" }] }, "/api/ipd-ai/review-followup", { clinicalSetting: "ipd" });
  assert.ok(b.medicines.length >= 1, "both medicines removed");
});
test("F1-012 a doctor who does not own the visit, or a receptionist, cannot rewrite its medicines", async () => {
  const v = await visit({ doctorId: "someone-else", medicineData: [{ name: "X" }] }); const out = {};
  for (const role of ["Doctor", "Receptionist", "Accountant"]) out[role] = (await S.A.put(`/api/prescriptions/${v.prescriptionId}`, { medicineData: [{ name: "Changed by " + role }] }, { role })).status;
  assert.deepEqual(out, { Doctor: 403, Receptionist: 403, Accountant: 403 });
});
test("F1 control: prescriptions of another tenant cannot be read or changed", async () => {
  const v = await visit({ medicineData: [{ name: "X" }] });
  assert.equal((await S.B.get(`/api/prescriptions/${v.prescriptionId}`)).status, 404);
  assert.equal((await S.B.put(`/api/prescriptions/${v.prescriptionId}`, { medicineData: [] })).status, 404);
  assert.equal((await S.A.db.model("Prescription").findById(v._id).lean()).medicineData.length, 1);
});
test("F1 control: half tablet and BD for 5 days compute correctly", () => {
  assert.equal(toSaved({ name: "A", type: "Tablet", duration: "30 days", dosages: [{ time: "Morning", amount: 0.5 }] }).quantity, "15");
  assert.equal(toSaved({ name: "A", type: "Tablet", duration: "5 days", dosages: [{ time: "Morning", amount: 1 }, { time: "Evening", amount: 1 }] }).quantity, "10");
});
test("F1-013 a ward dose change made in AI Write replaces the running order", () => {
  const ward = [{ name: "Pantop 40", type: "Tablet", isActive: true, dosages: [{ time: "Morning" }], patientDirections: "Once daily" }];
  const after = P.appendIpdTreatment(ward, [{ name: "Pantop 40", type: "Tablet", dosages: [{ time: "Morning" }, { time: "Evening" }], patientDirections: "Twice daily" }]);
  const active = after.filter((m) => m.isActive !== false); assert.deepEqual(active.map((m) => m.patientDirections), ["Twice daily"]);
});
test("F1-013 a ward strength change does not leave both strengths running", () => {
  const ward = [{ name: "Telma 40", type: "Tablet", isActive: true, dosages: [{ time: "Morning" }] }];
  const after = P.appendIpdTreatment(ward, [{ name: "Telma 80", type: "Tablet", dosages: [{ time: "Morning" }] }]);
  assert.deepEqual(after.filter((m) => m.isActive !== false).map((m) => m.name), ["Telma 80"]);
});
test("F1-013 stopping one strength and starting another leaves the new one running", () => {
  const ward = [{ name: "Telma 40", type: "Tablet", isActive: true, dosages: [{ time: "Morning" }] }];
  const stopped = P.applyStopMedicinesForIpd(ward, [{ name: "Telma 40" }], { name: "Dr" });
  const after = P.appendIpdTreatment(stopped, [{ name: "Telma 80", type: "Tablet", dosages: [{ time: "Morning" }] }]);
  assert.deepEqual(after.filter((m) => m.isActive !== false).map((m) => m.name), ["Telma 80"]);
});
