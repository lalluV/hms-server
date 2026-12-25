// Referral end to end over the API: who referred, shares, waiting money, paying, taking back, bonus, accounts, reports
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; });
test.after(async () => { await env.stop(); });

const day = (ahead = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + ahead * 864e5));
const M = (name) => A.db.model(name);
const ACC = { role: "Accountant" };
const rates = (r) => ({ consultation: r, surgery: r, pharmacy: r, lab: r });
const patient = async () => { const k = ++n; return (await M("Patient").create({ hospitalId: A.h._id, UMRNo: `UMR-R${k}`, name: `Synthetic Referral ${k}`, age: "30", gender: "Male", phone: `90088${String(k).padStart(5, "0")}` })).toObject(); };
const visit = async (p, date = day()) => (await M("Prescription").create({ hospitalId: A.h._id, patientId: p._id, UMRNo: p.UMRNo, prescriptionId: `V-R${++n}`, date, doctorId: "d", doctorName: "Dr" })).toObject();
const stayOf = async (p, o = {}) => (await M("IPAdmission").create({ hospitalId: A.h._id, patientId: p._id, UMRNo: p.UMRNo, patientName: p.name, ipNumber: `IP-R${++n}`, patient_status: "Admitted", admissionDate: day(), ...o })).toObject();
// Straight into the database: these tests are about shares, not about billing.
const put = async (model, p, o) => (await M(model).collection.insertOne({ hospitalId: A.h._id, patientId: p.UMRNo, receiptId: `R${++n}`, createdAt: new Date(), paymentStatus: "Paid", cancelledAt: null, ...o })).insertedId;
const consult = (p, v, charges, o = {}) => put("Consultation", p, { prescriptionId: v?.prescriptionId, items: [{ name: "Visit", charges, quantity: 1 }], ...o });
const medicine = (p, v, totalAmount, o = {}) => put("PharmacyReceipt", p, { prescriptionId: v?.prescriptionId, type: "pharmacy-sale", totalAmount, items: [], ...o });
const assign = (e, who, o = {}, role = ACC) => A.put("/api/commissions/assign", { ...(e.ipNumber ? { source: "IP", admissionId: e._id } : { source: "OP", prescriptionId: e.prescriptionId }), ...who, ...o }, role);
const agent = (name, r = 0.1) => ({ commissionEarnerType: "Insurance", commissionEarnerName: name, commissionRates: rates(r) });
const list = async () => (await A.get("/api/commissions", ACC)).body;
const rowOf = async (e) => (await list()).find((r) => (e.ipNumber ? r.admissionId === String(e._id) : r.prescriptionId === e.prescriptionId));
const pay = (rows, o = {}, role = ACC) => A.post("/api/commissions/payouts", { earnerType: rows[0].commissionEarnerType, earnerId: rows[0].commissionEarnerId, ids: rows.map((r) => r.commissionId), amount: Math.round(rows.reduce((s, r) => s + r.balance, 0) * 100) / 100, method: "UPI", ...o }, role);
const book = async () => (await A.get(`/api/accounts/day-book?startDate=${day()}&endDate=${day()}`, ACC)).body.rows.filter((r) => r.category === "referral");

test("a wrong referrer or share is refused and saves nothing", async () => {
  const p = await patient(), v = await visit(p), pro = A.staff.PRO;
  const good = { commissionEarnerType: "PRO", commissionEarnerId: pro.id, commissionRates: rates(0.1) };
  for (const bad of [
    { commissionRates: { consultation: 5 } }, { commissionRates: { lab: -1 } }, { commissionRates: { lab: "abc" } },
    { commissionEarnerId: "GHOST" }, { commissionEarnerType: "Banana" }, { commissionEarnerType: "RPM_Doctor" },
    { commissionEarnerType: "Patient", commissionEarnerId: p.UMRNo }, { commissionEarnerType: "Patient", commissionEarnerId: "UMR-NONE" },
    { commissionEarnerType: "Insurance", commissionEarnerId: "", commissionEarnerName: "ab" }, { commissionEarnerType: "" },
    { prescriptionId: "" }, { source: "IP", admissionId: "abc" }, { prescriptionId: { $ne: null } },
  ]) assert.ok([400, 404].includes((await assign(v, good, bad)).status), JSON.stringify(bad));
  assert.equal(await rowOf(v), undefined);
  assert.equal((await assign(v, good, { prescriptionId: "V-NONE" })).status, 404);
  for (const role of ["Doctor", "Nurse", "Receptionist", "PRO", "Pharmacist"]) assert.equal((await assign(v, good, {}, { role })).status, 403, role);
  assert.equal((await env.B.put("/api/commissions/assign", { source: "OP", prescriptionId: v.prescriptionId, ...good, commissionEarnerId: env.B.staff.PRO.id })).status, 404, "another hospital");
  const ok = await assign(v, good, { commissionEarnerName: "Someone Else" });
  assert.equal(ok.body.commissionEarnerName, pro.name, "the name comes from the staff list");
});

test("nobody can set a share through a visit or chart save", async () => {
  const p = await patient(), v = await visit(p), s = await stayOf(p);
  const sneaky = { commissionEarnerType: "PRO", commissionEarnerId: A.staff.PRO.id, commissionEarnerName: "x", commissionRates: rates(1) };
  await A.put(`/api/prescriptions/${v.prescriptionId}`, { ...sneaky, "commissionRates.lab": 1, followUp: "x" }, { role: "Doctor" });
  await A.put(`/api/ip-admissions/${s._id}`, { ...sneaky, counselling: "x" }, { role: "Doctor" });
  assert.equal(await rowOf(v), undefined);
  assert.equal(await rowOf(s), undefined);
  const made = await A.post("/api/prescriptions", { patientId: p._id, doctorId: A.staff.Doctor.id, doctorName: "Dr", date: day(), ...sneaky }, { role: "Receptionist" });
  assert.equal(made.status, 201);
  assert.equal(made.body.commissionRates.surgery, 0.3, "the hospital's usual share, not the one sent");
  const wrong = await A.post("/api/prescriptions", { patientId: (await patient())._id, doctorId: A.staff.Doctor.id, doctorName: "Dr", date: day(), ...sneaky, commissionEarnerId: "GHOST" }, { role: "Receptionist" });
  assert.equal(wrong.status, 201, "a wrong referrer never stops a visit");
  assert.ok(!wrong.body.commissionEarnerId);
});

test("the same person typed in two ways is one referrer, and can be found again", async () => {
  const [v1, v2] = [await visit(await patient()), await visit(await patient())];
  const doc = (name) => ({ commissionEarnerType: "Outside_Doctor", commissionEarnerName: name, commissionRates: rates(0.1) });
  const a = (await assign(v1, doc("Dr Suresh, Kadapa"))).body, b = (await assign(v2, doc("  dr  suresh, KADAPA "))).body;
  assert.equal(a.commissionEarnerId, b.commissionEarnerId);
  assert.equal(b.commissionEarnerName, "Dr Suresh, Kadapa");
  const q = async (type, text) => (await A.get(`/api/commissions/referrers?type=${type}&q=${encodeURIComponent(text)}`, ACC)).body;
  assert.equal((await q("Outside_Doctor", "suresh")).length, 1);
  assert.ok((await q("PRO", "")).some((x) => x.id === A.staff.PRO.id));
  assert.equal((await q("Patient", "UMR-R1"))[0].id.startsWith("UMR-R1"), true);
  assert.deepEqual(await q("Patient", ".*"), []);
});

test("only a paid bill can be paid out, less discounts and returns", async () => {
  const p = await patient(), v = await visit(p);
  await assign(v, agent("Agent One"));
  assert.equal((await rowOf(v)).status, "None");
  await consult(p, v, 500);
  const due = await consult(p, v, 300, { paymentStatus: "Due" });
  await medicine(p, v, 900, { baseTotalAmount: 1000, discount: 100, receiptId: "SALE1" });
  await medicine(p, v, 400, { type: "pharmacy-sale-return", originalReceiptId: "SALE1" });
  await consult(p, v, 9999, { cancelledAt: new Date() });
  let r = await rowOf(v);
  assert.deepEqual([r.commissionAmount, r.waitingAmount, r.balance, r.status], [130, 30, 100, "Pending"]);
  await M("Consultation").collection.updateOne({ _id: due }, { $set: { paymentStatus: "Paid" } });
  r = await rowOf(v);
  assert.deepEqual([r.balance, r.waitingAmount], [130, 0]);
});

test("a bill without a visit goes to the visit of that time only", async () => {
  const p = await patient(), old = await visit(p, day(-20)), fresh = await visit(p, day(-2));
  await assign(old, agent("Agent Time"));
  await consult(p, null, 100, { createdAt: new Date(Date.now() - 30 * 864e5) });
  await consult(p, null, 200, { createdAt: new Date(Date.now() - 19 * 864e5) });
  await consult(p, null, 400);
  assert.equal((await rowOf(old)).finalAmount, 200);
  assert.equal(await rowOf(fresh), undefined);
  // Two visits on one day: each bill goes to the visit registered before it.
  const q = await patient(), first = await visit(q), second = await visit(q);
  await M("Prescription").collection.updateOne({ _id: first._id }, { $set: { createdAt: new Date(Date.now() - 3000) } });
  await M("Prescription").collection.updateOne({ _id: second._id }, { $set: { createdAt: new Date(Date.now() - 1000) } });
  await assign(first, agent("Agent Time")); await assign(second, agent("Agent Time"));
  await consult(q, null, 70, { createdAt: new Date(Date.now() - 2000) });
  await consult(q, null, 90);
  assert.deepEqual([(await rowOf(first)).finalAmount, (await rowOf(second)).finalAmount], [70, 90]);
});

test("a stay waits until discharge, then counts the discharge bill after its discount", async () => {
  const p = await patient(), s = await stayOf(p);
  await assign(s, agent("Agent Stay"));
  await consult(p, null, 500, { admissionId: String(s._id) });
  let r = await rowOf(s);
  assert.deepEqual([r.waitingAmount, r.balance, r.status], [50, 0, "Waiting"]);
  assert.match(r.waitingFor, /still in hospital/);
  await M("IPAdmission").updateOne({ _id: s._id }, { $set: { patient_status: "Discharged", dischargeDate: day() } });
  const final = await put("AdvanceReceipt", p, { admissionId: String(s._id), receiptType: "Final Bill", type: "advance", totalBill: 10000, discount: 1000, insurance: 4000, consultationCharges: 2000, wardCharges: 8000, advanceAmount: 5000 });
  r = await rowOf(s);
  assert.deepEqual([r.finalAmount, r.commissionAmount, r.balance, r.status], [9000, 900, 0, "Waiting"]);
  await M("AdvanceReceipt").collection.updateOne({ _id: final }, { $set: { insurancePayments: [{ amount: 3000, disallowed: 1000, method: "UPI", paidAt: new Date() }] } });
  r = await rowOf(s);
  assert.deepEqual([r.finalAmount, r.balance, r.status], [8000, 800, "Pending"], "what the insurer refused earns nothing");
});

test("a payment is saved once, reaches accounts, and closes the referrer", async () => {
  const p = await patient(), v = await visit(p);
  await assign(v, agent("Agent Pay"));
  await consult(p, v, 1234.5);
  const r = await rowOf(v), before = (await book()).length;
  assert.equal(r.balance, 123.45);
  for (const bad of [{ method: "" }, { method: "gold" }, { date: day(1) }, { date: "x" }, { ids: [] }]) assert.equal((await pay([r], bad)).status, 400, JSON.stringify(bad));
  for (const bad of [{ amount: 1 }, { amount: 5000 }, { ids: ["COMM-OP-NONE"] }, { earnerId: "someone" }]) assert.equal((await pay([r], bad)).status, 409, JSON.stringify(bad));
  assert.equal((await pay([r], {}, { role: "Receptionist" })).status, 403);
  const both = await Promise.all([pay([r], { requestId: "same" }), pay([r], { requestId: "same" }), pay([r], { requestId: "other" })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 201, 409]);
  const paid = both.find((x) => x.status === 201).body;
  assert.match(paid.payoutNo, /^RP-\d{4}-\d{5}$/);
  const rows = await book();
  assert.equal(rows.length, before + 1);
  assert.deepEqual([rows.at(-1).amount, rows.at(-1).dir, rows.at(-1).method, rows.at(-1).ref], [123.45, "out", "UPI", paid.voucherNo]);
  assert.deepEqual([(await rowOf(v)).status, (await rowOf(v)).paidAmount], ["Settled", 123.45]);
  for (const path of ["assign", "remove"]) {
    const res = await A.put(`/api/commissions/${path}`, { source: "OP", prescriptionId: v.prescriptionId, ...agent("New Person") }, ACC);
    assert.equal(res.status, 409, path);
  }
  // Accounts cannot change it behind Referral's back.
  assert.equal((await A.put(`/api/expenses/${paid.expenseId}`, { amount: 1 }, ACC)).status, 409);
  assert.equal((await A.post(`/api/expenses/${paid.expenseId}/cancel`, { reason: "x" }, ACC)).status, 409);

  assert.equal((await A.post(`/api/commissions/payouts/${paid._id}/cancel`, {}, ACC)).status, 400);
  assert.equal((await env.B.post(`/api/commissions/payouts/${paid._id}/cancel`, { reason: "x" })).status, 404);
  assert.equal((await A.post(`/api/commissions/payouts/${paid._id}/cancel`, { reason: "Wrong person" }, ACC)).status, 200);
  assert.equal((await A.post(`/api/commissions/payouts/${paid._id}/cancel`, { reason: "again" }, ACC)).status, 409);
  assert.equal((await book()).length, before);
  assert.equal((await rowOf(v)).status, "Pending");
  assert.equal((await A.put("/api/commissions/remove", { source: "OP", prescriptionId: v.prescriptionId }, ACC)).status, 200);
  assert.equal(await rowOf(v), undefined);
});

test("a bill cancelled after its share was paid is taken back from the next payment", async () => {
  const p = await patient(), v1 = await visit(p), v2 = await visit(await patient());
  await assign(v1, agent("Agent Back")); await assign(v2, agent("Agent Back"));
  const first = await consult(p, v1, 1000);
  assert.equal((await pay([await rowOf(v1)])).status, 201);
  await M("Consultation").collection.updateOne({ _id: first }, { $set: { cancelledAt: new Date() } });
  assert.deepEqual([(await rowOf(v1)).status, (await rowOf(v1)).balance], ["Extra", -100]);
  await consult({ UMRNo: v2.UMRNo }, v2, 900);
  const r = await rowOf(v2);
  assert.equal((await pay([r], { amount: 90 })).status, 409, "less than was paid extra");
  await consult({ UMRNo: v2.UMRNo }, v2, 600);
  const next = await pay([await rowOf(v2)], { amount: 50 });
  assert.equal(next.status, 201);
  assert.deepEqual([(await rowOf(v1)).balance, (await rowOf(v2)).balance], [0, 0]);
});

test("cash already counted cannot change, and an old payment is recorded without a new expense", async () => {
  const p = await patient(), v = await visit(p, day(-3));
  await assign(v, agent("Agent Cash"));
  await consult(p, v, 1000, { createdAt: new Date(Date.now() - 3 * 864e5) });
  await M("CashClosing").create({ hospitalId: A.h._id, date: day(-1), counted: 0 });
  const r = await rowOf(v), before = await M("Expense").countDocuments({ hospitalId: A.h._id });
  assert.equal((await pay([r], { method: "cash", date: day(-2) })).status, 409);
  const done = await pay([r], { alreadyPaid: true, method: undefined, date: day(-2) });
  assert.equal(done.status, 201);
  assert.equal(await M("Expense").countDocuments({ hospitalId: A.h._id }), before);
  assert.equal((await rowOf(v)).status, "Settled");
  await M("CashClosing").deleteMany({ hospitalId: A.h._id });
});

test("a PRO's bonus of a finished month stays payable, and wrong settings are refused", async () => {
  for (const bad of [{ threshold: 0, bonusPercentage: 5 }, { threshold: 1000, bonusPercentage: 101 }, { threshold: 1000, bonusPercentage: "" }, { shares: { PRO: { lab: 2 } } }]) {
    assert.equal((await A.put("/api/commissions/settings", bad, ACC)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await A.put("/api/commissions/settings", { threshold: 1000, bonusPercentage: 10, shares: { PRO: rates(0.2) } }, ACC)).body.shares.PRO.lab, 0.2);
  assert.equal((await A.get("/api/commissions/settings", { role: "Nurse" })).status, 403);
  const D = A.staff.PRO, p = await patient(), v = await visit(p, "2026-01-05");
  assert.equal((await assign(v, { commissionEarnerType: "PRO", commissionEarnerId: D.id })).body.commissionRates.lab, 0.2, "the usual share when none is sent");
  await consult(p, v, 800, { createdAt: new Date("2026-01-06T06:00:00Z") });
  // 31 January 20:00 UTC is already February in India.
  await consult(p, v, 700, { createdAt: new Date("2026-01-30T06:00:00Z") });
  await consult(p, v, 5000, { createdAt: new Date("2026-01-31T20:00:00Z"), paymentStatus: "Due" });
  const bonus = async () => (await list()).filter((r) => r.kind === "bonus" && r.month === "2026-01");
  const [b] = await bonus();
  assert.deepEqual([b.balance, b.status, b.commissionId], [50, "Pending", `COMM-BONUS-${D.id}-2026-01`]);
  assert.equal((await pay([b])).status, 201);
  await A.put("/api/commissions/settings", { threshold: 1000, bonusPercentage: 50 }, ACC);
  assert.deepEqual([(await bonus())[0].balance, (await bonus())[0].status], [0, "Settled"], "a new rule does not reopen a paid month");
});

test("the report agrees with the list, and other hospitals see nothing", async () => {
  const s = (await A.get(`/api/commissions/summary?startDate=2020-01-01&endDate=${day()}`, ACC)).body, rows = await list();
  const total = (key) => Math.round(rows.reduce((t, r) => t + r[key], 0) * 100) / 100;
  assert.equal(s.totals.earned, total("commissionAmount"));
  assert.equal(s.totals.paid, total("paidAmount"));
  assert.equal(s.totals.balance, total("balance"));
  assert.equal(s.departments.reduce((t, d) => Math.round((t + d.earned) * 100) / 100, 0), s.totals.earned);
  assert.equal((await A.get("/api/commissions/summary?startDate=x&endDate=y", ACC)).status, 400);
  assert.deepEqual((await env.B.get("/api/commissions")).body, []);
  assert.deepEqual((await env.B.get("/api/commissions/payouts")).body, []);
  const found = (await A.get("/api/commissions/referral-cases?q=synthetic referral 1", ACC)).body;
  assert.ok(found.length && found.every((r) => /Synthetic Referral \d*1/.test(r.patientName)));
  const log = (await A.get("/api/activity-logs?area=Referral")).body;
  assert.ok(JSON.stringify(log).includes("Referrer paid"));
});
