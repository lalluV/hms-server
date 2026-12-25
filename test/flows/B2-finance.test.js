// B2 finance audit. Asserts CORRECT behaviour: a failing test demonstrates the finding in its name.
require("./guard");
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path");
process.env.TZ = "UTC"; // typical cloud server timezone
const SRV = path.resolve(__dirname, "../..");
const wa = require(path.join(SRV, "utils/whatsappCloud"));
const sent = []; wa.sendDailyDigestWhatsApp = async (p) => { sent.push(p); return { stub: true }; };
const { boot } = require("./harness");
let S, A, B, hid; const M = (n, T = A) => T.db.model(n);
test.before(async () => { S = await boot(); A = S.A; B = S.B; hid = A.h._id; }); test.after(() => S.stop());
const ist = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString();
const item = async (code, qty, extra = {}, o) => (await A.post("/api/pharmacy", { item_code: code, generic_name: code, batches: [{ batch_no: "B1", quantity: qty, mrp: 10, expiry_date: "2030-01-01" }], ...extra }, o)).body;
const sale = (id, o = {}) => ({ receiptId: id, type: "pharmacy-sale", items: [], totalAmount: 100, paymentStatus: "Paid", patientId: "UMR-T", ...o });

test("B2-001 public lab report must not use another hospital's stamp/signature", async () => {
  const { createLabReportToken } = require(path.join(SRV, "utils/labReportToken"));
  const base = { hospitalId: B.h._id, isActive: true, createdAt: new Date() };
  await M("Stamp", B).collection.insertMany([{ ...base, name: "B-HOSP-STAMP", category: "hospital", imageUrl: "https://example.test/b-hosp.png" }, { ...base, name: "B-LAB-STAMP", department: "Laboratory", category: "department", imageUrl: "https://example.test/b-lab.png" }]);
  await M("Staff", B).updateOne({ _id: B.staff.LabTechnician._id }, { signatureUrl: "https://example.test/b-sign.png" });
  const r = await A.post("/api/diagnostics-receipts", { receiptId: "PUB-1", type: "lab-sale", patientId: "U1", patientName: "Synthetic", items: [{ name: "CBC", code: "CBC", parameters: [{ name: "Hb", result: "12" }] }] });
  const p = await fetch(S.base + "/api/diagnostics-receipts/public/" + createLabReportToken({ hospitalId: A.id, receiptId: r.body._id })); const j = await p.json();
  S.log("001", p.status, JSON.stringify({ d: j.departmentStamp, h: j.hospitalStamp, s: j.signatureUrl, n: j.signerName }));
  assert.equal(p.status, 200); assert.ok(!/example\.test\/b-|LabTechnician hosp-b/.test(JSON.stringify(j)));
});
// Sales now go through /deduct, which subtracts on the server.
test("B2-002 two sales computed from the same stock read must both be deducted", async () => {
  await item("MED-RACE", 10); const g = () => A.get("/api/pharmacy/MED-RACE");
  await g();
  const sell = (n) => A.post("/api/pharmacy/deduct", { items: [{ item_code: "MED-RACE", batches: [{ batch_no: "B1", quantity: n }] }] }, { role: "Pharmacist" });
  const r = await Promise.all([sell(2), sell(3)]); const q = (await g()).body.batches[0].quantity; S.log("002", r.map((a) => a.status), q);
  assert.equal(q, 5);
});
test("B2-003 server must reject negative stock", async () => {
  await item("MED-NEG", 1); const r = await A.put("/api/pharmacy/MED-NEG", { batches: [{ batch_no: "B1", quantity: -9 }] }); S.log("003", r.status, r.body.batches); assert.equal(r.status, 400);
});
test("B2-003 server must reject a bill whose total disagrees with items / expired / oversold", async () => {
  await item("MED-EXP", 1); const r = await A.post("/api/pharmacy-receipts", sale("BAD-1", { totalAmount: -500, discount: 99999, items: [{ item_code: "MED-EXP", quantity: 50, batches: [{ batch_no: "B1", quantity: 50, expiry_date: "2001-01-01", bill_amount: 500 }] }] }));
  S.log("003b", r.status, r.body.totalAmount); assert.equal(r.status, 400);
});
test("B2-004 same pharmacy receipt submitted twice must create one bill", async () => {
  const r = await Promise.all([1, 2].map(() => A.post("/api/pharmacy-receipts", sale("DUP-1")))); const n = await M("PharmacyReceipt").countDocuments({ receiptId: "DUP-1" }); S.log("004", r.map((x) => x.status), n); assert.equal(n, 1);
});
test("B2-004 same advance submitted twice must create one receipt", async () => {
  const b = { receiptId: "ADV-D", patientId: "U1", advanceAmount: 5000 }; await Promise.all([1, 2].map(() => A.post("/api/advance-receipts", b))); assert.equal(await M("AdvanceReceipt").countDocuments({ receiptId: "ADV-D" }), 1);
});
test("B2-005 refund larger than the bill and repeat refund must be rejected", async () => {
  await A.post("/api/diagnostics-receipts", { receiptId: "LAB-R", type: "lab-sale", items: [{ name: "X", price: 500 }], totalAmount: 500 });
  const f = (n) => A.post("/api/diagnostics-receipts", { receiptId: "RTRN-" + n, type: "lab-sale-return", originalReceiptId: "LAB-R", items: [{ name: "X", price: 5000 }], totalAmount: 5000, refundAmount: 5000 });
  const r = [await f(1), await f(2)]; S.log("005", r.map((x) => x.status)); assert.ok(r.every((x) => x.status >= 400));
});
test("B2-006 two technicians saving different tests on one bill must keep both results", async () => {
  const c = (await A.post("/api/diagnostics-receipts", { receiptId: "LAB-L", type: "lab-sale", items: [{ name: "A", code: "A" }, { name: "B", code: "B" }] })).body;
  const u = `/api/diagnostics-receipts/${c._id}`; const [x, y] = [(await A.get(u)).body, (await A.get(u)).body];
  const set = (d, k) => ({ items: d.items.map((i) => (i.code === k ? { ...i, textReport: "RESULT " + k } : i)) });
  await A.put(u, set(x, "A")); await A.put(u, set(y, "B")); const out = (await A.get(u)).body.items.map((i) => i.textReport || null); S.log("006", out);
  assert.deepEqual(out, ["RESULT A", "RESULT B"]);
});
test("B2-007 hospital B must be able to bill with a receiptId already used by hospital A", async () => {
  await A.post("/api/diagnostics-receipts", { receiptId: "RCPT-SAME", items: [] }); const r = await B.post("/api/diagnostics-receipts", { receiptId: "RCPT-SAME", items: [] }); S.log("007", r.status, r.body.message); assert.equal(r.status, 201);
});
test("B2-008 pharmacy receipt can be read/edited/deleted by id", async () => {
  const c = (await A.post("/api/pharmacy-receipts", sale("BYID"))).body; const out = {};
  for (const id of [c._id, "BYID"]) out[id === "BYID" ? "no" : "oid"] = [await A.get("/api/pharmacy-receipts/" + id), await A.put("/api/pharmacy-receipts/" + id, { discount: 1 }), await A.del("/api/pharmacy-receipts/" + id)].map((r) => [r.status, r.body.message]);
  S.log("008", JSON.stringify(out)); assert.equal(out.oid[0][0], 200);
});
test("B2-009 advance receipt can be read/corrected by id and filtered by date", async () => {
  const c = (await A.post("/api/advance-receipts", { receiptId: "ADV-1", patientId: "U9", advanceAmount: 100 })).body; const u = "/api/advance-receipts/";
  const s = [(await A.get(u + c._id)).status, (await A.put(u + c._id, { advanceAmount: 90 })).status, (await A.del(u + c._id)).status];
  const d = await A.get(u + "?startDate=2000-01-01&endDate=2100-01-01"); S.log("009", s, d.body.pagination); assert.ok(d.body.pagination.totalItems > 0); assert.equal(s[0], 200);
});
test("B2-010 literal sub-routes are not shadowed by /:id", async () => {
  const o = {}; for (const p of ["pharmacy-receipts/date-range", "indent-store/date-range", "advance-receipts/date-range", "holidays/date-range", "shifts/date-range", "pharmacy/low-stock"]) o[p] = (await A.get(`/api/${p}?startDate=2000-01-01&endDate=2100-01-01`)).status;
  S.log("010", o); assert.ok(Object.values(o).every((x) => x === 200));
});
test("B2-011 status/quantity updates that report 200 are stored", async () => {
  const c = (await A.post("/api/pharmacy-receipts", sale("ST"))).body; const i = await item("MED-Q", 4);
  const s = await A.patch(`/api/pharmacy-receipts/${c._id}/status`, { status: "Cancelled" }), q = await A.put(`/api/pharmacy/${i._id}/quantity`, { quantity: 99 }); S.log("011", s.status, s.body.status, q.status, q.body.quantity, q.body.batches);
  assert.equal(s.body.status, "Cancelled"); assert.equal(q.body.quantity, 99);
});
test("B2-012 nurse/PRO must not reach finance writes and dashboard", async () => {
  const c = (await A.post("/api/diagnostics-receipts", { receiptId: "ROLE", items: [{ name: "x", price: 900 }], totalAmount: 900, paymentStatus: "Paid" })).body, u = "/api/diagnostics-receipts/" + c._id, o = { role: "Nurse" };
  const s = [(await A.put(u, { totalAmount: 1 }, o)).status, (await A.del(u, o)).status, (await A.get("/api/dashboard/statistics", o)).status, (await A.put("/api/dashboard/daily-digest/settings", { recipients: [{ phone: "9111111111" }] }, o)).status, (await A.post("/api/dashboard/daily-digest/send-now", { overridePhone: "9222222222" }, o)).status, (await A.post("/api/expenses", { category: "x", amount: -50000 }, o)).status];
  await M("Expense").deleteMany({}); S.log("012", s, "digest sent to", sent.map((x) => x.phone)); assert.ok(s.every((x) => x === 403 || x === 400));
});
test("B2-013 branch sale by item_code must change that branch's stock", async () => {
  const b = await A.hmsAdmin("POST", "/api/branches", { name: "Two", code: "TWO" }); const id = b.body._id || b.body.branch?._id || b.body.data?._id; const h = { headers: { "x-branch-id": id } };
  // With two branches the one worked in is always named: from here on that is Main unless a test says otherwise.
  const main = { "x-branch-id": String((await M("Branch").findOne({ hospitalId: hid, isDefault: true }).lean())._id) }; const inMain = (o = {}) => ({ ...o, headers: { ...main, ...o.headers } }); const all = A;
  A = { ...all, get: (u, o) => all.get(u, inMain(o)), post: (u, body, o) => all.post(u, body, inMain(o)), put: (u, body, o) => all.put(u, body, inMain(o)), del: (u, o) => all.del(u, inMain(o)) };
  const m = await item("MED-BR", 10), t = await item("MED-BR", 50, {}, h); const g = await A.get("/api/pharmacy/MED-BR", h); const r = await A.put("/api/pharmacy/MED-BR", { batches: [{ batch_no: "B1", quantity: 49 }] }, h);
  const q = async (x) => (await M("PharmacyInventory").findById(x._id).lean())?.batches[0].quantity; const z = [await q(m), await q(t)]; S.log("013", b.status, id, g.body.batches, r.status, "main/branch", z); assert.deepEqual(z, [10, 49]);
});
test("B2-014 dashboard lab revenue equals net billed, and zero after a full refund", async () => {
  const { computeDashboardStatistics: f } = require(path.join(SRV, "services/dashboardStats")); const C = S.C, h = C.h._id, D = M("DiagnosticsReceipt", C);
  const at = new Date("2026-03-10T18:45:00Z"); // 00:15 IST on 11 March
  await M("PharmacyReceipt", C).collection.insertMany([{ hospitalId: h, type: "pharmacy-sale", totalAmount: 900, createdAt: at }, { hospitalId: h, type: "pharmacy-sale-return", totalAmount: 100, createdAt: at }, { hospitalId: h, type: "pharmacy-sale", totalAmount: 7, createdAt: new Date("2026-03-10T18:29:00Z") }]);
  await M("Expense", C).collection.insertOne({ hospitalId: h, amount: 50, createdAt: at });
  await D.collection.insertOne({ hospitalId: h, receiptId: "d1", type: "lab-sale", totalAmount: 800, discount: 200, items: [{ price: 600 }, { price: 400 }], createdAt: at });
  const s1 = await f(C.db, C.id, "today", "2026-03-11"); S.log("014 pharmacy", s1.pharmacyRevenue, "exp", s1.totalExpenses, "lab", s1.labRevenue);
  assert.equal(s1.pharmacyRevenue, 800); assert.equal(s1.totalExpenses, 50);
  await D.collection.insertOne({ hospitalId: h, receiptId: "d2", type: "lab-sale-return", totalAmount: 800, items: [{ price: 480 }, { price: 320 }], createdAt: at });
  const s2 = await f(C.db, C.id, "today", "2026-03-11"); S.log("014 lab after refund", s2.labRevenue); assert.equal(s1.labRevenue, 800); assert.equal(s2.labRevenue, 0);
});
test("B2-015 transfer day is charged to one ward only", async () => {
  const { calculateWardChargesWithDailyInsurance: w } = require(path.join(SRV, "utils/insuranceCalculation"));
  const r = w({ active: false, dischargeDate: "2026-03-05", transfers: [{ transferDate: "2026-03-01", price: 1000 }, { transferDate: "2026-03-03", price: 3000 }] }, {}); S.log("015", r.totalWardCharges, r.dailyBreakdown.map((d) => d.date + ":" + d.dailyCharge)); assert.equal(new Set(r.dailyBreakdown.map((d) => d.date)).size, r.dailyBreakdown.length);
});
const com = async (T, earner, rates, receipts) => {
  const p = await M("Patient", T).collection.insertOne({ hospitalId: T.h._id, UMRNo: "U" + earner, name: "Syn", active: true });
  const ids = [...new Set(receipts.map((r) => r.v))];
  await M("Prescription", T).collection.insertMany(ids.map((v) => ({ hospitalId: T.h._id, patientId: p.insertedId, prescriptionId: v, date: "2026-01-01", commissionEarnerType: "PRO", commissionEarnerId: earner, commissionEarnerName: earner, commissionRates: rates })));
  for (const { v, m = "PharmacyReceipt", ...r } of receipts) await M(m, T).collection.insertOne({ hospitalId: T.h._id, patientId: "U" + earner, prescriptionId: v, createdAt: new Date(), receiptId: "c" + Math.random(), ...r });
  return (await T.get("/api/commissions")).body.filter((c) => c.commissionEarnerId === earner);
};
test("B2-016 discount is subtracted once from commission base", async () => {
  const c = await com(B, "E1", { pharmacy: 0.1, lab: 0.1 }, [{ v: "V1", type: "pharmacy-sale", baseTotalAmount: 1000, discount: 100, totalAmount: 900 }]); S.log("016", c[0]?.finalAmount, c[0]?.commissionAmount); assert.equal(c[0].commissionAmount, 90);
});
test("B2-017 a refunded lab bill earns no commission", async () => {
  const c = await com(B, "E2", { pharmacy: 0.1, lab: 0.1 }, [{ v: "V2", m: "DiagnosticsReceipt", type: "lab-sale", totalAmount: 500, items: [{ price: 500 }] }, { v: "V2", m: "DiagnosticsReceipt", type: "lab-sale-return", totalAmount: 500, items: [{ price: 500 }] }]); S.log("017", c.map((x) => x.commissionAmount)); assert.equal(c.reduce((s, x) => s + x.commissionAmount, 0), 0);
});
test("B2-018 PRO bonus is paid once on the excess over the threshold", async () => {
  await B.put("/api/commissions/pro-rules", { threshold: 1000, bonusPercentage: 10 });
  const rows = Array.from({ length: 5 }, (_, i) => ({ v: "P" + i, type: "pharmacy-sale", totalAmount: 300 })); rows.push({ v: "OLD", type: "pharmacy-sale", totalAmount: 400, createdAt: new Date("2025-01-10") });
  const c = await com(B, "E3", {}, rows); const t = c.reduce((s, x) => s + x.proBonusAmount, 0); S.log("018 expected 50 got", t, c.map((x) => x.proBonusAmount)); assert.equal(t, 50);
});
test("B2-019 digest scheduled at the current IST minute fires on a UTC server", async () => {
  const H = S.Hospital, t = ist().slice(11, 16); await H.updateOne({ _id: hid }, { $set: { phone: "9333333333", "settings.dailyDigest": { enabled: true, scheduledTime: t, recipients: [] } } });
  const si = global.setInterval; let tick; global.setInterval = (fn) => { tick = fn; return { unref() {} }; }; require(path.join(SRV, "services/digestScheduler")).startDigestScheduler(); global.setInterval = si;
  await tick(); const h = await H.findById(hid).lean(); S.log("019 ist", t, "server", new Date().toString().slice(16, 33), "claimed", h.settings.dailyDigest.claimedDate); assert.ok(h.settings.dailyDigest.claimedDate);
});
test("control: digest fires when scheduledTime equals the hospital's clock", async () => {
  const H = S.Hospital; await H.updateOne({ _id: hid }, { $set: { "settings.dailyDigest.scheduledTime": ist().slice(11, 16) }, $unset: { "settings.dailyDigest.claimedDate": 1, "settings.dailyDigest.lastSentDate": 1 } });
  const si = global.setInterval; let tick; global.setInterval = (fn) => { tick = fn; return { unref() {} }; }; require(path.join(SRV, "services/digestScheduler")).startDigestScheduler(); global.setInterval = si;
  await tick(); assert.ok((await H.findById(hid).lean()).settings.dailyDigest.claimedDate);
});
test("B2-020 an expired trial loses access", () => { const { isSubscriptionAccessAllowed: f } = require(path.join(SRV, "services/entitlementsService")); assert.equal(f({ subscriptionStatus: "trialing", subscriptionExpiry: "2020-01-01" }), false); });
test("B2-021 staff cannot approve their own leave", async () => {
  const l = (await A.post("/api/leaves", { employeeName: "Nurse hosp-a", leaveType: "CL", from: "2026-01-01", to: "2026-01-02" }, { role: "Nurse" })).body; const r = await A.put("/api/leaves/" + l._id, { status: "Approved" }, { role: "Nurse" }); S.log("021", r.status, r.body.status); assert.equal(r.status, 403);
});
test("B2-022 searching a medicine name with a bracket works", async () => {
  await item("DOLO (650", 5); const r = await A.get("/api/pharmacy/search?q=" + encodeURIComponent("DOLO (6")), p = await A.get("/api/pharmacy-receipts?search=" + encodeURIComponent("DOLO (6")); S.log("022", r.status, r.body.success, r.body.totalResults, p.status, p.body.message); assert.equal(r.body.totalResults, 1);
});
test("B2-023 client cannot back-date a bill", async () => { const r = await A.post("/api/pharmacy-receipts", sale("OLD-D", { createdAt: "2020-01-01T00:00:00Z" })); S.log("023", r.body.createdAt); assert.ok(!String(r.body.createdAt).startsWith("2020")); });
test("B2-024 stock received without a batch number is stored", async () => { const i = await item("MED-NB", 5); const r = await A.put("/api/pharmacy/" + i._id, { quantity: 25 }); S.log("024", r.status, r.body.quantity); assert.equal(r.body.quantity, 25); });
test("B2-025 moving an employee to a missing shift keeps the current shift", async () => {
  await A.post("/api/shifts", { id: "s1", shiftName: "Day", startTime: "06:00", endTime: "14:00", employees: [{ id: "e1" }] }); const r = await A.post("/api/shifts/move-employee", { employee: { id: "e1" }, fromShiftName: "Day", toShiftName: "Nope" }); const s = await M("Shift").findOne({ id: "s1" }).lean(); S.log("025", r.status, s.employees); assert.equal(s.employees.length, 1);
});
test("B2-026 adjustment references stay unique after a delete", async () => { const p = () => A.post("/api/adjustments", { items: [] }); const a = (await p()).body, b = (await p()).body; await A.del("/api/adjustments/" + a._id); const c = (await p()).body; S.log("026", b.reference, c.reference); assert.notEqual(b.reference, c.reference); });
test("B2-027 fixed co-pay never makes the patient pay more than the bill", () => {
  const { calculateInsuranceCoverage: f } = require(path.join(SRV, "utils/insuranceCalculation")); const bill = { Consultation: 1000 }, pt = { insurance_providerId: "c", coPayType: "fixed", coPayLimit: 500 };
  const r = f(pt, [{ companyId: "c", coveragePercentage: 10 }], [], bill), ok = f({ insurance_providerId: "c", coPayType: "percentage", coPayPercentage: 10 }, [{ companyId: "c", coveragePercentage: 80, deductible: 200 }], [], bill); S.log("027", r.patientPayable, "normal", ok.insuranceCoverage, ok.patientPayable);
  assert.equal(ok.insuranceCoverage, 640); assert.equal(ok.patientPayable, 424); assert.ok(r.patientPayable <= 1000);
});
test("lab inventory paged search works (populate master)", async () => { const r = await A.get("/api/lab-inventory?page=1&limit=5"); S.log("labinv", r.status, r.body.message); assert.equal(r.status, 200); });
test("finance reads are tenant scoped", async () => { for (const u of ["pharmacy-receipts", "diagnostics-receipts", "advance-receipts", "expenses", "commissions", "pharmacy"]) { const r = await B.get("/api/" + u); assert.equal(r.status, 200); assert.ok(!/DUP-1|MED-RACE|LAB-L|ADV-D/.test(JSON.stringify(r.body)), u); } });
