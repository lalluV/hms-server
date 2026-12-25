// Stock follows the bill: each branch sells, returns and corrects only its own
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, main, east, n = 0;
const PH = "/api/pharmacy-receipts", LB = "/api/diagnostics-receipts";
const at = (branch, role = "Pharmacist") => ({ role, headers: { "x-branch-id": branch ? String(branch._id) : "all" } });
const batch = (q) => ({ batch_no: "B1", quantity: q, mrp: 21, bill_amount: q * 21, gst_rate: 5, purchase_price: 10, pack_size: 1 });
const buy = (code, packs) => ({ type: "pharmacy-purchase", moveStock: true, requestId: `b${++n}`, paymentStatus: "Due", paymentType: "Credit", totalAmount: packs * 105, due: String(packs * 105),
  vendorData: { vendorName: "Synthetic Supplier", invoiceNo: `BI-${n}` },
  items: [{ itemId: code, itemDesc: code, hsnCode: "3004", batchNo: "B1", expiryDate: "2031-01-31", quantityApproved: packs, freeItems: 0, packSize: 10, totalQty: packs * 10, unitRate: 100, unitMRP: 210, discount: 0, purcTax: "ex", cgst: 2.5, sgst: 2.5, igst: 0, purcAmt: packs * 105 }] });
const sell = (code, q, o = {}) => ({ type: "pharmacy-sale", moveStock: true, requestId: `s${++n}`, items: [{ item_code: code, description: code, quantity: q, batches: [batch(q)] }], totalAmount: q * 21, discount: 0, paymentStatus: "Paid", paymentType: "cash", ...o });
const left = async (code, branch) => {
  const own = branch.isDefault ? { $in: [branch._id, null] } : branch._id;
  const item = await A.db.model("PharmacyInventory").findOne({ hospitalId: A.h._id, item_code: code, branchId: own }).lean();
  return item ? item.batches.reduce((s, b) => s + b.quantity, 0) : null;
};
test.before(async () => {
  env = await boot(); A = env.A;
  await A.get("/api/branches", { role: "SuperAdmin" });
  assert.equal((await A.hmsAdmin("POST", "/api/branches", { name: "East", code: "EAST" })).status, 201);
  const all = await A.db.model("Branch").find({ hospitalId: A.h._id }).lean();
  main = all.find((b) => b.isDefault); east = all.find((b) => !b.isDefault);
});
test.after(async () => { await env.stop(); });

test("each branch buys, sells and looks up its own stock of the same medicine", async () => {
  assert.equal((await A.post(PH, buy("PARA", 5), at(east))).status, 201);
  assert.equal((await A.post(PH, buy("PARA", 2), at(main))).status, 201);
  assert.equal((await A.post(PH, sell("PARA", 8), at(east))).status, 201);
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [20, 42]);
  assert.equal((await A.get("/api/pharmacy/PARA", at(east))).body.batches[0].quantity, 42);
  assert.equal((await A.get("/api/pharmacy/PARA", at(main))).body.batches[0].quantity, 20);
  assert.equal((await A.post("/api/pharmacy/deduct", { items: [{ item_code: "PARA", batches: [{ batch_no: "B1", quantity: 2 }] }] }, at(east))).status, 200);
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [20, 40]);
});

test("on all branches nothing can be entered: a branch is chosen first", async () => {
  for (const role of ["Pharmacist", "Admin"]) {
    const sale = await A.post(PH, sell("PARA", 5), at(null, role));
    assert.deepEqual([sale.status, sale.body.code], [409, "CHOOSE_BRANCH"], role);
  }
  const fix = await A.post("/api/adjustments", { moveStock: true, items: [{ item_code: "PARA", batch_no: "B1", type: "Deduction", quantities: 3 }] }, at(null));
  assert.equal(fix.body.code, "CHOOSE_BRANCH");
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [20, 40]);
  await A.post(PH, buy("ONLYEAST", 1), at(east));
  assert.equal((await A.post(PH, sell("ONLYEAST", 1), at(main))).status, 404);
  assert.equal(await left("ONLYEAST", east), 10);
  assert.equal((await A.get("/api/pharmacy/ONLYEAST", at(main))).status, 404);
  assert.equal((await A.get("/api/pharmacy/ONLYEAST", at(null, "Admin"))).status, 200, "it can still be looked at");
});

test("a return is taken only by the branch that sold it", async () => {
  const sale = (await A.post(PH, sell("PARA", 6), at(east))).body;
  const back = (branch) => A.post(PH, { ...sell("PARA", 2), type: "pharmacy-sale-return", originalReceiptId: sale.receiptId, refundAmount: 42 }, at(branch));
  const refused = await back(main);
  assert.ok(refused.status >= 400, JSON.stringify(refused.body));
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [20, 34]);
  const done = await back(east);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(String(done.body.branchId), String(east._id), "the refund is in that branch's books");
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [20, 36]);
});

test("a stock correction changes only the chosen branch", async () => {
  const fix = await A.post("/api/adjustments", { moveStock: true, items: [{ item_code: "PARA", batch_no: "B1", type: "Deduction", quantities: 3 }] }, at(main));
  assert.equal(fix.status, 201, JSON.stringify(fix.body));
  assert.deepEqual([await left("PARA", main), await left("PARA", east)], [17, 36]);
  assert.equal((await A.get("/api/adjustments", at(main))).body.length, 1);
  assert.equal((await A.get("/api/adjustments", at(east))).body.length, 0);
});

test("a finished test uses the reagents of the branch that billed it", async () => {
  const Stock = A.db.model("LabInventory");
  const tube = (branchId) => Stock.create({ hospitalId: A.h._id, branchId, item_code: "TUBE", name: "Tube", active: true, batches: [{ batch_no: "T1", quantity: 10, pack_size: 1, purchase_price: 5, expiry_date: "2031-01-31" }] });
  await tube(main._id); await tube(east._id);
  await A.db.model("Diagnostic").create({ hospitalId: A.h._id, code: "HB1", name: "Hb", deptname: "Hematology", price: 100, reagents: [{ item_code: "TUBE", name: "Tube", quantity: 1 }] });
  const sale = await A.post(LB, { requestId: "br-lab", type: "lab-sale", patientId: "U1", patientName: "Syn", items: [{ code: "HB1", name: "Hb", deptname: "Hematology", price: 100, parameters: [{ id: "hb", name: "Hb" }] }], baseTotalAmount: 100, totalAmount: 100, discount: 0, paymentStatus: "Paid", paymentType: "cash", overallStatus: "pending" }, at(east, "Receptionist"));
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const done = await A.put(`${LB}/${sale.body._id}`, { items: sale.body.items.map((i) => ({ ...i, parameters: i.parameters.map((p) => ({ ...p, result: "13" })) })) }, at(east, "LabTechnician"));
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const count = async (b) => (await Stock.findOne({ item_code: "TUBE", branchId: b._id }).lean()).batches[0].quantity;
  assert.deepEqual([await count(main), await count(east)], [10, 9]);
});
