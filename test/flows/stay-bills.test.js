// Ward days, discounts, refunds and payments on a stay's bills. Each test states the correct behaviour.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { boot } = require("./harness");
const server = require("../../utils/stayCharges");
const { calculateBillBreakdown } = require("../../utils/insuranceCalculation");
const HMS = path.resolve(__dirname, "../../../hms");
let client, clientWard, S;
const load = async (file) => {
  const r = await require(HMS + "/node_modules/esbuild").build({ entryPoints: [`${HMS}/src/helpers/${file}`], bundle: true, write: false, format: "cjs", platform: "node", logLevel: "silent", define: { "import.meta.env": "{}" } });
  const m = { exports: {} }; new Function("module", "exports", "require", r.outputFiles[0].text)(m, m.exports, require); return m.exports;
};
const now = () => new Date().toISOString();
const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString("en-CA"); };
const consult = (o) => ({ receiptId: "C", type: "consultation", items: [{ charges: 500, quantity: 1 }], discount: 0, paymentStatus: "Due", createdAt: now(), ...o });
const lab = (o) => ({ receiptId: "D", type: "lab-sale", items: [{ name: "CBC", price: 200 }, { name: "LFT", price: 100 }], discount: 0, paymentStatus: "Due", createdAt: now(), ...o });
const back = (o) => ({ receiptId: "DR", type: "lab-sale-return", originalReceiptId: "D", items: [{ name: "LFT", price: 100 }], refundAmount: 0, paymentStatus: "Refunded", createdAt: now(), ...o });

test.before(async () => {
  client = await load("stayCharges.js");
  ({ calculateWardBilling: clientWard } = await load("wardDialogHelpers.js"));
  S = await boot();
});
test.after(() => S.stop());

const both = (kind, bills) => {
  const c = [client.chargesTotal(kind, bills), bills.reduce((t, b) => t + client.moneyReceived(kind, b, bills), 0)];
  const s = [server.chargesTotal(kind, bills), bills.reduce((t, b) => t + server.moneyReceived(kind, b, bills), 0)];
  assert.deepEqual(c, s, "screen and server agree"); return c;
};
test("discounted consultation, paid and unpaid", () => {
  assert.deepEqual(both("consultation", [consult({ discount: 50 })]), [450, 0]);
  assert.deepEqual(both("consultation", [consult({ discount: 50, paymentStatus: "Paid" })]), [450, 450]);
});
test("lab returns: refunded, never paid, and discounted", () => {
  assert.deepEqual(both("lab", [lab({ paymentStatus: "Paid" }), back({ refundAmount: 100 })]), [200, 200]);
  assert.deepEqual(both("lab", [lab(), back()]), [200, 0]);
  assert.deepEqual(both("lab", [lab({ discount: 30 }), back()]), [180, 0]);
  assert.deepEqual(both("lab", [lab({ discount: 30, paymentStatus: "Paid" }), back({ items: lab().items, refundAmount: 270 })]), [0, 0]);
});
test("a lab bill returned in full, after it was paid or part paid", () => {
  const all = { items: lab().items };
  assert.deepEqual(both("lab", [lab({ paymentStatus: "Refunded" }), back({ ...all, refundAmount: 300 })]), [0, 0]);
  assert.deepEqual(both("lab", [lab({ paymentStatus: "Refunded", payments: [{ amount: 200 }] }), back({ ...all, refundAmount: 200 })]), [0, 0]);
  assert.deepEqual(both("lab", [lab({ payments: [{ amount: 250 }] }), back({ refundAmount: 50 })]), [200, 200], "one test back, the rest is paid");
  assert.deepEqual(both("lab", [lab({ payments: [{ amount: 50 }] })]), [300, 50]);
});
test("a transfer day is billed once, the same on every screen", () => {
  const transfers = [{ wardName: "A", price: 1000, transferDate: day(4) }, { wardName: "B", price: 2000, transferDate: day(2) }];
  const p = { UMRNo: "U", active: true, transfers };
  const expected = 2 * 1000 + 3 * 2000;
  assert.equal(calculateBillBreakdown(p, [], [], [], []).Ward, expected);
  assert.equal(clientWard(p).totalCost, expected);
  assert.equal(clientWard({ ...p, transfers: transfers.slice(1) }).totalCost, 6000, "today counts as a day");
});
test("interim insurance bill takes off what was already paid, before and after the final bill", async () => {
  const a = await S.A.post("/api/ip-admissions", { name: "Synthetic Insured", gender: "Male", age: "40", phone: "9000000178", doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a" }, { role: "Doctor" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const admissionId = String(a.body.admission._id), patientId = a.body.UMRNo, own = { hospitalId: S.A.h._id, admissionId, patientId, visitType: "IP" };
  const db = (n) => S.A.db.model(n);
  await db("Consultation").create({ ...own, ...consult({ receiptId: "C1", discount: 50, paymentStatus: "Paid" }) });
  await db("DiagnosticsReceipt").create({ ...own, ...lab({ receiptId: "D1", paymentStatus: "Paid" }) }, { ...own, ...back({ receiptId: "D2", originalReceiptId: "D1", refundAmount: 100 }) });
  await db("PharmacyReceipt").create({ ...own, receiptId: "P1", type: "pharmacy-sale", items: [{ item_code: "X", batches: [{ quantity: 10, mrp: 10, bill_amount: 100 }] }], totalAmount: 100, paymentStatus: "Due", payments: [{ amount: 40, method: "cash" }] });
  await db("AdvanceReceipt").create({ ...own, receiptId: "A1", advanceAmount: 25, paymentMethod: "cash" });
  const get = async () => { const r = await S.A.get(`/api/patients/${patientId}/interim-bill?admissionId=${admissionId}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const b = await get();
  assert.equal(b.patientPayable, 450 + 200 + 100);
  assert.deepEqual([b.totalAdvancePaid, b.totalBillsPaid, b.balanceDue], [25, 450 + 200 + 40, 35]);
  await new Promise((r) => setTimeout(r, 20));
  const f = await S.A.post("/api/advance-receipts", { receiptId: "F1", receiptType: "Final Bill", patientId, admissionId, visitType: "IP", patientName: "Synthetic Insured", advanceAmount: 35, totalPaid: 715, totalBill: 750, paymentMethod: "cash", paymentStatus: "Paid" });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  const after = await get();
  assert.deepEqual([after.totalAdvancePaid, after.totalBillsPaid, after.balanceDue], [750, 0, 0], "nothing counted twice");
});
