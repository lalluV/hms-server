// Pharmacy's links to the other modules. Each test states the correct behaviour.
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let S, stay, n = 0;
const P = { role: "Pharmacist" };
const line = (code, q) => ({ item_code: code, description: `${code} tablet`, quantity: q, batches: [{ batch_no: "B1", quantity: q, mrp: 10, bill_amount: q * 10, gst_rate: 5, purchase_price: 6, expiry_date: "2031-01-31" }] });
const bill = (o = {}) => ({ moveStock: true, receiptId: `L-${++n}`, type: "pharmacy-sale", items: [line("LINK", 10)], baseTotalAmount: 100, totalAmount: 90, discount: 10,
  paymentStatus: "Paid", paymentType: "cash", patientId: stay.umr, patientName: "Synthetic Link", visitType: "IP", admissionId: stay.id, ...o });
const post = async (b) => { const r = await S.A.post("/api/pharmacy-receipts", b, P); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const today = async () => { const { computeDashboardStatistics: f } = require("../../services/dashboardStats"); return f(S.A.db, S.A.id, "today"); };
const qty = async (code) => (await S.A.get(`/api/pharmacy/${code}`)).body.batches[0].quantity;
let sale;

test.before(async () => {
  S = await boot();
  const a = await S.A.post("/api/ip-admissions", { name: "Synthetic Link", gender: "Male", age: "40", phone: "9000000177", doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a" }, { role: "Doctor" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  stay = { id: a.body.admission._id, umr: a.body.UMRNo, patientId: a.body.patient._id };
  const i = await S.A.post("/api/pharmacy", { item_code: "LINK", generic_name: "LINK", description: "LINK tablet", batches: [{ batch_no: "B1", quantity: 500, mrp: 10, expiry_date: "2031-01-31" }] });
  assert.equal(i.status, 201, JSON.stringify(i.body));
  sale = await post(bill());
});
test.after(() => S.stop());

test("ward request: nurse raises it, pharmacist sees it, closes it", async () => {
  const r = await S.A.post("/api/indent-store", { type: "pharmacy-Indent", indentId: "IND-1", patientId: stay.umr, active: true, items: [line("LINK", 2)] }, { role: "Nurse" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok((await S.A.get("/api/indent-store", P)).body.some((x) => x.indentId === "IND-1" && x.active));
  assert.equal((await S.A.put("/api/indent-store/IND-1", { active: false }, P)).status, 200);
  assert.ok(!(await S.A.get("/api/indent-store", P)).body.some((x) => x.indentId === "IND-1" && x.active));
});
test("patient file lists the bill under the right stay", async () => {
  const r = await S.A.get(`/api/pharmacy-receipts?patientId=${stay.umr}&limit=50`, { role: "Doctor" });
  assert.equal(r.status, 200); assert.equal(r.body.receipts[0].admissionId, String(stay.id));
});
test("a patient with pharmacy bills cannot be deleted", async () => {
  const r = await S.A.del(`/api/patients/${stay.patientId}`); assert.equal(r.status, 409, JSON.stringify(r.body));
});
test("dashboard counts the sale after discount and takes the return off", async () => {
  const before = (await today()).pharmacyRevenue; assert.equal(before, 90);
  await post(bill({ type: "pharmacy-sale-return", originalReceiptId: sale.receiptId, items: [line("LINK", 1)], baseTotalAmount: 10, discount: 1, totalAmount: 9 }));
  assert.equal((await today()).pharmacyRevenue, 81);
});
test("daily digest matches the dashboard", async () => {
  const { computeHospitalDailyDigest: f } = require("../../services/dailyDigestService");
  const d = await f(S.A.db, S.A.id); assert.equal(d.streams.find((s) => s.id === "pharmacy").amount, (await today()).pharmacyRevenue);
});
test("ward consumption takes stock and becomes an expense at cost", async () => {
  const q = await qty("LINK");
  await post(bill({ type: "internal-transfors-receipt", patientId: undefined, admissionId: undefined, items: [line("LINK", 5)], totalAmount: 50, discount: 0, description: "Consumption", expense: { category: "supplies" } }));
  assert.equal(await qty("LINK"), q - 5);
  assert.equal((await S.A.db.model("Expense").findOne({ hospitalId: S.A.h._id, description: /Internal transfer/ }).lean()).amount, 30);
});
test("insurance and final bill totals use the discounted price", () => {
  const { calculateBillBreakdown: f } = require("../../utils/insuranceCalculation");
  const r = { ...bill(), createdAt: new Date() };
  assert.equal(f({ UMRNo: stay.umr, _id: stay.id, transfers: [] }, [], [], [], [r]).Pharmacy, 90);
});
test("essentiality certificate lists the medicines with their price, less returns", async () => {
  const r = await S.A.get(`/api/certificates/prefill-ipd/${stay.id}`); assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body.data;
  assert.deepEqual(d.medicines.map((m) => [m.name, m.batchNo, m.quantity, m.price]), [["LINK tablet", "B1", 9, 81]]);
  assert.equal(d.totalClaimAmount, 81);
  // another patient's bill, an earlier outpatient bill and lab tests
  await post(bill({ patientId: "SOMEONE-ELSE", admissionId: null }));
  await post(bill({ admissionId: null, visitType: "OP" }));
  await S.A.db.model("DiagnosticsReceipt").create({ hospitalId: S.A.h._id, receiptId: "LAB-L", type: "lab-sale", patientId: stay.umr, admissionId: String(stay.id), items: [{ name: "CBC", price: 300 }] });
  const again = (await S.A.get(`/api/certificates/prefill-ipd/${stay.id}`)).body.data;
  assert.equal(again.medicines[0].quantity, 9);
  assert.deepEqual(again.labTests.map((t) => [t.testName, t.price]), [["CBC", 300]]);
  assert.equal(again.totalClaimAmount, 381);
});
test("the final bill collects unpaid pharmacy bills of that stay only", async () => {
  const mine = await post(bill({ paymentStatus: "Due" })), other = await post(bill({ paymentStatus: "Due", admissionId: "other-stay" }));
  const r = await S.A.post("/api/advance-receipts", { receiptId: "FB-1", receiptType: "Final Bill", patientId: stay.umr, admissionId: stay.id, advanceAmount: 90, totalBill: 180, paymentStatus: "Paid" }, { role: "Admin" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const st = async (x) => (await S.A.db.model("PharmacyReceipt").findById(x._id).lean()).paymentStatus;
  assert.equal(await st(mine), "Paid"); assert.equal(await st(other), "Due");
});
test("patient bill amounts: discount, part payment, set-off return, refund, old bills", async () => {
  const HMS = require("path").resolve(__dirname, "../../../hms");
  const out = await require(HMS + "/node_modules/esbuild").build({ entryPoints: [HMS + "/src/helpers/pharmacyCharges.js"], bundle: true, write: false, format: "cjs", platform: "node", logLevel: "silent" });
  const m = { exports: {} }; new Function("module", "exports", out.outputFiles[0].text)(m, m.exports);
  const { pharmacyCharges: charges, pharmacyDiscount: discount, pharmacyReceived: received } = m.exports;
  const { pharmacyNet } = require("../../utils/billBalance");
  const s = (o) => ({ type: "pharmacy-sale", receiptId: "S", items: [line("X", 10)], totalAmount: 100, discount: 0, paymentStatus: "Due", ...o });
  const r = (o) => ({ ...s({ items: [line("X", 3)], totalAmount: 30, paymentStatus: "Paid" }), type: "pharmacy-sale-return", receiptId: "R", originalReceiptId: "S", ...o });
  const owed = (bills) => charges(bills) - bills.reduce((t, b) => t + received(b, bills), 0);
  assert.equal(owed([s({ totalAmount: 90, discount: 10 })]), 90);
  assert.equal(discount([s({ totalAmount: 90, discount: 10 })]), 10);
  assert.equal(owed([s({ payments: [{ amount: 40 }] })]), 60);
  assert.equal(owed([s(), r({ setOff: 30 })]), 70, "return taken off an unpaid bill");
  assert.equal(owed([s({ paymentStatus: "Paid" }), r()]), 0, "paid bill, return refunded in cash");
  assert.equal(owed([s({ paymentStatus: "Paid", payments: [{ amount: 70 }] }), r({ setOff: 30 })]), 0, "rest paid later");
  assert.equal(owed([s({ payments: [{ amount: 80 }] }), r({ setOff: 20 })]), 0, "return partly set off, partly refunded");
  const old = s({ totalAmount: undefined, discount: 5 });
  assert.equal(charges([old]), 95); assert.equal(pharmacyNet(old), 95, "server agrees");
});
