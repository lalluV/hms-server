// B4: asserts the CORRECT behaviour; a failing test demonstrates the finding named in its title.
const test = require("node:test"); const assert = require("node:assert/strict"); const path = require("path");
const { boot, SRV } = require("./harness");
const srvReq = require("module").createRequire(path.join(SRV, "server.js"));
const M = (p) => p.startsWith("node_modules/") ? srvReq(p.slice(13)) : require(path.join(SRV, p));
const { S3Client } = M("node_modules/@aws-sdk/client-s3"); const s3 = [];
S3Client.prototype.send = async (c) => { s3.push({ op: c.constructor.name, key: c.input.Key }); return {}; };
const axios = M("node_modules/axios"); const wa = []; let waFail = () => false;
axios.post = async (url, payload) => { if (!/graph\.facebook/.test(url)) throw new Error("stub: no network"); wa.push(payload); if (waFail(payload)) throw Object.assign(new Error("timeout of 15000ms exceeded"), { code: "ECONNABORTED" }); return { data: { messages: [{ id: "x" }] } }; };
const ai = []; const realCreate = axios.create.bind(axios);
axios.create = (c) => (String(c?.baseURL).includes("openai") ? { post: async (u, b) => { ai.push(b); return { data: { choices: [{ message: { content: '{"course":"x","reply":"y"}' } }] } }; } } : realCreate(c));
let S, A, B, C, pat, adm, n = 0; const uid = () => `${Date.now()}${++n}`;
const oid = () => new S.mongoose.Types.ObjectId();
async function receipt(H, parameters, extra = {}) { return H.db.model("DiagnosticsReceipt").create({ hospitalId: H.h._id, receiptId: "R" + uid(), patientId: "U1", patientName: "Synthetic", items: [{ name: "Panel", code: "P", deptname: "Biochemistry", parameters, ...extra }] }); }
const pub = (H, r) => fetch(`${S.base}/api/diagnostics-receipts/public/${encodeURIComponent(M("utils/labReportToken").createLabReportToken({ hospitalId: H.id, receiptId: String(r._id) }))}`).then(async (x) => ({ status: x.status, body: await x.json() }));
async function stay(H) { const u = "UMR" + uid(); const P = H.db.model("Patient"), I = H.db.model("IPAdmission"); const t = { _id: oid(), UMRNo: u, name: "Synthetic", phone: "9000000001", hospitalId: H.h._id, createdAt: new Date() }; await P.collection.insertOne(t); const a = { _id: oid(), UMRNo: u, patientId: t._id, ipNumber: "IP" + uid(), patient_status: "Admitted", hospitalId: H.h._id, admissionDate: "2026-12-01", createdAt: new Date() }; await I.collection.insertOne(a); return { u, a: String(a._id) }; }
const pubD = (H, s) => fetch(`${S.base}/api/discharge-draft/public/${encodeURIComponent(M("utils/dischargeSummaryToken").createDischargeSummaryToken({ hospitalId: H.id, umrNo: s.u, admissionId: s.a }))}`).then(async (x) => ({ status: x.status, body: await x.json() }));

test.before(async () => { S = await boot(); ({ A, B, C } = S); });
test.after(() => S.stop());

test("B4-001 public lab report must not carry another hospital's signature or stamp", async () => {
  await B.db.model("Staff").updateOne({ _id: B.staff.Doctor._id }, { signatureUrl: "https://x.test/B-doctor-signature.png" });
  await B.db.model("Stamp").create({ hospitalId: B.h._id, name: "B lab stamp", department: "Laboratory", category: "department", imageUrl: "https://x.test/B-stamp.png" });
  await B.db.model("Stamp").create({ hospitalId: B.h._id, name: "B hospital stamp", department: "All", category: "hospital", imageUrl: "https://x.test/B-hospital.png" });
  await A.db.model("Stamp").create({ hospitalId: A.h._id, name: "A lab stamp", department: "Laboratory", category: "department", imageUrl: "https://x.test/A-stamp.png" });
  const r = await receipt(A, [{ name: "Sodium", result: "140", units: "mEq/L" }]); const p = await pub(A, r);
  S.log("B4-001", JSON.stringify(p.body).slice(0, 900));
  assert.equal(p.status, 200); assert.ok(!/B-doctor|B-stamp|B-hospital|HOSP-B/i.test(JSON.stringify(p.body)));
});
test("B4-001b a report must not be signed by an unrelated doctor of the same hospital", async () => {
  await A.db.model("Staff").updateOne({ _id: A.staff["HR Manager"]._id }, { signatureUrl: "https://x.test/A-hr.png" });
  await B.db.model("Staff").updateOne({ _id: B.staff.Doctor._id }, { $unset: { signatureUrl: 1 } });
  const p = await pub(A, await receipt(A, [{ name: "Sodium", result: "140" }])); S.log("B4-001b", p.body.signerName, p.body.signatureLabel);
  assert.notEqual(p.body.signatureUrl, "https://x.test/A-hr.png");
});
test("B4-002 editing a parameter must not change units/range on an issued report", async () => {
  const p = (await A.post("/api/parameters", { name: "Glucose" + uid(), units: "mmol/L", normal_range: { adult_male: "3.9-5.5", adult_female: "3.9-5.5" } })).body;
  const r = await receipt(A, [{ parameterId: p._id, name: p.name, result: "5.1", units: "mmol/L", normal_range: p.normal_range, isAbnormal: false }]);
  const u = await A.put(`/api/parameters/${p._id}`, { units: "mg/dL", normal_range: { adult_male: "70-100", adult_female: "70-100" } }, { role: "Receptionist" });
  const got = (await pub(A, r)).body.receipt.items[0].parameters[0]; S.log("B4-002", u.status, JSON.stringify(got));
  assert.equal(got.units, "mmol/L"); assert.equal(got.normal_range.adult_male, "3.9-5.5");
});
test("B4-003 a result must keep its own analyte name when its catalogue entry is gone", async () => {
  const mk = async (name, units) => (await A.post("/api/parameters", { name, units, normal_range: { adult_male: "1", adult_female: "1" } })).body;
  const ca125 = await mk("CA 125", "U/mL"); await mk("CA", "mg/dL");
  const r = await receipt(A, [{ parameterId: ca125._id, name: "CA 125", result: "88", units: "U/mL" }]);
  const d = await A.del(`/api/parameters/${ca125._id}`); const got = (await pub(A, r)).body.receipt.items[0].parameters[0];
  S.log("B4-003", d.status, JSON.stringify(got)); assert.equal(got.name, "CA 125"); assert.equal(got.units, "U/mL");
});
test("B4-003b unlinked result must not take the name of the test it belongs to", async () => {
  await A.post("/api/parameters", { name: "Urea", units: "mg/dL", normal_range: { adult_male: "15-40", adult_female: "15-40" } });
  const r = await receipt(A, [{ parameterId: oid(), name: "Creatinine Z", result: "1.1", units: "mg/dL" }], { name: "Urea" });
  const got = (await pub(A, r)).body.receipt.items[0].parameters[0]; S.log("B4-003b", JSON.stringify(got)); assert.equal(got.name, "Creatinine Z");
});
test("B4-004 a receptionist must not be able to sign a discharge summary as a doctor", async () => {
  const s = await stay(A);
  const r = await A.post(`/api/discharge-draft/${s.u}`, { admissionId: s.a, summary: "<p>ok</p>", statusTransition: true, dischargeSummaryStatus: "approved", dischargeSummaryMeta: { approvedBy: { name: "Dr Someone Else", regNo: "TS-1" } } }, { role: "Receptionist" });
  const p = await pubD(A, s); S.log("B4-004", r.status, p.body.summary?.status, p.body.summary?.approvedBy);
  assert.ok(r.status === 403 || p.body.summary?.status !== "approved");
});
test("B4-005 signed summary text must survive a revision", async () => {
  const s = await stay(A); const url = `/api/discharge-draft/${s.u}`; const DS = A.db.model("DischargeSummary");
  await A.post(url, { admissionId: s.a, summary: "<p>SIGNED-TEXT warfarin 2mg " + "a".repeat(900) + " END-OF-SIGNED</p>", statusTransition: true, dischargeSummaryStatus: "approved" }, { role: "Doctor" });
  await A.post(url, { admissionId: s.a, summary: "<p>REPLACED</p>", statusTransition: true, dischargeSummaryStatus: "draft" }, { role: "Nurse" });
  await new Promise((r) => setTimeout(r, 500));
  let found = []; for (const m of Object.values(A.db.models)) { const d = await m.collection.find({}).toArray(); if (JSON.stringify(d).includes("END-OF-SIGNED")) found.push(m.modelName); }
  S.log("B4-005 collections still holding full signed text:", found, await DS.countDocuments({ UMRNo: s.u })); assert.ok(found.length > 0);
});
test("B4-006 an autosave in flight must not undo a signature", async () => {
  const s = await stay(A); const url = `/api/discharge-draft/${s.u}`; const DS = A.db.model("DischargeSummary");
  await A.post(url, { admissionId: s.a, summary: "<p>draft</p>" });
  const orig = DS.findOneAndUpdate; let hold; const gate = new Promise((r) => (hold = r)); let reached; const at = new Promise((r) => (reached = r));
  DS.findOneAndUpdate = function (f, u, o) { if (u.$set?.summary === "<p>stale autosave</p>") { reached(); return gate.then(() => orig.call(DS, f, u, o)); } return orig.call(DS, f, u, o); };
  const auto = A.post(url, { admissionId: s.a, summary: "<p>stale autosave</p>" }); await at;
  const sign = await A.post(url, { admissionId: s.a, summary: "<p>signed</p>", statusTransition: true, dischargeSummaryStatus: "approved" }, { role: "Doctor" });
  hold(); const a = await auto; DS.findOneAndUpdate = orig; const d = await DS.findOne({ UMRNo: s.u }).lean(); S.log("B4-006", sign.status, a.status, d.dischargeSummaryStatus, d.summary);
  assert.equal(d.dischargeSummaryStatus, "approved"); assert.equal(d.summary, "<p>signed</p>");
});
test("B4-007 a stale screen must not silently overwrite a newer summary save", async () => {
  const s = await stay(A); const url = `/api/discharge-draft/${s.u}`;
  await A.post(url, { admissionId: s.a, dischargeMedications: [{ name: "A" }] });
  await A.post(url, { admissionId: s.a, dischargeMedications: [{ name: "A" }, { name: "B" }] }, { role: "Doctor" });
  const r = await A.post(url, { admissionId: s.a, dischargeMedications: [{ name: "A" }], finalDiagnosis: "x" }, { role: "Nurse" });
  const d = await A.db.model("DischargeSummary").findOne({ UMRNo: s.u }).lean(); S.log("B4-007", r.status, JSON.stringify(d.dischargeMedications)); assert.ok(r.status === 409 || d.dischargeMedications.length === 2);
});
test("B4-008 an unsigned draft must not be readable or sendable on a public link", async () => {
  Object.assign(process.env, { WHATSAPP_ACCESS_TOKEN: "audit-x", WHATSAPP_PHONE_NUMBER_ID: "audit-1" });
  const s = await stay(A); await A.post(`/api/discharge-draft/${s.u}`, { admissionId: s.a, summary: "<p>unsigned</p>" });
  const r = await A.post(`/api/discharge-draft/${s.u}/send-whatsapp`, { admissionId: s.a, viewBaseUrl: "https://evil.example" }, { role: "PRO" }); const p = await pubD(A, s);
  S.log("B4-008", r.status, p.status, p.body.summary?.status, wa.at(-1)?.text?.body?.split("\n").at(-1).slice(0, 60)); assert.notEqual(p.status, 200);
});
test("B4-009 public links must expire", async () => {
  const real = Date.now; Date.now = () => real() - 5 * 365 * 864e5; const t = M("utils/labReportToken").createLabReportToken({ hospitalId: A.id, receiptId: String(oid()) }); Date.now = real;
  assert.throws(() => M("utils/labReportToken").verifyLabReportToken(t));
});
test("B4-010 public discharge HTML must not keep event handlers", async () => {
  const s = await stay(A); await A.post(`/api/discharge-draft/${s.u}`, { admissionId: s.a, summary: "<img src=x onerror=alert(1)><scr<script></script>ipt>alert(2)</script><p>ok</p>", statusTransition: true, dischargeSummaryStatus: "approved" }, { role: "Doctor" }); const h = (await pubD(A, s)).body.summary.html; S.log("B4-010", h); assert.ok(!/onerror|<script/i.test(h)); assert.ok(h.includes("<p>ok</p>"));
});
test("B4-011 the second hospital must be able to issue its first certificate", async () => {
  const c = { type: "fitness", title: "Fitness", patientName: "S", UMRNo: "U", doctorName: "D" };
  const a = await A.post("/api/certificates", c), b = await B.post("/api/certificates", c); S.log("B4-011", a.status, b.status, JSON.stringify(b.body).slice(0, 200)); assert.equal(a.status, 201); assert.equal(b.status, 201);
});
test("B4-012 IPD certificate prefill must find the admission", async () => {
  for (const H of [A, C]) { const s = await stay(H); const r = await H.get(`/api/certificates/prefill-ipd/${s.a}`); S.log("B4-012", H.code, r.status, JSON.stringify(r.body).slice(0, 120)); assert.equal(r.status, 200); }
});
test("B4-013 certificate update must not move it to another hospital or revive a cancelled one", async () => {
  const c = (await A.post("/api/certificates", { type: "custom", title: "T", patientName: "S", UMRNo: "U", doctorName: "D" })).body.data;
  await A.del(`/api/certificates/${c._id}`); const r = await A.put(`/api/certificates/${c._id}`, { hospitalId: B.id, status: "issued", doctorName: "Dr Other" }, { role: "PRO" }); const inB = await B.get(`/api/certificates/${c._id}`);
  S.log("B4-013", r.status, inB.status, inB.body.data?.status, inB.body.data?.doctorName); assert.equal(inB.status, 404);
});
test("B4-014 consent template update must not move it to another hospital", async () => {
  const t = (await A.post("/api/consent-templates", { name: "T" })).body; await A.put(`/api/consent-templates/${t._id}`, { hospitalId: B.id, name: "PLANTED" });
  const b = await B.get("/api/consent-templates"); S.log("B4-014", JSON.stringify(b.body).slice(0, 200)); assert.ok(!JSON.stringify(b.body).includes("PLANTED"));
});
test("B4-015 only authorised roles may destroy signed consents and report files", async () => {
  const c = (await A.post("/api/consents", { patientId: "U", consentType: "surgery", fileUrl: `https://f.test/${A.id}/consents/U/x.pdf` })).body;
  const d = await A.del(`/api/consents/${c._id}`, { role: "PRO" }); const f = await A.post("/api/upload/delete-file", { fileUrl: c.fileUrl }, { role: "PRO" });
  const other = await A.post("/api/upload/delete-file", { fileUrl: `https://f.test/${B.id}/x.pdf` }); S.log("B4-015", d.status, f.status, JSON.stringify(s3.at(-1)), "other tenant:", other.status);
  assert.equal(other.status, 403); assert.equal(d.status, 403); assert.equal(f.status, 403);
});
test("B4-016 merging must keep scan resolution and refuse files it cannot merge", async () => {
  const sharp = M("node_modules/sharp"); const FM = M("utils/fileMerger"); const f = new FM();
  const buf = await sharp({ create: { width: 2480, height: 3508, channels: 3, background: "white" } }).jpeg().toBuffer();
  const pdf = Buffer.from(await f.imageToPdfPage(buf)).toString("latin1"); const w = pdf.match(/\/Width (\d+)/)?.[1], h = pdf.match(/\/Height (\d+)/)?.[1];
  const kept = f.validateFiles([{ originalname: "page1.jpg" }, { originalname: "page2.heic" }]).length; S.log("B4-016", w, h, "kept", kept, "of 2"); assert.equal(kept, 2); assert.ok(Number(h) >= 1500);
});
test("B4-016b merged A4 scan stays legible", async () => {
  const sharp = M("node_modules/sharp"); const f = new (M("utils/fileMerger"))(); const buf = await sharp({ create: { width: 2480, height: 3508, channels: 3, background: "white" } }).jpeg().toBuffer();
  const { PDFDocument, PDFName, PDFRawStream } = M("node_modules/pdf-lib"); const d = await PDFDocument.load(await f.imageToPdfPage(buf)); let dim = null;
  for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && String(o.dict.get(PDFName.of("Subtype"))) === "/Image") dim = [String(o.dict.get(PDFName.of("Width"))), String(o.dict.get(PDFName.of("Height")))];
  S.log("B4-016b image px", dim); assert.ok(Number(dim[1]) >= 1500);
});
test("B4-017 AI course prompt must not assert findings that are not in the record", async () => {
  const r = await A.post("/api/discharge-summary/course-chat", { patientData: { name: "S" } }); const t = ai.at(-1)?.messages.at(-1).content || ""; S.log("B4-017", r.status, t.match(/(Admission Vitals|Discharge Vitals|Key Lab).*/g), t.match(/Daily inpatient.*/)?.[0]);
  assert.ok(t); assert.ok(!/uneventful recovery|Afebrile, Stable|Within acceptable limits|oral intake tolerated/.test(t));
});
test("B4-018 a template timeout must not cause a second message", async () => {
  process.env.WHATSAPP_TEMPLATE_DISCHARGE_SUMMARY = "t"; waFail = (p) => p.type === "template"; const before = wa.length;
  await M("utils/whatsappCloud").sendDischargeSummaryWhatsApp({ phone: "9000000001", token: "t", viewUrl: "u" }).catch(() => {}); waFail = () => false; delete process.env.WHATSAPP_TEMPLATE_DISCHARGE_SUMMARY;
  S.log("B4-018", wa.slice(before).map((p) => p.type)); assert.equal(wa.length - before, 1);
});
test("B4-019 an 11-digit mistyped Indian mobile must be rejected", () => { const d = M("utils/whatsappCloud").normalizeDestination("98765432101"); S.log("B4-019", d); assert.equal(d, null); });
test("B4-020 unit inference for hemoglobin, albumin and HbA1c", () => { const { inferIndianUnits: u } = M("services/masterLabCatalogBuilder"); const got = ["Hemoglobin", "Albumin", "Total Protein", "Glycosylated Hemoglobin", "Mean Corpuscular Hemoglobin"].map(u); S.log("B4-020", got); assert.deepEqual(got, ["g/dL", "g/dL", "g/dL", "%", "pg"]); });
test("B4-021 urine creatinine must not inherit serum creatinine identity", () => { const { normalizeParameterRows: f } = M("services/masterLabCatalogBuilder"); const out = f([{ PARAMDESC: "Urine Creatinine", TESTMAINGROUPCD: "BIO" }, { PARAMDESC: "Serum Creatinine", TESTMAINGROUPCD: "BIO" }], [{ name: "Serum Creatinine", aliases: ["Creatinine"], units: "mg/dL", normalRange: { adult_male: "0.7-1.3" } }]); S.log("B4-021", JSON.stringify(out.map((o) => o.record))); assert.equal(out.length, 2); });
test("B4-022 test prices must not be negative", async () => { const r = await A.post("/api/diagnostics", { name: "Neg", price: -500 }, { role: "LabTechnician" }); S.log("B4-022", r.status, r.body.price); assert.equal(r.status, 400); });
test("B4-023 public master search must cap results and survive bad patterns", async () => {
  const MM = S.mongoose.model("MasterMedicine"); await MM.insertMany(Array.from({ length: 300 }, (_, i) => ({ item_code: "X" + i, generic_name: "Drug" + i, description: "Drug" + i })));
  const g = async (q) => { const r = await fetch(S.base + "/api/master-medicines/search/autocomplete?" + q); return [r.status, (await r.json()).results?.length]; };
  const all = await g("q=..&limit=100000"), bad = await g("q=" + encodeURIComponent("((")); S.log("B4-023", all, bad); assert.ok(all[1] <= 50); assert.equal(bad[0], 200);
});
test("B4-024 concurrent result entry on one receipt must keep both results", async () => {
  const R = A.db.model("DiagnosticsReceipt"); const r = await R.create({ hospitalId: A.h._id, receiptId: "R" + uid(), items: [{ name: "T1", parameters: [{ name: "p1" }] }, { name: "T2", parameters: [{ name: "p2" }] }] });
  const i1 = [{ name: "T1", parameters: [{ name: "p1", result: "1" }] }, { name: "T2", parameters: [{ name: "p2" }] }], i2 = [{ name: "T1", parameters: [{ name: "p1" }] }, { name: "T2", parameters: [{ name: "p2", result: "2" }] }];
  const x = await A.put(`/api/diagnostics-receipts/${r._id}`, { items: i1 }, { role: "LabTechnician" }), y = await A.put(`/api/diagnostics-receipts/${r._id}`, { items: i2 }, { role: "LabTechnician" });
  const d = await R.findById(r._id).lean(); S.log("B4-024", x.status, y.status, d.items.map((i) => i.parameters[0].result)); assert.ok(y.status === 409 || d.items[0].parameters[0].result === "1");
});
test("B4-028 a signed summary can be sent using the screen's save-then-send sequence", async () => {
  const s = await stay(A); const url = `/api/discharge-draft/${s.u}`; await A.post(url, { admissionId: s.a, summary: "<p>signed</p>", statusTransition: true, dischargeSummaryStatus: "approved" }, { role: "Doctor" });
  const r = await A.post(url, { admissionId: s.a, summary: "<p>signed</p>", dischargeSummaryStatus: "approved", statusTransition: false }, { role: "Doctor" }); S.log("B4-028 save before send:", r.status, r.body.code); assert.equal(r.status, 200);
});
test("B4-OK tenant checks that should hold", async () => {
  const s = await stay(A); await A.post(`/api/discharge-draft/${s.u}`, { admissionId: s.a, summary: "<p>x</p>" }); assert.equal((await B.get(`/api/discharge-draft/${s.u}?admissionId=${s.a}`)).status, 404);
  const p = (await A.post("/api/parameters", { name: "Iso" + uid(), units: "u" })).body; assert.equal((await B.put(`/api/parameters/${p._id}`, { units: "z" })).status, 404); assert.equal((await B.get(`/api/parameters/${p._id}`)).status, 404);
  const t = M("utils/labReportToken").createLabReportToken({ hospitalId: A.id, receiptId: "x" }); assert.throws(() => M("utils/labReportToken").verifyLabReportToken(t.slice(0, -2) + "zz"));
});
