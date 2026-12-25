// Who signs what: ERA forms, discharge summaries, lab, X-ray and heart reports, and the message to the doctor.
const test = require("node:test"); const assert = require("node:assert/strict"); const path = require("path");
const { boot, SRV } = require("./harness");
const axios = require("module").createRequire(path.join(SRV, "server.js"))("axios");
const sent = []; axios.post = async (url, payload) => { if (!/graph\.facebook/.test(url)) throw new Error("stub: no network"); sent.push(payload); return { data: { messages: [{ id: "x" }] } }; };
let S, A, rao, n = 0;
test.before(async () => {
  S = await boot(); ({ A } = S);
  rao = await A.db.model("Staff").create({ id: "DR-RAO", userId: "rao", password: "x", name: "Dr Rao", type: "Doctor", hospitalId: A.h._id, active: true, phone: "9111111111", signatureUrl: "https://files.example.test/rao.png" });
  const { signToken } = require(path.join(SRV, "utils/jwt"));
  as.Rao = { token: signToken({ user: { id: rao._id, userId: "rao", type: "Doctor", hospitalId: A.id } }) };
});
test.after(() => S.stop());
const as = { MO: { role: "MO" }, Nurse: { role: "Nurse" }, Doctor: { role: "Doctor" }, Admin: { role: "Admin" }, Lab: { role: "LabTechnician" }, Xray: { role: "RadiologyTechnician" } };
const box = async (who) => (await A.get("/api/approvals", as[who])).body;
const act = (kind, id, what, who, body = {}) => A.post(`/api/approvals/${kind}/${id}/${what}`, body, as[who]);
const open = async (kind, id, who, r = "") => (await A.get(`/api/approvals/${kind}/${id}${r ? `?r=${r}` : ""}`, as[who])).body;
const admit = async (who, extra = {}) => {
  n += 1;
  const r = await A.post("/api/ip-admissions", { name: `Synthetic Sign ${n}`, gender: "Male", age: "50", phone: `90000003${String(n).padStart(2, "0")}`, doctorId: "DR-RAO", consultantDoctor: "Dr Rao", medicalOfficerId: "hosp-a-MO", medicalOfficerName: "MO hosp-a", ernote: "Chest pain", ...extra }, as[who]);
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300)); return r.body.admission;
};
const era = async (id, who, body) => { const r = await A.put(`/api/ip-admissions/${id}/era`, body, as[who]); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200)); return r.body.admission.eraSign; };
const inBox = async (who, id, kind) => (await box(who)).waiting.some((w) => w.id === String(id) && (!kind || w.kind === kind));

test("ERA: the medical officer signs by saving, the consultant later, and a change removes that signature", async () => {
  const a = await admit("MO");
  assert.equal(a.eraSign.officer.name, "MO hosp-a"); assert.ok(!a.eraSign.consultant);
  assert.ok(await inBox("Rao", a._id)); assert.ok(!(await inBox("Doctor", a._id))); assert.ok(!(await inBox("MO", a._id)));
  assert.equal((await act("era", a._id, "approve", "Nurse")).status, 403);
  assert.equal((await act("era", a._id, "approve", "Admin")).status, 403);
  const seen = (await open("era", a._id, "Rao")).seen;
  await era(a._id, "MO", { ernote: "Chest pain, sweating" });
  assert.equal((await act("era", a._id, "approve", "Rao", { seen })).status, 409, "not the version Dr Rao looked at");
  const ok = await act("era", a._id, "approve", "Rao"); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.eraSign.consultant.name, "Dr Rao"); assert.equal(ok.body.eraSign.officer.name, "MO hosp-a");
  assert.ok(!(await inBox("Rao", a._id)));
  const same = await era(a._id, "Nurse", { ernote: "Chest pain, sweating ", gcs: "" }); assert.ok(same.consultant, "saving without a change keeps it");
  const again = await era(a._id, "MO", { ernote: "Chest pain since morning" });
  assert.equal(again.consultant, null); assert.equal(again.updatedBy.name, "MO hosp-a"); assert.ok(await inBox("Rao", a._id));
  const his = await era(a._id, "Rao", { ernote: "Chest pain since morning, ECG done" });
  assert.equal(his.consultant.name, "Dr Rao"); assert.equal(his.updatedBy.name, "Dr Rao"); assert.equal(his.officer.name, "MO hosp-a");
  await new Promise((r) => setTimeout(r, 200));
  const log = await A.db.model("ActivityLog").find({ area: "ERA form", recordId: String(a._id) }).lean();
  assert.ok(log.flatMap((l) => l.changes || []).some((c) => /Chest pain/.test(JSON.stringify(c.from ?? c.before ?? c))), "the old words stay in History");
});
test("ERA: a nurse only enters, the consultant alone signs their own, and a refusal needs one signature", async () => {
  const a = await admit("Nurse");
  assert.equal(a.eraSign.enteredBy.name, "Nurse hosp-a"); assert.ok(!a.eraSign.officer);
  assert.ok(await inBox("MO", a._id)); assert.equal((await act("era", a._id, "approve", "MO")).status, 200);
  const nurse = await era(a._id, "Nurse", { ernote: "Changed by the nurse" }); assert.equal(nurse.officer, null);
  const own = await admit("Rao"); assert.equal(own.eraSign.consultant.name, "Dr Rao"); assert.ok(!own.eraSign.officer); assert.ok(!own.eraWaiting);
  const refused = await admit("MO", { patient_status: "Refused Admission" }); assert.ok(!refused.eraWaiting); assert.ok(!(await inBox("Rao", refused._id)));
  const plain = await admit("Nurse", { ernote: "" }); assert.ok(!plain.eraSign, "an admission without an ERA form waits for nobody");
  const ward = await admit("MO"); await A.put(`/api/ip-admissions/${ward._id}`, { eraSign: { consultant: { name: "Invented" } }, gcs: "9" }, as.Nurse);
  const stay = await A.db.model("IPAdmission").findById(ward._id).lean(); assert.equal(stay.eraSign.officer, null); assert.ok(!stay.eraSign.consultant);
});

const summary = async (a, who, body) => A.post(`/api/discharge-draft/${a.UMRNo}`, { admissionId: a._id, summary: "<p>Course</p>", finalDiagnosis: "Angina", ...body }, as[who]);
const send = (a, who, signer) => summary(a, who, { statusTransition: true, dischargeSummaryStatus: "pending_approval", signer });
test("discharge: sent, taken back, sent to another doctor, sent back, signed and revised", async () => {
  process.env.WHATSAPP_TEMPLATE_APPROVAL = "approval_request"; Object.assign(process.env, { WHATSAPP_ACCESS_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: "1" });
  const a = await admit("MO"); const id = a._id;
  const first = await send(a, "MO"); assert.equal(first.status, 200, JSON.stringify(first.body)); assert.equal(first.body.told, true);
  const meta = first.body.draft.dischargeSummaryMeta; assert.equal(meta.assignedTo.name, "Dr Rao"); assert.equal(meta.preparedBy.name, "MO hosp-a");
  const message = sent.at(-1); assert.equal(message.to, "919111111111"); assert.equal(message.template.name, "approval_request");
  assert.deepEqual(message.template.components[0].parameters.map((p) => p.text), ["Dr Rao", a.patientName, a.ipNumber, A.h.name], "whose paper it is");
  assert.ok(!/Angina/.test(JSON.stringify(message)), "never the illness");
  assert.equal(message.template.components[1].parameters[0].text, `hosp-a~discharge~${id}~${meta.requestId}`);
  assert.ok(await inBox("Rao", id, "discharge")); assert.equal((await open("discharge", id, "Rao", meta.requestId)).canApprove, true);

  assert.equal((await summary(a, "MO", { finalDiagnosis: "Changed" })).status, 409, "locked while it waits");
  assert.equal((await act("discharge", id, "take-back", "Nurse")).status, 403);
  assert.equal((await act("discharge", id, "take-back", "MO")).status, 200);
  assert.ok(!(await inBox("Rao", id, "discharge"))); assert.equal((await open("discharge", id, "Rao", meta.requestId)).state, "taken_back");

  await send(a, "MO"); const doctorId = String(A.staff.Doctor._id);
  assert.equal((await act("discharge", id, "send-to", "MO", { doctorId })).body.code, "REASON_NEEDED");
  const moved = await act("discharge", id, "send-to", "MO", { doctorId, reason: "Dr Rao on leave" }); assert.equal(moved.status, 200);
  assert.ok(await inBox("Doctor", id, "discharge")); assert.ok(!(await inBox("Rao", id, "discharge")));
  assert.equal((await act("discharge", id, "approve", "Admin")).status, 403); assert.equal((await act("discharge", id, "approve", "MO")).status, 403);
  assert.equal((await act("discharge", id, "send-back", "Doctor", {})).status, 400);
  assert.equal((await act("discharge", id, "send-back", "Doctor", { note: "Add diet advice" })).status, 200);
  assert.equal((await box("MO")).returned.find((r) => r.id === id)?.note, "Add diet advice");

  await send(a, "MO", { doctorId, reason: "Dr Rao on leave" });
  const signed = await act("discharge", id, "approve", "Doctor"); assert.equal(signed.status, 200, JSON.stringify(signed.body));
  assert.equal(signed.body.meta.approvedBy.name, "Doctor hosp-a"); assert.equal(signed.body.meta.approvedBy.forDoctor, "Dr Rao"); assert.equal(signed.body.meta.preparedBy.name, "MO hosp-a");
  assert.equal((await open("discharge", id, "Rao")).state, "signed"); assert.equal((await act("discharge", id, "take-back", "MO")).status, 409);
  const revise = await summary(a, "MO", { statusTransition: true, dischargeSummaryStatus: "draft" }); assert.equal(revise.status, 200);
  assert.equal(revise.body.draft.dischargeSummaryMeta.approvedBy, null, "a revised summary has no signature");
  delete process.env.WHATSAPP_TEMPLATE_APPROVAL; const before = sent.length; await send(a, "MO"); assert.equal(sent.length, before, "nothing is sent until the template is set up");
});
test("discharge: admins, nurses and medical officers cannot sign; the public link shows the signature and stamp", async () => {
  const a = await admit("MO"); const sign = (who) => summary(a, who, { statusTransition: true, dischargeSummaryStatus: "approved", dischargeSummaryMeta: { approvedBy: { name: "Dr Invented", forDoctor: "X" } } });
  for (const who of ["Admin", "Nurse", "MO"]) assert.equal((await sign(who)).status, 403, who);
  await A.db.model("Stamp").create({ hospitalId: A.h._id, name: "Seal", department: "All", category: "hospital", imageUrl: "https://files.example.test/seal.png", isActive: true });
  const ok = await sign("Rao"); assert.equal(ok.status, 200); assert.equal(ok.body.draft.dischargeSummaryMeta.approvedBy.name, "Dr Rao");
  const token = require(path.join(SRV, "utils/dischargeSummaryToken")).createDischargeSummaryToken({ hospitalId: A.id, umrNo: a.UMRNo, admissionId: a._id });
  const page = await (await fetch(`${S.base}/api/discharge-draft/public/${encodeURIComponent(token)}`)).json();
  assert.equal(page.summary.signatureUrl, "https://files.example.test/rao.png"); assert.equal(page.hospitalStamp.imageUrl, "https://files.example.test/seal.png"); assert.equal(page.summary.forDoctor, "");
});

test("reports: each section has its own switch and doctor, and one never holds back the other", async () => {
  const set = (settings) => A.put("/api/auth/hospital-profile", { settings });
  assert.equal((await set({ reportApprovers: { lab: "nonsense" } })).status, 400);
  assert.equal((await set({ radiologyApproval: true, reportApprovers: { radiology: String(rao._id) } })).status, 200);
  const Bill = A.db.model("DiagnosticsReceipt");
  const make = () => Bill.create({ hospitalId: A.h._id, type: "lab-sale", receiptId: `S-${++n}`, patientId: "U1", patientName: "Synthetic", patientPhone: "9000000001", items: [
    { name: "Sugar", code: "SG", deptname: "Biochemistry", parameters: [{ name: "Sugar", result: "" }] }, { name: "Chest X-ray", code: "CX", deptname: "Radiology", parameters: [] }] });
  const fill = async (bill, who, code, more = {}) => {
    const items = (await A.get(`/api/diagnostics-receipts/${bill._id}`)).body.items.map((i) => i.code !== code ? i : code === "SG" ? { ...i, parameters: [{ name: "Sugar", result: "90" }] } : { ...i, textReport: more.text || "Clear", resultStatus: "completed" });
    const r = await A.put(`/api/diagnostics-receipts/${bill._id}`, { items, correctionReason: "Recheck" }, as[who]); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200)); return r.body;
  };
  const bill = await make(); await fill(bill, "Lab", "SG"); const done = await fill(bill, "Xray", "CX");
  assert.equal(done.approvals.lab.needed, false); assert.equal(done.approvals.radiology.doctor.name, "Dr Rao"); assert.equal(done.approvalWaiting, true);
  const token = require(path.join(SRV, "utils/labReportToken")).createLabReportToken({ hospitalId: A.id, receiptId: String(bill._id) });
  const page = async () => (await fetch(`${S.base}/api/diagnostics-receipts/public/${token}`)).json();
  let p = await page(); assert.equal(p.receipt.items.length, 1); assert.equal(p.receipt.radiologyReports.length, 0, "the unapproved X-ray is not shown"); assert.equal(p.signerName, "LabTechnician hosp-a");
  const wa = (scope) => A.post(`/api/diagnostics-receipts/${bill._id}/send-whatsapp`, { viewBaseUrl: "http://localhost", scope }, as.Lab);
  assert.equal((await wa("radiology")).status, 409); assert.equal((await wa()).status, 200, "the blood report does not wait for the X-ray");
  assert.ok(await inBox("Rao", bill._id)); assert.equal((await act("radiology", bill._id, "approve", "Doctor")).status, 403);
  assert.equal((await act("radiology", bill._id, "send-back", "Rao", { note: "Wrong side" })).status, 200); assert.ok(!(await inBox("Rao", bill._id)));
  assert.equal((await act("radiology", bill._id, "send-to", "Xray", { doctorId: String(A.staff.Doctor._id) })).status, 200); assert.ok(await inBox("Doctor", bill._id));
  const shown = await open("radiology", bill._id, "Doctor"); assert.equal(shown.canApprove, true); assert.equal(shown.paper.receipt.totalAmount, undefined);
  assert.equal((await act("radiology", bill._id, "approve", "Doctor", { seen: shown.seen })).status, 200);
  assert.equal((await wa("radiology")).status, 200); p = await page(); assert.equal(p.receipt.radiologyReports.length, 1);
  assert.deepEqual(p.signers.map((s) => `${s.label}: ${s.name}`).slice(1), ["Approved by: Doctor hosp-a"], "one signature for each person, none for a missing section");
  const changed = await fill(bill, "Xray", "CX", { text: "Clear lungs" }); assert.ok(!changed.approvals.radiology.at, "a changed report needs approval again");
  const own = await make(); const his = await fill(own, "Rao", "CX"); assert.equal(his.approvals.radiology.by.name, "Dr Rao", "a doctor's own report is signed by saving it"); assert.ok(!his.approvalWaiting);
  await set({ radiologyApproval: false }); const off = await make(); const free = await fill(off, "Xray", "CX"); assert.equal(free.approvals.radiology.needed, false); assert.ok(!free.approvalWaiting);
});
test("the box is empty for others, and an unknown paper is refused", async () => {
  assert.deepEqual(await box("Lab"), { waiting: [], returned: [] });
  assert.equal((await A.get("/api/approvals", { role: "Pharmacist" })).status, 403);
  assert.equal((await A.get("/api/approvals/constructor/x", as.Doctor)).status, 404);
  assert.equal((await A.get(`/api/approvals/discharge/${"a".repeat(24)}`, as.Lab)).status, 403);
});
