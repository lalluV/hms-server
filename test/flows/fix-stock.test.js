// Fix check: a sale changes only the billed batches (B2-028)
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env;
test.before(async () => { env = await boot(); });
test.after(async () => { await env.stop(); });

const batches = [{ batch_no: "EARLY", quantity: 20, expiry_date: "2030-01-01" }, { batch_no: "LATE", quantity: 500, expiry_date: "2031-01-01" }, { batch_no: "EXPIRED", quantity: 7, expiry_date: "2020-01-01" }];
const stock = async (code) => (await env.A.get(`/api/pharmacy/${code}`)).body.batches.map((b) => `${b.batch_no}:${b.quantity}`);
const sell = (items, role = "Pharmacist") => env.A.post("/api/pharmacy/deduct", { items }, { role });
const line = (code, batch_no, quantity) => ({ item_code: code, batches: [{ batch_no, quantity }] });

test("selling one unit keeps every other batch", async () => {
  await env.A.post("/api/pharmacy", { item_code: "MULTI", batches });
  assert.equal((await sell([line("MULTI", "EARLY", 1)])).status, 200);
  assert.deepEqual(await stock("MULTI"), ["EARLY:19", "LATE:500", "EXPIRED:7"]);
});

test("short or expired stock is refused and nothing changes", async () => {
  await env.A.post("/api/pharmacy", { item_code: "SHORT", batches });
  assert.equal((await sell([line("SHORT", "EARLY", 21)])).status, 409);
  assert.equal((await sell([line("SHORT", "EXPIRED", 1)])).status, 409);
  assert.equal((await sell([line("SHORT", "EARLY", 5), line("MULTI", "LATE", 9999)])).status, 409);
  assert.deepEqual(await stock("SHORT"), ["EARLY:20", "LATE:500", "EXPIRED:7"]);
});

test("simultaneous sales cannot oversell", async () => {
  await env.A.post("/api/pharmacy", { item_code: "RACE", batches: [{ batch_no: "B", quantity: 5, expiry_date: "2030-01-01" }] });
  const results = await Promise.all([sell([line("RACE", "B", 3)]), sell([line("RACE", "B", 3)])]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(await stock("RACE"), ["B:2"]);
});

test("another hospital cannot touch the stock", async () => {
  const other = await env.B.post("/api/pharmacy/deduct", { items: [line("MULTI", "LATE", 1)] }, { role: "Pharmacist" });
  assert.equal(other.status, 404);
});
