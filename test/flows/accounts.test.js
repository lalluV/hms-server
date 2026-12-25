// Accounts: day book, dues, payments, cash closing, expenses and profit. Each test states the correct behaviour.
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
const book = async (from = ago(0), to = today) => (await A.get(`/api/accounts/day-book?startDate=${from}&endDate=${to}`)).body;
const summary = async (from = ago(0), to = today) => (await A.get(`/api/accounts/summary?startDate=${from}&endDate=${to}`)).body;
const dues = async () => (await A.get("/api/accounts/dues")).body.rows;
const clear = () => Promise.all(["Consultation", "Action", "DiagnosticsReceipt", "PharmacyReceipt", "AdvanceReceipt", "Expense", "CashClosing", "IPAdmission", "Ward"].map((m) => M(m).deleteMany({})));
const consult = (o) => ({ ...own, receiptId: `C-${Math.random()}`, patientId: "U1", patientName: "Asha", type: "consultation", items: [{ charges: 500, quantity: 1 }], totalAmount: 500, paymentStatus: "Paid", paymentType: "cash", createdAt: at(0).toISOString(), ...o });
const lab = (o) => ({ ...own, receiptId: `D-${Math.random()}`, patientId: "U1", patientName: "Asha", type: "lab-sale", items: [{ name: "CBC", price: 300 }], totalAmount: 300, paymentStatus: "Paid", paymentType: "UPI", createdAt: at(0), ...o });

test.before(async () => { S = await boot(); A = S.A; own = { hospitalId: A.h._id }; });
test.after(() => S.stop());
test.beforeEach(() => clear());

test("only owners and accounts can open the accounts", async () => {
  for (const role of ["Doctor", "Nurse", "Receptionist", "Pharmacist", "LabTechnician", "HR Manager"]) {
    for (const url of ["/api/accounts/dues", `/api/accounts/summary?startDate=${today}&endDate=${today}`, "/api/accounts/cash-closings"]) {
      assert.equal((await A.get(url, { role })).status, 403, `${role} ${url}`);
    }
  }
  assert.equal((await A.get("/api/accounts/dues", { role: "Accountant" })).status, 200);
  assert.equal((await A.get("/api/accounts/dues", { token: "" })).status, 401);
});

test("the day book lists money that moved, by method, and nothing that is due", async () => {
  await M("Consultation").collection.insertMany([consult(), consult({ paymentStatus: "Due", paymentType: "due" })]);
  await M("DiagnosticsReceipt").create([
    lab(), lab({ totalAmount: 1000, paymentType: "split", paymentSplit: { cash: 400, card: 600 } }),
    lab({ type: "lab-sale-return", originalReceiptId: "x", totalAmount: 100, refundAmount: 100, paymentStatus: "Refunded", paymentType: "cash" }),
    lab({ type: "lab-purchase", patientId: undefined, patientName: undefined, vendorData: { vendorName: "Reagent Co" }, totalAmount: 2000, paid: "500", due: "1500", paymentStatus: "Due", paymentType: "Credit", paymentMethod: "cheque" }),
  ]);
  await M("AdvanceReceipt").create({ ...own, receiptId: "A1", patientId: "U1", patientName: "Asha", advanceAmount: 250, createdAt: at(0) });
  const { rows, totals } = await book();
  const by = Object.fromEntries(totals.byMethod.map((m) => [m.method, [m.in, m.out]]));
  assert.deepEqual(by, { cash: [900, 100], card: [600, 0], UPI: [300, 0], cheque: [0, 500], not_recorded: [250, 0] });
  assert.equal(totals.in, 2050); assert.equal(totals.out, 600); assert.equal(totals.net, 1450);
  assert.equal(rows.length, 7);
  assert.equal(rows.find((r) => r.source === "lab-purchase").party, "Reagent Co");
});

test("a due bill is collected in parts, on the day the money came", async () => {
  await M("Consultation").collection.insertOne(consult({ discount: 50, totalAmount: 450, paymentStatus: "Due", paymentType: "due", createdAt: at(3).toISOString() }));
  const [due] = await dues();
  assert.equal(due.due, 450); assert.equal(due.group, "patient");
  const pay = (o) => A.post("/api/accounts/payments", { source: due.source, id: due.id, amount: 200, method: "cash", ...o });
  assert.equal((await pay({ amount: 451 })).status, 400);
  assert.equal((await pay({ amount: -5 })).status, 400);
  assert.equal((await pay({ method: "gold" })).status, 400);
  assert.equal((await pay({ date: ago(-1) })).status, 400, "not in the future");
  assert.equal((await pay({ date: ago(5) })).status, 400, "not before the bill");
  assert.equal((await pay({ date: ago(1) })).body.due, 250);
  assert.equal((await dues())[0].due, 250);
  const both = await Promise.all([pay({ amount: 250, method: "UPI" }), pay({ amount: 250, method: "UPI" })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "two people cannot collect the same money");
  assert.equal((await dues()).length, 0);
  assert.equal((await M("Consultation").findOne().lean()).paymentStatus, "Paid");
  assert.equal((await M("Consultation").findOne().lean()).payments[0].by, "Admin hosp-a");
  assert.equal((await book(ago(1), ago(1))).totals.in, 200);
  assert.equal((await book()).totals.in, 250);
  assert.equal((await book(ago(5), today)).totals.in, 450);
});

test("payments cannot be slipped in with a bill", async () => {
  const fake = [{ amount: 500, method: "cash", paidAt: new Date() }];
  const c = await A.post("/api/consultations", consult({ paymentStatus: "Due", paymentType: "due", payments: fake }));
  await A.put(`/api/consultations/${c.body._id}`, { payments: fake });
  await serviceReady(A, { patients: ["U1"], services: [["HUN", "Hundred", 100]] });
  const a = await A.post("/api/actions", { receiptId: "AC", patientId: "U1", items: [{ service_code: "HUN", name: "Hundred", rate: 100 }], paymentStatus: "Due", payments: fake });
  await A.put(`/api/actions/${a.body._id}`, { payments: fake });
  const d = await A.post("/api/diagnostics-receipts", lab({ receiptId: "DD", paymentStatus: "Due", paymentType: "due", payments: fake }));
  await A.put(`/api/diagnostics-receipts/${d.body._id}`, { payments: fake });
  assert.deepEqual([c.status, a.status, d.status], [201, 201, 201]);
  assert.equal((await book()).totals.in, 0);
  assert.equal((await dues()).reduce((s, r) => s + r.due, 0), 900);
});

test("a part payment on a stay's bill is not asked for again at discharge", async () => {
  const { receivedForStay } = require("../../utils/stayCharges");
  const bill = consult({ paymentStatus: "Due", payments: [{ amount: 200 }] });
  assert.equal(receivedForStay({ consultations: [bill] }).bills, 200);
});

test("bills settled by the final bill are neither due nor counted twice", async () => {
  const stay = "507f1f77bcf86cd799439011";
  await M("DiagnosticsReceipt").create(lab({ admissionId: stay, paymentStatus: "Due", paymentType: "due" }));
  await M("Consultation").collection.insertOne(consult({ admissionId: stay, paymentStatus: "Due", paymentType: "due" }));
  assert.equal((await dues()).length, 2);
  await A.post("/api/advance-receipts", { receiptId: "F1", patientId: "U1", patientName: "Asha", admissionId: stay, receiptType: "Final Bill", totalBill: 1800, insurance: 1000, advanceAmount: 800, paymentMethod: "card", paymentStatus: "Paid" });
  const open = await dues();
  assert.deepEqual(open.map((r) => [r.group, r.due]), [["insurance", 1000]], "only the insurer still owes");
  assert.equal((await book()).totals.in, 800);
  const c = await M("Consultation").findOne().lean();
  assert.equal((await A.post("/api/accounts/payments", { source: "consultation", id: c._id, amount: 500, method: "cash" })).status, 409);
  const pay = { source: "insurance", id: open[0].id };
  assert.equal((await A.post("/api/accounts/payments", { ...pay, amount: 900, disallowed: 200, method: "bank_transfer" })).status, 400);
  assert.equal((await A.post("/api/accounts/payments", { ...pay, amount: 900, disallowed: 100, method: "bank_transfer", reference: "UTR1" })).body.due, 0);
  assert.equal((await dues()).length, 0);
  const s = await summary();
  assert.equal(s.money.bySource.find((r) => r.source === "insurance").in, 900);
  assert.equal(s.profit.insuranceRefused, 100);
});

test("suppliers: lab purchase is paid in parts and a return first reduces what is owed", async () => {
  await M("DiagnosticsReceipt").create(lab({ receiptId: "LP", type: "lab-purchase", vendorData: { vendorName: "Reagent Co", dueDate: ago(2) }, items: [{ itemId: "R1", batchNo: "B", totalQty: 10 }], totalAmount: 1000, due: "1000", paid: "0", paymentStatus: "Due", paymentType: "Credit" }));
  const back = await A.post("/api/diagnostics-receipts", { receiptId: "LPR", type: "lab-purchase-return", originalReceiptId: "LP", items: [{ itemId: "R1", batchNo: "B", totalQty: 2 }], totalAmount: 200, setOff: 0, paymentStatus: "Due", paymentType: "Credit" });
  assert.equal(back.status, 201, JSON.stringify(back.body)); assert.equal(back.body.setOff, 200, "worked out by the server");
  const rows = await dues();
  assert.deepEqual(rows.map((r) => [r.group, r.due, r.dueDate]), [["supplier", 800, ago(2)]]);
  assert.equal((await A.post("/api/accounts/payments", { source: "lab-purchase", id: rows[0].id, amount: 800, method: "bank_transfer" })).body.due, 0);
  assert.equal((await book()).totals.out, 800);
  assert.equal((await dues()).length, 0);
});

test("expenses: date, voucher number, who entered it, and checks", async () => {
  const add = (o) => A.post("/api/expenses", { category: "rent", amount: 1000, paidTo: "Landlord", paymentMethod: "UPI", ...o }, { role: "Accountant" });
  const a = await add({ expenseDate: ago(40), modifiedBy: [{ user: "Someone else" }], voucherNo: "MINE", source: "stock" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.match(a.body.voucherNo, /^EXP-\d{4}-00001$/); assert.equal(a.body.source, undefined);
  assert.equal(a.body.modifiedBy[0].user, "Accountant hosp-a");
  const many = await Promise.all(Array.from({ length: 5 }, () => add()));
  assert.equal(new Set(many.map((r) => r.body.voucherNo)).size, 5);
  for (const bad of [{ amount: 0 }, { amount: -1 }, { amount: "x" }, { category: "" }, { expenseDate: ago(-2) }, { expenseDate: "2026-02-30" }, { paymentMethod: "gold" }]) {
    assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await book(ago(40), ago(40))).totals.out, 1000, "counted on its own day");
  assert.equal((await book()).totals.out, 5000);
  const { computeDashboardStatistics } = require("../../services/dashboardStats");
  assert.equal((await computeDashboardStatistics(A.db, A.id, "today")).totalExpenses, 5000);
  const range = await A.get(`/api/expenses/date-range?startDate=${ago(41)}&endDate=${ago(39)}`);
  assert.equal(range.body.length, 1);
});

test("an expense is cancelled with a reason, and then counts nowhere", async () => {
  const e = (await A.post("/api/expenses", { category: "other", amount: 70, paymentMethod: "cash" })).body;
  assert.equal((await A.post(`/api/expenses/${e._id}/cancel`, {})).status, 400);
  assert.equal((await A.post(`/api/expenses/${e._id}/cancel`, { reason: "Entered twice" })).status, 200);
  assert.equal((await A.put(`/api/expenses/${e._id}`, { amount: 5 })).status, 409);
  assert.equal((await A.get("/api/expenses")).body.length, 0);
  const [kept] = (await A.get("/api/expenses?cancelled=1")).body;
  assert.equal(kept.cancelReason, "Entered twice"); assert.equal(kept.cancelledBy, "Admin hosp-a");
  assert.equal((await book()).totals.out, 0); assert.equal((await summary()).profit.totalExpenses, 0);
});

test("an unpaid expense is a cost now and money out when it is paid", async () => {
  const e = (await A.post("/api/expenses", { category: "utilities", amount: 900, paidTo: "Power board", paymentStatus: "Due", dueDate: ago(-5), expenseDate: ago(1) })).body;
  assert.equal((await book(ago(1), today)).totals.out, 0);
  assert.equal((await summary(ago(1), today)).profit.totalExpenses, 900);
  assert.equal((await dues())[0].party, "Power board");
  await A.post("/api/accounts/payments", { source: "expense", id: e._id, amount: 400, method: "cash" });
  assert.equal((await A.put(`/api/expenses/${e._id}`, { amount: 300 })).status, 400, "less than already paid");
  assert.equal((await A.post(`/api/expenses/${e._id}/cancel`, { reason: "x" })).status, 409);
  await A.post("/api/accounts/payments", { source: "expense", id: e._id, amount: 500, method: "UPI" });
  assert.equal((await M("Expense").findById(e._id).lean()).paymentStatus, "Paid");
  assert.equal((await book()).totals.out, 900);
});

test("stock used inside the hospital is a cost but never money paid", async () => {
  const e = await M("Expense").create({ ...own, category: "supplies", amount: 60, description: "Internal transfer — Ward A" });
  assert.equal((await book()).totals.out, 0);
  assert.deepEqual((await summary()).profit.expenses, [{ category: "stock_used", amount: 60 }]);
  assert.equal((await A.put(`/api/expenses/${e._id}`, { amount: 1 })).status, 409);
});

test("cash closing: expected cash, a noted difference, and the next day's opening", async () => {
  await M("DiagnosticsReceipt").create([lab({ paymentType: "cash", createdAt: at(2) }), lab({ createdAt: at(2) }), lab({ paymentType: "cash", totalAmount: 50, createdAt: at(1) })]);
  await A.post("/api/expenses", { category: "other", amount: 40, paymentMethod: "cash", expenseDate: ago(2) });
  const close = (o) => A.post("/api/accounts/cash-closings", { date: ago(2), opening: 100, counted: 350, deposited: 300, ...o });
  assert.equal((await close()).status, 400, "360 expected, so a note is needed");
  assert.equal((await close({ counted: "" })).status, 400);
  assert.equal((await close({ deposited: 351 })).status, 400);
  assert.equal((await close({ date: ago(-1) })).status, 400);
  const done = await close({ notes: "Short by ten" });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.deepEqual([done.body.expected, done.body.difference, done.body.closing, done.body.closedBy], [360, -10, 50, "Admin hosp-a"]);
  // Taken after the drawer was counted that evening.
  await M("DiagnosticsReceipt").create(lab({ paymentType: "cash", totalAmount: 25, createdAt: at(2) }));
  const { position } = (await A.get(`/api/accounts/cash-closings?date=${today}`)).body;
  assert.equal(position.opening, 125, "50 left, 25 after closing, 50 yesterday"); assert.equal(position.carried, 75);
  assert.equal((await A.post("/api/accounts/cash-closings", { date: today, opening: 9999, counted: 125 })).body.opening, 125, "opening is not typed again");
  assert.equal((await close({ notes: "again" })).status, 409, "an earlier day is fixed");
  assert.equal((await A.post("/api/expenses", { category: "other", amount: 5, paymentMethod: "cash", expenseDate: ago(1) })).status, 409);
  assert.equal((await A.post("/api/expenses", { category: "other", amount: 5, paymentMethod: "UPI", expenseDate: ago(1) })).status, 201);
});

test("profit: income after discounts and GST, less stock and expenses", async () => {
  await M("Consultation").collection.insertOne(consult({ discount: 100, totalAmount: 400 }));
  await M("DiagnosticsReceipt").create([lab({ paymentStatus: "Due", paymentType: "due" }), lab({ type: "lab-purchase", totalAmount: 120 })]);
  await M("PharmacyReceipt").create({ ...own, receiptId: "P1", type: "pharmacy-sale", items: [{ item_code: "X", batches: [{ quantity: 10, mrp: 10.5, bill_amount: 105, purchase_price: 6, gst_rate: 5 }] }], totalAmount: 105, paymentStatus: "Paid", paymentType: "cash", createdAt: at(0) });
  await A.post("/api/expenses", { category: "staff", amount: 200, paymentMethod: "cash" });
  const { profit: p } = await summary();
  assert.equal(p.gross, 805); assert.equal(p.medicineGst, 5); assert.equal(p.net, 800);
  assert.equal(p.medicineCost, 60); assert.equal(p.labCost, 120); assert.equal(p.grossProfit, 620); assert.equal(p.profit, 420);
});

test("a ward transfer day is income of one ward only", async () => {
  await M("IPAdmission").collection.insertOne({ ...own, patientId: "p", ipNumber: "IPX", patient_status: "Admitted", admissionDate: ago(4), transfers: [{ transferDate: ago(4), price: 1000 }, { transferDate: ago(2), price: 2000 }] });
  const ward = (await summary(ago(10), today)).profit.income.find((i) => i.id === "ward");
  assert.equal(ward.amount, 2 * 1000 + 3 * 2000, "the same as the patient's bill");
});

test("one hospital never sees or pays another's bills", async () => {
  await M("Consultation").collection.insertOne(consult({ paymentStatus: "Due", paymentType: "due" }));
  const [row] = await dues();
  assert.equal((await S.B.get("/api/accounts/dues")).body.rows.length, 0);
  assert.equal((await S.B.post("/api/accounts/payments", { source: row.source, id: row.id, amount: 1, method: "cash" })).status, 404);
  for (const q of ["", "?startDate=x&endDate=y", `?startDate=${today}&endDate=${ago(1)}`, "?startDate=2020-01-01&endDate=2026-01-01"]) {
    assert.equal((await A.get(`/api/accounts/summary${q}`)).status, 400, q);
  }
});
