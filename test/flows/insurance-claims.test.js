// Insurance: tariffs, interim bill, claims, settlement and report. Each test states the correct behaviour.
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
const { localYmd } = require("../../utils/localDate");
const { processingDays, insurerShare, claimState } = require("../../services/insuranceClaims");
let S, A, own, company;
const today = localYmd();
const ago = (n) => localYmd(new Date(Date.now() - n * 86_400_000));
const M = (name) => A.db.model(name);
const wipe = () => Promise.all(["Consultation", "Action", "DiagnosticsReceipt", "PharmacyReceipt", "AdvanceReceipt", "IPAdmission", "Prescription", "InsuranceClaim", "InsuranceCompany", "InsuranceTariff", "InsuranceExclusion", "InsuranceSettings", "Patient"].map((m) => M(m).deleteMany({})));
const DOCS = ["Insurance Card", "Policy Document", "ID Proof"];
const cover = () => ({ paymentMethod: "Insurance", insurance_providerId: String(company._id), insurance_provider: company.name, policy_number: "POL-1" });
const lab = (o) => ({ ...own, receiptId: `D-${Math.random()}`, patientId: "U1", patientName: "Asha", type: "lab-sale", items: [{ name: "CBC", price: 1000 }], totalAmount: 1000, paymentStatus: "Pending Insurance Payment", paymentType: "Insurance", ...o });
async function patient(umr = "U1") { return M("Patient").create({ ...own, UMRNo: umr, name: "Asha", age: 40, gender: "Female", phone: "9000000001" }); }
async function stay(o = {}) {
  const p = (await M("Patient").findOne({ UMRNo: "U1" })) || (await patient());
  return M("IPAdmission").create({ ...own, patientId: p._id, UMRNo: "U1", patientName: "Asha", ipNumber: `IP-${Math.random()}`, admissionDate: ago(4), patient_status: "Admitted", transfers: [{ wardName: "General", price: 1000, transferDate: ago(4) }], ...cover(), ...o });
}
const step = (id, action, body = {}, o) => A.post(`/api/insurance-cases/IP/${id}/claim`, { action, ...body }, o);
const interim = async (id, q = "") => { const r = await A.get(`/api/patients/U1/interim-bill?admissionId=${id}${q}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

test.before(async () => { S = await boot(); A = S.A; own = { hospitalId: A.h._id }; });
test.after(() => S.stop());
test.beforeEach(async () => { await wipe(); company = (await A.post("/api/insurance-companies", { name: "Star Health", processingTime: "7-10 days" })).body; });

test("companies: no blanks, no doubles, and none deleted while in use", async () => {
  assert.equal((await A.post("/api/insurance-companies", { name: "  " })).status, 400);
  assert.equal((await A.post("/api/insurance-companies", { name: "star health" })).status, 409);
  const tariff = (await A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 80 })).body;
  assert.equal(tariff.companyName, "Star Health");
  const other = S.B.h._id;
  const r = await A.put(`/api/insurance-companies/${company._id}`, { name: "Star Health & Allied", hospitalId: other });
  assert.equal(String(r.body.hospitalId), A.id, "a company cannot be moved to another hospital");
  assert.equal((await M("InsuranceTariff").findOne().lean()).companyName, "Star Health & Allied");
  await A.del(`/api/insurance-tariffs/${tariff._id}`);
  await stay();
  assert.equal((await A.del(`/api/insurance-companies/${company._id}`)).status, 409, "a patient is insured with it");
});

test("tariffs, exclusions and settings refuse impossible values", async () => {
  const t = (o) => A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 80, ...o });
  assert.equal((await t({ companyId: "" })).status, 400);
  assert.equal((await t({ coveragePercentage: 120 })).status, 400);
  assert.equal((await t({ validityFrom: today, validityTo: ago(1) })).status, 400);
  assert.equal((await t({ serviceCoveragePercentage: 30, serviceCoverageLimit: 500 })).body.serviceCoveragePercentage, 30, "the rate for services is kept");
  const e = (o) => A.post("/api/insurance-exclusions", { companyId: company._id, excludedService: "Pharmacy", ...o });
  assert.equal((await e({ excludedService: "" })).status, 400);
  assert.equal((await e({ companyId: "nope" })).status, 400);
  assert.equal((await e()).status, 201, "a condition is optional");
  assert.equal((await A.put("/api/insurance-settings", { defaultCoveragePercentage: 130 })).status, 400);
  assert.deepEqual((await A.put("/api/insurance-settings", { requiredDocuments: ["ID", " id ", ""], optionalDocuments: ["ID", "Scan"] })).body.requiredDocuments, ["ID"]);
  for (const role of ["Doctor", "Receptionist"]) assert.equal((await A.put("/api/insurance-settings", {}, { role })).status, 403);
});

test("the room limit is per day, and an excluded service is not covered", async () => {
  await A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 100, wardCoverageLimit: 600 });
  await A.post("/api/insurance-exclusions", { companyId: company._id, excludedService: "Investigation" });
  const s = await stay();
  await M("DiagnosticsReceipt").create(lab({ admissionId: String(s._id), visitType: "IP" }));
  const b = await interim(s._id);
  assert.equal(b.totalBill, 5 * 1000 + 1000);
  assert.equal(b.insuranceCoverage, 5 * 600);
  assert.equal(b.insurerShare, 3000); assert.equal(b.patientPayable, 3000);
  assert.deepEqual(b.coverageBreakdown[0].dailyBreakdown.map((d) => d.day), [1, 2, 3, 4, 5]);
  assert.equal(b.patient.patient_type, "IP");
});

test("without a tariff the default cover is shared over the lines and takes the co-pay", async () => {
  const s = await stay({ coPayPercentage: 10 });
  await A.put("/api/insurance-settings", { defaultCoveragePercentage: 50, defaultCoverageLimit: 2000 });
  const b = await interim(s._id);
  assert.equal(b.insuranceCoverage, 2000); assert.equal(b.coPayAmount, 200); assert.equal(b.insurerShare, 1800);
  assert.equal(b.coverageBreakdown.reduce((t, l) => t + l.coverage, 0), 2000);
});

test("cover of a past stay does not change when the tariff ends later", async () => {
  await A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 80, validityFrom: ago(30), validityTo: ago(2) });
  const s = await stay({ patient_status: "Discharged", dischargeDate: ago(2), admissionDate: ago(4) });
  assert.equal((await interim(s._id)).insuranceCoverage, 2400);
});

test("a visit's bill is not mixed with an open stay, and another person's visit is refused", async () => {
  await stay();
  const p = await M("Patient").findOne({ UMRNo: "U1" });
  await M("Prescription").create({ ...own, patientId: p._id, UMRNo: "U1", doctorId: "d1", prescriptionId: "RX1", date: today, ...cover() });
  const other = await patient("U2");
  await M("Prescription").create({ ...own, patientId: other._id, UMRNo: "U2", doctorId: "d1", prescriptionId: "RX2", date: today, ...cover() });
  const r = await A.get("/api/patients/U1/interim-bill?prescriptionId=RX1");
  assert.equal(r.body.patient.patient_type, "OP"); assert.equal(r.body.totalBill, 0); assert.equal(r.body.patient.admissionDate, "");
  assert.equal((await A.get("/api/patients/U1/interim-bill?prescriptionId=RX2")).status, 404);
});

test("a claim from approval to settlement, the same in Insurance and Accounts", async () => {
  await A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 100 });
  const s = await stay(), id = String(s._id);
  const list = async (q = "") => (await A.get(`/api/insurance-cases?${q}`)).body;
  assert.deepEqual([(await list()).cases[0].status, (await list()).cases[0].next], ["not_started", "Ask for approval"]);

  assert.equal((await step(id, "request", {})).status, 400, "an amount is needed");
  const first = await step(id, "request", { amount: 5000 });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.match(first.body.claim.claimNo, /^CLM-\d{4}-00001$/);
  assert.equal((await step(id, "query", {})).status, 400);
  assert.equal((await step(id, "query", { note: "Send the scan" })).body.next, "Answer the insurer's question");
  assert.equal((await step(id, "answer", { note: "Sent" })).body.status, "requested");
  assert.equal((await step(id, "approve", { amount: 3000, reference: "AL-77" })).body.claim.approvalNo, "AL-77");

  const b = await interim(id);
  assert.equal(b.totalBill, 5000); assert.equal(b.insurerShare, 3000, "not more than approved"); assert.equal(b.patientPayable, 2000);
  assert.equal(b.claim.approvalNo, "AL-77");
  assert.equal((await step(id, "submit")).status, 409, "there is no final bill yet");

  await A.post(`/api/ip-admissions/${id}/discharge`, { dischargeDate: today, insurance: 3000 });
  await A.post("/api/advance-receipts", { receiptId: "F1", receiptType: "Final Bill", patientId: "U1", patientName: "Asha", admissionId: id, visitType: "IP", totalBill: 5000, insurance: 3000, advanceAmount: 2000, paymentMethod: "cash", paymentStatus: "Paid" });
  assert.equal((await interim(id)).insurerShare, 3000);
  const missing = await step(id, "submit");
  assert.equal(missing.status, 409); assert.match(missing.body.message, /ID Proof/);
  for (const name of DOCS) assert.equal((await A.put(`/api/insurance-cases/IP/${id}/documents`, { name, received: true })).status, 200);
  assert.equal((await A.put(`/api/insurance-cases/IP/${id}/documents`, { name: "Junk", received: true })).status, 400);
  assert.equal((await step(id, "submit", { date: ago(-1) })).status, 400);
  const sent = await step(id, "submit", { reference: "PORTAL-9" });
  assert.equal(sent.body.status, "submitted"); assert.equal(sent.body.claim.submittedAmount, 3000);
  assert.equal(sent.body.expectedOn, localYmd(new Date(Date.now() + 10 * 86_400_000)));

  const [due] = (await A.get("/api/accounts/dues")).body.rows;
  assert.deepEqual([due.group, due.due], ["insurance", 3000]);
  await A.post("/api/accounts/payments", { source: "insurance", id: due.id, amount: 2000, method: "bank_transfer", reference: "UTR1" });
  assert.equal((await list()).cases[0].status, "part_paid");
  assert.equal((await step(id, "cancel", { note: "x" })).status, 409, "money already came");
  await A.post("/api/accounts/payments", { source: "insurance", id: due.id, amount: 700, disallowed: 300, method: "bank_transfer" });
  const done = await list();
  assert.equal(done.cases[0].status, "settled"); assert.equal(done.cases[0].next, "");
  assert.deepEqual([done.totals.billed, done.totals.received, done.totals.refused, done.totals.due], [3000, 2700, 300, 0]);
  assert.equal((await list("show=settled")).cases.length, 1); assert.equal((await list("show=action")).cases.length, 0);
  assert.equal((await list("search=al-77")).cases.length, 1); assert.equal((await list("search=zzz")).cases.length, 0);
  const rep = (await A.get(`/api/insurance-cases/report?startDate=${today}&endDate=${today}`)).body;
  assert.deepEqual([rep.companies[0].company, rep.companies[0].billed, rep.companies[0].received, rep.companies[0].refused, rep.companies[0].due, rep.companies[0].daysToPay], ["Star Health", 3000, 2700, 300, 0, 0]);
  assert.equal(rep.ageing.length, 0);
  const sum = (await A.get(`/api/accounts/summary?startDate=${today}&endDate=${today}`)).body;
  assert.equal(sum.money.bySource.find((x) => x.source === "insurance").in, 2700); assert.equal(sum.profit.insuranceRefused, 300);
});

test("a rejected or cancelled claim leaves the whole bill to the patient", async () => {
  await A.post("/api/insurance-tariffs", { companyId: company._id, coveragePercentage: 80 });
  const id = String((await stay())._id);
  await step(id, "request", { amount: 4000 });
  assert.equal((await interim(id)).insurerShare, 4000);
  await step(id, "reject", { note: "Waiting period" });
  const b = await interim(id);
  assert.equal(b.insurerShare, 0); assert.equal(b.patientPayable, 5000);
  assert.equal((await step(id, "request", { amount: 4000 })).body.status, "requested", "asked again");
  assert.equal((await step(id, "cancel", { note: "Paying cash" })).body.status, "cancelled");
});

test("two people cannot take the same step", async () => {
  const id = String((await stay())._id);
  const both = await Promise.all([step(id, "request", { amount: 1000 }), step(id, "request", { amount: 2000 })]);
  assert.deepEqual(both.map((r) => r.status).filter((x) => x < 300).length >= 1, true);
  assert.equal(await M("InsuranceClaim").countDocuments(), 1);
  const c = await M("InsuranceClaim").findOne().lean();
  assert.equal(c.history.length, both.filter((r) => r.status < 300).length);
});

test("a visit's insured bills make its claim, with tests taken back left out", async () => {
  const p = await patient();
  await M("Prescription").create({ ...own, patientId: p._id, UMRNo: "U1", doctorId: "d1", prescriptionId: "RX1", date: today, ...cover() });
  await M("DiagnosticsReceipt").create([
    lab({ receiptId: "D1", prescriptionId: "RX1", visitType: "OP", items: [{ name: "CBC", price: 600 }, { name: "LFT", price: 400 }] }),
    lab({ receiptId: "R1", type: "lab-sale-return", originalReceiptId: "D1", items: [{ name: "LFT", price: 400 }], totalAmount: 400, refundAmount: 0, paymentStatus: "Refunded", paymentType: "cash" }),
    lab({ receiptId: "D2", prescriptionId: "RX1", visitType: "OP", paymentStatus: "Paid", paymentType: "cash", totalAmount: 50, items: [{ name: "X", price: 50 }] }),
  ]);
  const r = await A.post("/api/insurance-cases/OP/RX1/claim", { action: "submit", documents: DOCS });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.money.billed, 600, "what the patient paid is not claimed"); assert.equal(r.body.documents.filter((d) => d.received).length, 3);
  const [due] = (await A.get("/api/accounts/dues")).body.rows;
  assert.equal(due.group, "insurance");
  const pay = (o) => A.post("/api/accounts/payments", { source: due.source, id: due.id, method: "UPI", ...o });
  const view = async () => (await A.get("/api/insurance-cases/OP/RX1")).body;
  assert.equal((await pay({ amount: 120, payer: "patient" })).status, 201);
  assert.equal((await view()).status, "submitted", "the patient's part is not the insurer's payment");
  assert.deepEqual([(await view()).money.billed, (await view()).money.received, (await view()).money.due], [480, 0, 480]);
  const bill = (await A.get("/api/patients/U1/interim-bill?prescriptionId=RX1")).body;
  assert.equal(bill.totalBillsPaid, 170, "the patient's payments are taken off the visit's bill");
  await pay({ amount: 480 });
  assert.equal((await view()).status, "settled"); assert.equal((await view()).money.received, 480);
});

test("the report's ageing is the insurers' dues in Accounts", async () => {
  const s = await stay({ patient_status: "Discharged", dischargeDate: ago(40) });
  await M("AdvanceReceipt").create({ ...own, receiptId: "F1", receiptType: "Final Bill", patientId: "U1", patientName: "Asha", admissionId: String(s._id), totalBill: 900, insurance: 900, advanceAmount: 0, createdAt: new Date(Date.now() - 40 * 86_400_000) });
  const open = await stay({ ipNumber: "IP-OPEN" });
  await M("DiagnosticsReceipt").create(lab({ admissionId: String(open._id), visitType: "IP" }));
  const rep = (await A.get(`/api/insurance-cases/report?startDate=${today}&endDate=${today}`)).body;
  assert.deepEqual(rep.companies, []);
  assert.deepEqual([rep.ageing[0].company, rep.ageing[0].d60, rep.ageing[0].total], ["Star Health", 900, 900], "a patient still admitted is not claimed yet");
  assert.equal((await A.get("/api/insurance-cases/report?startDate=x&endDate=y")).status, 400);
});

test("who may see and change claims", async () => {
  const id = String((await stay())._id);
  assert.equal((await A.get("/api/insurance-cases", { role: "HR Manager" })).status, 403);
  assert.equal((await A.get("/api/insurance-cases", { role: "Doctor" })).status, 200);
  for (const role of ["Doctor", "Nurse", "Pharmacist"]) assert.equal((await step(id, "request", { amount: 10 }, { role })).status, 403);
  for (const role of ["Doctor", "Receptionist"]) assert.equal((await A.get(`/api/insurance-cases/report?startDate=${today}&endDate=${today}`, { role })).status, 403);
  assert.equal((await step(id, "request", { amount: 10 }, { role: "Receptionist" })).status, 201);
  assert.equal((await S.B.get(`/api/insurance-cases/IP/${id}`)).status, 404, "not from another hospital");
  assert.equal((await S.B.post(`/api/insurance-cases/IP/${id}/claim`, { action: "approve", amount: 5 })).status, 404);
});

test("a stay that is not insured has no claim, and a missing policy number is asked for", async () => {
  const cash = await stay({ paymentMethod: "Personal", insurance_providerId: "", patient_status: "Discharged" });
  assert.equal((await A.get(`/api/insurance-cases/IP/${cash._id}`)).status, 409);
  const s = await stay({ policy_number: "", ipNumber: "IP-X" });
  assert.match((await step(String(s._id), "request", { amount: 5 })).body.message, /policy number/);
});

test("small rules: processing time, late claims and the insurer's share", () => {
  assert.deepEqual(["7-10 days", "2 weeks", "1 month", "", "soon"].map(processingDays), [10, 14, 30, 0, 0]);
  assert.equal(insurerShare(500, { stage: "approved", approvedAmount: 300 }, 1000), 300);
  assert.equal(insurerShare(500, null, 400), 400);
  assert.equal(insurerShare(0, { stage: "approved", approvedAmount: 300 }, 1000, { auto: false }), 300);
  const money = { billed: 100, received: 0, refused: 0, due: 100 };
  const late = claimState({ stage: "submitted", submittedOn: ago(13) }, money, { source: "IP", processingTime: "10 days" });
  assert.equal(late.daysLate, 3); assert.equal(late.next, "Follow up, 3 days late");
});
