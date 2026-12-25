// Fix check: a receipt save based on an old read is refused (F5-002)
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env;
test.before(async () => { env = await boot(); });
test.after(async () => { await env.stop(); });

test("stale expectedUpdatedAt gets 409", async () => {
  const made = await env.A.post("/api/diagnostics-receipts", { receiptId: "LS-1", type: "lab-sale", patientId: "U1", patientName: "S", items: [{ name: "CBC", code: "CBC", parameters: [{ name: "Hb", result: "" }] }] });
  const url = `/api/diagnostics-receipts/${made.body._id}`;
  const read = made.body.updatedAt;
  const first = await env.A.put(url, { lastModifiedBy: "a", expectedUpdatedAt: read });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await env.A.put(url, { lastModifiedBy: "b", expectedUpdatedAt: read })).status, 409);
  assert.equal((await env.A.put(url, { expectedUpdatedAt: first.body.updatedAt })).status, 200);
});
