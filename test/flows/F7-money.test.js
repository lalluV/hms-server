// F7: commission settlement and expense edit. Asserts CORRECT behaviour; a failure shows the finding in its name.
require("./guard");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const FE = path.resolve(__dirname, "../../../hms/src");
// load the real frontend functions (plain JS, exports stripped)
const load = (f, names) => new Function("localStorage", fs.readFileSync(path.join(FE, f), "utf8").replace(/^import .*$/gm, "").replace(/export /g, "") + `\nreturn {${names}}`);
const { boot } = require("./harness"); let S, A;
test.before(async () => { S = await boot(); A = S.A; }); test.after(() => S.stop());

test("F7-001 a commission marked paid stays paid after the list is reloaded", async () => {
  const M = (n) => A.db.model(n), hid = A.h._id;
  const p = await M("Patient").collection.insertOne({ hospitalId: hid, UMRNo: "UMR-F7", name: "Synthetic" });
  await M("Prescription").collection.insertOne({ hospitalId: hid, patientId: p.insertedId, prescriptionId: "V-F7", date: "2026-01-01", commissionEarnerType: "PRO", commissionEarnerId: "E-F7", commissionEarnerName: "E", commissionRates: { pharmacy: 0.1, lab: 0.1 } });
  await M("PharmacyReceipt").collection.insertOne({ hospitalId: hid, receiptId: "R-F7", visitId: "V-F7", prescriptionId: "V-F7", patientId: "UMR-F7", type: "pharmacy-sale", baseTotalAmount: 1000, totalAmount: 1000, items: [], createdAt: new Date(), paymentStatus: "Paid" });
  const g = async () => (await A.get("/api/commissions")).body.filter((c) => c.commissionEarnerId === "E-F7");
  const a = await g(); assert.ok(a.length, "setup: commission exists");
  // Paid on the server, so every computer sees it, not only the one that paid.
  const paid = await A.post("/api/commissions/payouts", { earnerType: "PRO", earnerId: "E-F7", ids: a.map((c) => c.commissionId), amount: 100, method: "cash" });
  assert.equal(paid.status, 201);
  const b = await g(); assert.ok(b.length);
  S.log("001", a[0].commissionId, b[0].commissionId, b[0].status);
  assert.ok(b.every((c) => c.status === "Settled"));
});
test("F7-003 an existing expense can be edited from the expenses list", async () => {
  const x = load("Pages/Expenses/setExpenses.js", "buildExpensePayload")({});
  const user = { name: "Admin A", type: "Admin" };
  const e = (await A.post("/api/expenses", { category: "Rent", amount: 100, description: "d", modifiedBy: [{ user: "Admin A", type: "Admin", modifiedTime: "t" }] })).body;
  const row = { ...e, modifiedBy: e.modifiedBy.map((i) => i?.user).join(", ") }; // ExpensesList.jsx:72
  const r = await A.put("/api/expenses/" + e._id, x.buildExpensePayload({ category: "Rent", amount: 200, description: "d" }, user, row));
  S.log("003", r.status, JSON.stringify(r.body).slice(0, 250)); assert.equal(r.status, 200);
  assert.equal(r.body.modifiedBy.length, 2);
});
