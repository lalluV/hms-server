// Fix check: a bill cannot be returned more than was on it (E2E-013, E2E-032)
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");

let env;
test.before(async () => { env = await boot(); });
test.after(async () => { await env.stop(); });

const item = (qty) => ({ item_code: "MED.1", quantity: qty, batches: [{ batch_no: "B1", quantity: qty }] });
const sale = (id) => ({ receiptId: id, type: "pharmacy-sale", items: [item(3)], totalAmount: 30 });
const ret = (id, of, qty) => ({ receiptId: id, type: "pharmacy-sale-return", originalReceiptId: of, items: [item(qty)] });
const post = (body) => env.A.post("/api/pharmacy-receipts", body, { role: "Pharmacist" });

test("pharmacy sale return is limited to what was sold", async () => {
  assert.equal((await post(sale("S1"))).status, 201);
  assert.equal((await post(ret("R1", "S1", 2))).status, 201);
  const over = await post(ret("R2", "S1", 2));
  assert.equal(over.status, 409);
  assert.match(over.body.message, /only 1 left/);
  assert.equal((await post(ret("R3", "S1", 1))).status, 201);
  assert.equal((await post(ret("R4", "S1", 1))).status, 409);
});

test("two simultaneous returns: only one passes", async () => {
  await post(sale("S2"));
  const both = await Promise.all([post(ret("R5", "S2", 3)), post(ret("R6", "S2", 3))]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
});

test("a return without an original bill, or for another hospital, is refused", async () => {
  assert.equal((await post(ret("R7", undefined, 1))).status, 400);
  await post(sale("S3"));
  const other = await env.B.post("/api/pharmacy-receipts", ret("R8", "S3", 1), { role: "Pharmacist" });
  assert.equal(other.status, 404);
});

test("purchase returns (pharmacy and lab) are limited to what was bought", async () => {
  for (const [url, kind] of [["/api/pharmacy-receipts", "pharmacy"], ["/api/diagnostics-receipts", "lab"]]) {
    const items = (q) => [{ itemId: "I1", batchNo: "B.1", totalQty: q, name: "Reagent" }];
    const send = (body) => env.A.post(url, body, { role: "Admin" });
    const bought = await send({ receiptId: `${kind}-P1`, type: `${kind}-purchase`, items: items(10), totalAmount: 100 });
    assert.equal(bought.status, 201, JSON.stringify(bought.body));
    const back = (id) => send({ receiptId: id, type: `${kind}-purchase-return`, originalReceiptId: `${kind}-P1`, items: items(10) });
    assert.equal((await back(`${kind}-PR1`)).status, 201);
    assert.equal((await back(`${kind}-PR2`)).status, 409);
  }
});

test("a lab test cannot be refunded twice", async () => {
  const items = [{ _id: "t1", name: "CBC", price: 100 }];
  const send = (body) => env.A.post("/api/diagnostics-receipts", body, { role: "Admin" });
  assert.equal((await send({ receiptId: "LS1", type: "lab-sale", items })).status, 201);
  const back = (id) => send({ receiptId: id, type: "lab-sale-return", originalReceiptId: "LS1", items });
  assert.equal((await back("LR1")).status, 201);
  assert.equal((await back("LR2")).status, 409);
});
