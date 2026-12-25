// Pharmacy end to end over the API: purchase, sale, returns, dues, transfers, dates, report
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, n = 0;
test.before(async () => { env = await boot(); });
test.after(async () => { await env.stop(); });

const P = { role: "Pharmacist" };
const id = () => `T-${++n}`;
const post = (b, H = env.A) => H.post("/api/pharmacy-receipts", { moveStock: true, receiptId: id(), pharmacy: "pharmacy1", ...b }, P);
const qty = async (code, batch = "B1") => (await env.A.get(`/api/pharmacy/${code}`)).body.batches.find((b) => b.batch_no === batch).quantity;
const report = async (H = env.A, from = "2020-01-01", to = "2099-12-31") => (await H.get(`/api/pharmacy-receipts/reports/summary?startDate=${from}&endDate=${to}`, P)).body;

const buy = (code, packs, o = {}) => {
  const base = packs * 100;
  return { type: "pharmacy-purchase", paymentStatus: "Due", paymentType: "Credit", totalAmount: base * 1.05, due: String(base * 1.05),
    vendorData: { vendorName: "Synthetic Supplier", invoiceNo: `INV-${++n}` },
    items: [{ itemId: code, itemDesc: code, hsnCode: "3004", batchNo: "B1", expiryDate: "2031-01-31", quantityApproved: packs, freeItems: 0, packSize: 10, totalQty: packs * 10, unitRate: 100, unitMRP: 210, discount: 0, purcTax: "ex", cgst: 2.5, sgst: 2.5, igst: 0, purcAmt: base * 1.05 }], ...o };
};
const batch = (q) => ({ batch_no: "B1", quantity: q, mrp: 21, bill_amount: q * 21, gst_rate: 5, purchase_price: 10 });
const sell = (code, q, o = {}) => ({ type: "pharmacy-sale", items: [{ item_code: code, description: code, quantity: q, batches: [batch(q)] }], totalAmount: q * 21, discount: 0, paymentStatus: "Paid", paymentType: "cash", ...o });
const giveBack = (code, q, original) => ({ ...sell(code, q), type: "pharmacy-sale-return", originalReceiptId: original });

test("a purchase adds stock once, a sale takes it out", async () => {
  const bill = buy("FLOW", 10);
  assert.equal((await post(bill)).status, 201);
  assert.equal((await post(bill)).status, 409, "same supplier invoice twice");
  assert.equal(await qty("FLOW"), 100);
  assert.equal((await post(sell("FLOW", 30))).status, 201);
  assert.equal(await qty("FLOW"), 70);
});

test("a refused sale leaves neither a bill nor a stock change", async () => {
  const before = (await report()).sales.bills;
  assert.equal((await post(sell("FLOW", 9999))).status, 409);
  assert.equal((await post(sell("FLOW", 2, { totalAmount: 1 }))).status, 400);
  assert.equal(await qty("FLOW"), 70);
  assert.equal((await report()).sales.bills, before);
});

test("returns cannot exceed what was sold", async () => {
  const sale = (await post(sell("FLOW", 10))).body;
  assert.equal((await post(giveBack("FLOW", 4, sale.receiptId))).status, 201);
  assert.equal((await post(giveBack("FLOW", 7, sale.receiptId))).status, 409);
  assert.equal((await post(giveBack("FLOW", 6, sale.receiptId))).status, 201);
  assert.equal(await qty("FLOW"), 70);
});

test("a return on an unpaid bill lowers the debt, then payments clear it", async () => {
  const sale = (await post(sell("FLOW", 10, { paymentStatus: "Due", paymentType: "due" }))).body;
  const back = (await post({ ...giveBack("FLOW", 4, sale.receiptId), setOff: 9999 })).body;
  assert.equal(back.setOff, 84);
  const pay = (amount, method = "cash") => env.A.post(`/api/pharmacy-receipts/${sale._id}/payments`, { amount, method }, P);
  assert.ok((await pay(127)).status >= 400, "more than is owed");
  assert.ok((await pay(-5)).status >= 400);
  assert.ok((await pay(10, "gold")).status >= 400);
  assert.equal((await pay(26)).body.paymentStatus, "Due");
  const both = await Promise.all([pay(100), pay(100, "UPI")]);
  assert.equal(both.filter((r) => r.status < 300).length, 1, "paid once only");
  const saved = await env.A.db.model("PharmacyReceipt").findById(sale._id).lean();
  assert.equal(saved.paymentStatus, "Paid");
});

test("editing a bill cannot change its money", async () => {
  const sale = (await post(sell("FLOW", 1))).body;
  await env.A.put(`/api/pharmacy-receipts/${sale._id}`, { totalAmount: 1, items: [], payments: [{ amount: 5 }] }, { role: "Admin" });
  const saved = await env.A.db.model("PharmacyReceipt").findById(sale._id).lean();
  assert.equal(saved.totalAmount, 21);
  assert.equal(saved.items.length, 1);
});

test("stock used inside the hospital is a cost at purchase price", async () => {
  const before = await qty("FLOW");
  const r = await post({ type: "internal-transfors-receipt", items: [{ item_code: "FLOW", quantity: 5, batches: [batch(5)] }], totalAmount: 105, expense: { description: "Internal transfer", category: "pharmacy" } });
  assert.equal(r.status, 201);
  assert.equal(await qty("FLOW"), before - 5);
  const spent = await env.A.db.model("Expense").find({ hospitalId: env.A.h._id, category: "pharmacy" }).lean();
  assert.deepEqual(spent.map((e) => e.amount), [50]);
});

test("a day in the report runs midnight to midnight in India", async () => {
  await post(buy("DAY", 10), env.B);
  const at = ["2026-03-09T18:29:00Z", "2026-03-09T18:31:00Z", "2026-03-10T10:00:00Z", "2026-03-10T18:29:00Z", "2026-03-10T18:31:00Z"];
  for (const t of at) {
    const s = (await post(sell("DAY", 1), env.B)).body;
    await env.B.db.model("PharmacyReceipt").collection.updateOne({ receiptId: s.receiptId, hospitalId: env.B.h._id }, { $set: { createdAt: new Date(t) } });
  }
  const r = await report(env.B, "2026-03-10", "2026-03-10");
  assert.equal(r.sales.bills, 3);
  assert.deepEqual(r.byDay.map((d) => [d.date, d.bills]), [["2026-03-10", 3]]);
  const list = (await env.B.get("/api/pharmacy-receipts?page=1&limit=50&type=pharmacy-sale&startDate=2026-03-10&endDate=2026-03-10", P)).body;
  assert.equal((list.receipts || list.data || list).length, 3);
});

test("every report section adds up to the same net sales", async () => {
  const r = await report();
  const add = (rows, k) => Math.round(rows.reduce((s, x) => s + x[k], 0) * 100) / 100;
  for (const [rows, k] of [[r.byDay, "net"], [r.byMedicine, "net"], [r.byDoctor, "net"], [r.byPayment, "amount"], [r.gst.hsn, "net"], [r.gst.sale, "net"]]) {
    assert.ok(Math.abs(add(rows, k) - r.sales.net) < 0.06, `${k} ${add(rows, k)} vs ${r.sales.net}`);
  }
  const bills = await env.A.db.model("PharmacyReceipt").find({ hospitalId: env.A.h._id }).lean();
  const total = (t) => bills.filter((b) => b.type === t).reduce((s, b) => s + b.totalAmount, 0);
  assert.equal(r.sales.net, total("pharmacy-sale") - total("pharmacy-sale-return"));
});

test("a part-filled ward request stays with its patient", async () => {
  await env.A.post("/api/indent-store", { indentId: "IND-1", patientId: "P1", items: [{ item_code: "FLOW", quantity: 5 }] }, { role: "Nurse" });
  const r = await env.A.put("/api/indent-store/IND-1", { items: [{ item_code: "FLOW", quantity: 2 }], patientId: "P2", hospitalId: env.B.id }, P);
  assert.equal(r.body.items[0].quantity, 2);
  assert.equal(r.body.active, true);
  assert.equal(r.body.patientId, "P1");
  assert.equal(String(r.body.hospitalId), env.A.id);
});

test("a medicine that is not in the master list can be added by hand", async () => {
  const med = { medicineId: "", item_code: "CEF-ALK-1", generic_name: "Cefixime 200mg", description: "Taxim-O 200", pack: "10 tablets", manufacturer: "Alkem", type: "Tablet", batches: [] };
  assert.equal((await env.A.post("/api/pharmacy", med, P)).status, 201);
  assert.equal((await env.A.post("/api/pharmacy", med, P)).status, 400, "same code twice");
  assert.equal((await post(buy("CEF-ALK-1", 2))).status, 201);
  assert.equal(await qty("CEF-ALK-1"), 20);
});

test("bills get running GST numbers, one series per kind of bill", async () => {
  const { financialYear } = require("../../utils/pharmacyBillNo");
  assert.equal(financialYear(new Date("2027-03-31T12:00:00Z")), "2627");
  assert.equal(financialYear(new Date("2027-03-31T19:00:00Z")), "2728", "1 April in India");
  assert.equal(financialYear(new Date("2100-02-01T12:00:00Z")), "9900");
  await post(buy("NUM", 50));
  const num = (r) => Number(r.body.receiptId.split("-").pop());
  const first = await post(sell("NUM", 1));
  assert.match(first.body.receiptId, new RegExp(`^PH-${financialYear()}-\\d{5}$`));
  assert.ok(first.body.receiptId.length <= 16);
  // fifteen counters billing at once: no repeats, no gaps
  const many = await Promise.all(Array.from({ length: 15 }, () => post(sell("NUM", 1))));
  assert.deepEqual(many.filter((r) => r.status !== 201).map((r) => r.body.message), []);
  assert.deepEqual(many.map(num).sort((a, b) => a - b), Array.from({ length: 15 }, (_, i) => num(first) + 1 + i));
  // refused and repeated bills use up no number
  assert.equal((await post(sell("NUM", 99999))).status, 409);
  const twice = sell("NUM", 1, { receiptId: "same-request" });
  const pair = await Promise.all([post(twice), post(twice)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  const next = await post(sell("NUM", 1));
  assert.equal(num(next), num(first) + 17);
  assert.equal(await qty("NUM"), 500 - 18);
  // the return points at the number and has its own series
  const back = await post(giveBack("NUM", 1, next.body.receiptId));
  assert.match(back.body.receiptId, /^PHR-\d{4}-\d{5}$/);
  assert.ok(back.body.receiptId.length <= 16);
  const found = await env.A.get(`/api/pharmacy-receipts/${encodeURIComponent(next.body.receiptId)}`, P);
  assert.equal(found.body._id, next.body._id);
});
