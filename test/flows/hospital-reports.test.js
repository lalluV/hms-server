// Hospital reports: income, collections, discounts, refunds and visits. Each test states the correct behaviour.
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
const { serviceReady } = require("./service-fixtures");
const { localYmd } = require("../../utils/localDate");
let S, A, own;
const today = localYmd();
const ago = (n) => localYmd(new Date(Date.now() - n * 86_400_000));
const at = (n) => new Date(`${ago(n)}T06:30:00Z`);
const M = (name) => A.db.model(name);
const url = (from = ago(1), to = today) => `/api/accounts/reports?startDate=${from}&endDate=${to}`;
const report = async (from, to) => { const r = await A.get(url(from, to)); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const by = (name) => [{ user: name }];
const paid = { paymentStatus: "Paid", paymentType: "cash" };
const base = (o) => ({ ...own, receiptId: `R-${Math.random()}`, patientId: "U1", patientName: "Asha", ...paid, createdAt: at(0), ...o });

test.before(async () => { S = await boot(); A = S.A; own = { hospitalId: A.h._id }; });
test.after(() => S.stop());
test.beforeEach(() => Promise.all(["Consultation", "Action", "DiagnosticsReceipt", "PharmacyReceipt", "AdvanceReceipt", "Expense", "IPAdmission", "Prescription", "Patient"].map((m) => M(m).deleteMany({}))));

async function seed() {
  await M("Consultation").collection.insertMany([base({ items: [{ charges: 500, quantity: 1 }], totalAmount: 400, discount: 100, doctorData: { name: "Rao" }, modifiedBy: by("Desk One"), createdAt: at(0).toISOString() })]);
  await M("Action").create(base({ items: [{ name: "Dressing", rate: 100, quantity: 2, category: "Service Charges" }], totalAmount: 200, doctorData: { name: "Dr Rao" }, modifiedBy: by("Desk One"), paymentType: "UPI" }));
  await M("DiagnosticsReceipt").create([
    base({ receiptId: "L1", type: "lab-sale", items: [{ name: "CBC", price: 300 }, { name: "LFT", price: 700 }], discount: 100, totalAmount: 900, modifiedBy: by("Desk Two") }),
    base({ type: "lab-sale-return", originalReceiptId: "L1", items: [{ name: "CBC", price: 270 }], totalAmount: 270, refundAmount: 270, paymentStatus: "Refunded", modifiedBy: by("Desk Two") }),
    base({ type: "lab-purchase", totalAmount: 5000, vendorData: { vendorName: "Reagent Co" }, modifiedBy: by("Desk Two") }),
  ]);
  await M("PharmacyReceipt").create(base({ type: "pharmacy-sale", items: [{ item_code: "P1", batches: [{ mrp: 10, quantity: 5, bill_amount: 50 }] }], totalAmount: 50, paymentStatus: "Due", paymentType: "due" }));
}

test("only owners and accounts can open the reports, for a real period", async () => {
  for (const role of ["Doctor", "Nurse", "Receptionist", "Pharmacist", "LabTechnician", "HR Manager", "IT Support"]) assert.equal((await A.get(url(), { role })).status, 403, role);
  assert.equal((await A.get(url(), { role: "Accountant" })).status, 200);
  assert.equal((await A.get("/api/accounts/reports?startDate=x&endDate=y")).status, 400);
  assert.equal((await A.get(url(), { token: "" })).status, 401);
});

test("income by department and doctor is after discounts and returns, and agrees with profit and loss", async () => {
  await seed();
  const r = await report();
  const net = Object.fromEntries(r.departments.map((d) => [d.department, d.net]));
  assert.deepEqual(net, { lab: 630, consultation: 400, service: 200, pharmacy: 50 });
  assert.deepEqual(r.departments.find((d) => d.department === "lab"), { department: "lab", bills: 1, gross: 1000, discount: 100, returned: 270, net: 630 });
  const profit = (await A.get(url().replace("reports", "summary"))).body.profit;
  assert.equal(profit.gross, r.departments.reduce((s, d) => s + d.net, 0));
  assert.deepEqual(r.doctors.find((d) => d.doctor === "Dr. Rao"), { doctor: "Dr. Rao", consultation: 400, service: 200, lab: 0, pharmacy: 0, total: 600 });
  assert.deepEqual(r.items.map((i) => [i.name, i.count, i.net]), [["LFT", 1, 630], ["Dressing", 2, 200], ["CBC", 0, 0]]);
});

test("collections by staff agree with the day book and leave out purchases and unpaid bills", async () => {
  await seed();
  const { staff } = await report();
  assert.deepEqual(staff, [
    { staff: "Desk Two", cash: 900, UPI: 0, card: 0, other: 0, refunds: 270, cashInHand: 630, total: 630 },
    { staff: "Desk One", cash: 400, UPI: 200, card: 0, other: 0, refunds: 0, cashInHand: 400, total: 600 },
  ]);
});

test("discounts and refunds are listed one by one", async () => {
  await seed();
  const { discounts, refunds } = await report();
  assert.deepEqual(discounts.map((d) => [d.department, d.gross, d.discount, d.net, d.by]).sort(), [["consultation", 500, 100, 400, "Desk One"], ["lab", 1000, 100, 900, "Desk Two"]]);
  assert.deepEqual(refunds.map((d) => [d.department, d.against, d.amount]), [["lab", "L1", 270]]);
});

test("visits count each day in hospital time, and nothing outside the period", async () => {
  await M("Patient").collection.insertMany([
    { ...own, UMRNo: "U1", name: "A", registration_date: ago(1) },
    { ...own, UMRNo: "U2", name: "B", registration_date: new Date(`${today}T00:10:00+05:30`).toISOString() },
    { ...own, UMRNo: "U3", name: "C", registration_date: ago(9) },
  ]);
  await M("IPAdmission").collection.insertMany([
    { ...own, ipNumber: "1", admissionDate: ago(1), dischargeDate: today, patient_status: "Discharged" },
    { ...own, ipNumber: "2", admissionDate: today, dischargeDate: today, patient_status: "Admitted" },
  ]);
  await M("Prescription").collection.insertMany([{ ...own, prescriptionId: "RX1", date: today }]);
  assert.deepEqual((await report()).days, [
    { day: ago(1), patients: 1, visits: 0, admissions: 1, discharges: 0 },
    { day: today, patients: 1, visits: 1, admissions: 1, discharges: 1 },
  ]);
});

test("a bill records the signed-in person, whatever name is sent", async () => {
  await serviceReady(A, { patients: ["U1"], services: [["X10", "X ten", 10], ["X100", "X hundred", 100]] });
  const sent = { patientId: "U1", patientName: "Asha", items: [{ service_code: "X10", charges: 10, rate: 10, quantity: 1, price: 10, name: "X" }], totalAmount: 10, ...paid, modifiedBy: by("Someone Else") };
  for (const [path, extra, role] of [["consultations", {}, "Receptionist"], ["actions", { receiptId: "A9" }, "Receptionist"], ["diagnostics-receipts", { type: "lab-sale", receiptId: "D9" }, "Receptionist"]]) {
    const r = await A.post(`/api/${path}`, { ...sent, ...extra }, { role });
    assert.equal(r.status, 201, `${path} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.modifiedBy[0].user, "Receptionist hosp-a", path);
  }
});

test("consultation and service bills belong to the branch where they were raised", async () => {
  const made = await A.hmsAdmin("POST", "/api/branches", { name: "East", code: "EAST" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const list = (await A.get("/api/branches", { role: "SuperAdmin" })).body;
  const branches = Array.isArray(list) ? list : list.branches;
  const east = branches.find((b) => b.name === "East"), main = branches.find((b) => b.isDefault);
  const at = (b) => ({ role: "SuperAdmin", headers: { "x-branch-id": String(b._id) } });
  await serviceReady(A, { patients: ["U1"], services: [["X100", "X hundred", 100]] });
  const sent = { patientId: "U1", patientName: "Asha", totalAmount: 100, ...paid };
  assert.equal((await A.post("/api/consultations", { ...sent, items: [{ charges: 100, quantity: 1 }] }, at(east))).status, 201);
  assert.equal((await A.post("/api/actions", { ...sent, receiptId: "A10", items: [{ service_code: "X100", name: "X", rate: 100, quantity: 1 }] }, at(east))).status, 201);
  for (const [branch, n] of [[east, 1], [main, 0]]) {
    assert.equal((await A.get("/api/consultations", at(branch))).body.consultations.length, n);
    assert.equal((await A.get("/api/actions", at(branch))).body.actions.length, n);
    assert.equal((await A.get(url(), at(branch))).body.departments.length, n * 2);
    assert.equal((await A.get("/api/consultations?patientId=U1", at(branch))).body.consultations.length, n, "a patient's bills stay with the branch");
  }
});
