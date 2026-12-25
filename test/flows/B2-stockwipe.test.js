// Sales are taken out of stock on the server; the screen no longer sends whole batch lists.
require("./guard");
const test = require("node:test"), assert = require("node:assert/strict");
const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());
const batches = [{ batch_no: "EARLY", quantity: 20, expiry_date: "2030-01-01" }, { batch_no: "LATE", quantity: 500, expiry_date: "2031-01-01" }, { batch_no: "EXPIRED", quantity: 7, expiry_date: "2020-01-01" }];
test("B2-028 selling 1 unit keeps every other batch", async () => {
  await S.A.post("/api/pharmacy", { item_code: "MULTI", batches });
  const r = await S.A.post("/api/pharmacy/deduct", { items: [{ item_code: "MULTI", batches: [{ batch_no: "EARLY", quantity: 1 }] }] }, { role: "Pharmacist" }); assert.equal(r.status, 200);
  const after = (await S.A.get("/api/pharmacy/MULTI")).body.batches; S.log("028", after.map((b) => b.batch_no + ":" + b.quantity));
  assert.deepEqual(after.map((b) => b.quantity).sort((x, y) => x - y), [7, 19, 500]);
});
test("B2-028 a failed stock read must not erase stock", async () => {
  await S.A.post("/api/pharmacy", { item_code: "READFAIL", batches });
  const sold = await S.A.post("/api/pharmacy/deduct", { items: [{ item_code: "READFAIL", batches: [] }] }); const put = await S.A.put("/api/pharmacy/READFAIL", { batches: [] });
  const left = (await S.A.get("/api/pharmacy/READFAIL")).body.batches; S.log("028b", sold.status, put.status, left.length); assert.equal(left.length, 3);
});
