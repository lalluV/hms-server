// Dashboard and daily report: same money as Accounts, honest counts, dependable sending.
process.env.TZ = "UTC"; // typical cloud server timezone
const test = require("node:test"), assert = require("node:assert/strict");
const wa = require("../../utils/whatsappCloud");
const sent = []; let broken = () => false;
wa.sendDailyDigestWhatsApp = async (p) => { if (broken(p.phone)) throw new Error("Number not on WhatsApp"); sent.push(p); return { stub: true }; };
const { boot } = require("./harness");
const { dispatchDue, isDue } = require("../../services/digestScheduler");
const { localYmd } = require("../../utils/localDate");
let S, A, own;
const today = localYmd(), ago = (n) => localYmd(new Date(Date.now() - n * 86_400_000));
const at = (n) => new Date(`${ago(n)}T06:30:00Z`);
const M = (name) => A.db.model(name);
const insert = (name, ...rows) => M(name).collection.insertMany(rows.map((r) => ({ ...own, ...r })));
const stats = async (t = "today") => (await A.get(`/api/dashboard/statistics?timeframe=${t}`)).body;
const report = async (date = today) => (await A.get(`/api/dashboard/daily-report?date=${date}`)).body;
const accounts = async (from, to = today) => (await A.get(`/api/accounts/summary?startDate=${from}&endDate=${to}`)).body;
const saved = async () => (await S.Hospital.findById(A.id).lean()).settings?.dailyDigest || {};
const save = (b, o) => A.put("/api/dashboard/daily-report/settings", b, o);
const reset = async (s) => { sent.length = 0; broken = () => false; await S.Hospital.updateOne({ _id: A.id }, { $set: { "settings.dailyDigest": s } }); };
const owner = { name: "Owner", phone: "9876543210", role: "Owner" };
const ist = (hm, day = today) => new Date(`${day}T${hm}:00+05:30`);

test.before(async () => {
  S = await boot(); A = S.A; own = { hospitalId: A.h._id };
  await S.Hospital.updateOne({ _id: A.id }, { $set: { active: true, phone: "9000000001" } });
  const con = (o) => ({ receiptId: `C${Math.random()}`, patientId: "U1", patientName: "Asha", items: [{ charges: 500, quantity: 1 }], totalAmount: 500, paymentStatus: "Paid", paymentType: "cash", createdAt: at(0).toISOString(), ...o });
  await insert("Consultation", con(), con({ paymentStatus: "Due", paymentType: "due" }), con({ cancelledAt: at(0), cancellation: { refund: 0 }, paymentStatus: "Due" }), con({ createdAt: at(1).toISOString(), paymentType: "UPI" }));
  await insert("PharmacyReceipt", { receiptId: "P1", type: "pharmacy-sale", patientName: "Asha", items: [], totalAmount: 200, paymentStatus: "Paid", paymentType: "card", createdAt: at(0) });
  await insert("Expense", { category: "rent", amount: 100, expenseDate: today, paymentStatus: "Paid", paymentMethod: "cash", createdAt: at(0) });
  await insert("Appointment", { patientName: "A", appointmentDate: today, status: "scheduled" }, { patientName: "B", appointmentDate: today, status: "cancelled" }, { patientName: "C", appointmentDate: ago(-3), status: "scheduled" });
  await insert("Patient", { name: "New", UMRNo: "U1", registration_date: today, createdAt: at(0) }, { name: "Imported today, registered long ago", UMRNo: "U2", registration_date: ago(400), createdAt: at(0) });
  await insert("Prescription", { UMRNo: "U1", date: today, createdAt: at(0) });
  await insert("IPAdmission",
    { patientName: "In", ipNumber: "IP1", patientId: "P1", patient_status: "Admitted", admissionDate: ago(2), createdAt: at(2) },
    { patientName: "Planned", ipNumber: "IP2", patientId: "P2", patient_status: "Admitted", admissionDate: ago(-20), createdAt: at(0) },
    { patientName: "No", ipNumber: "IP3", patientId: "P3", patient_status: "Refused Admission", admissionDate: today, wardId: "W1", createdAt: at(0) },
    { patientName: "Out", ipNumber: "IP4", patientId: "P4", patient_status: "Discharged", admissionDate: ago(3), dischargeDate: today, createdAt: at(3) });
  await insert("Ward", { wardName: "General", wardId: "W1", price: 1000, beds: [{ bed: "1", status: "Occupied" }, { bed: "2", status: "Empty" }] });
});
test.after(() => S.stop());

test("dashboard money is the same as in Accounts, for every period", async () => {
  for (const t of ["today", "month", "6m", "12m"]) {
    const d = await stats(t), a = await accounts(d.period.start, d.period.end);
    assert.deepEqual([d.money.in, d.money.out, d.money.net, d.profit, d.totalRevenue], [a.money.in, a.money.out, a.money.net, a.profit.profit, a.profit.gross], t);
    assert.deepEqual(d.dues, a.dues, t);
  }
  for (const t of ["month", "6m", "12m"]) {
    const { money, monthlyData } = await stats(t);
    assert.equal(money.trend.length, monthlyData.length, t);
    assert.deepEqual([money.trend.reduce((n, p) => n + p.in, 0), money.trend.reduce((n, p) => n + p.out, 0)], [money.in, money.out], `${t} chart adds up to the card`);
  }
  const d = await stats();
  assert.deepEqual(d.money.trend.map((p) => p.in).slice(-2), [500, 700], "yesterday and today");
  assert.equal(d.totalRevenue, 1200, "two consultations and a sale; the cancelled bill and the refused stay add nothing");
  assert.equal(d.money.in, 700); assert.equal(d.money.out, 100);
});
test("patients, appointments and beds are counted as they are", async () => {
  const d = await stats();
  assert.deepEqual(d.activity, { registrations: 1, visits: 1, appointments: 1, consultations: 2, labBills: 0, pharmacyBills: 1, admissions: 0, discharges: 1, inpatients: 1 });
  assert.equal(d.todayAppointments, 1);
  assert.deepEqual(d.beds, [{ name: "General", total: 2, occupied: 1 }]);
  assert.equal(d.monthlyData.length, 7, "today is drawn with the six days before it");
  assert.equal(d.monthlyData.at(-1).total, 1200); assert.equal(d.monthlyData.at(-2).total, 500);
  assert.ok(d.latest.length > 0 && d.latest.every((r) => r.kind && !Number.isNaN(Date.parse(r.at))));
  assert.ok(!d.latest.some((r) => r.name === "No"));
});
test("the daily report tells received from billed, and older days can be opened", async () => {
  const { digest, fullMessage } = await report();
  assert.equal(digest.money.received, 700); assert.equal(digest.financials.grossCollections, 1200); assert.equal(digest.toCollect, 500);
  assert.match(fullMessage, /Daily report · /); assert.doesNotMatch(fullMessage, /digest/i);
  assert.match(fullMessage, /Money received: \*₹700\*\n/); assert.match(fullMessage, /Cash: ₹500/); assert.match(fullMessage, /Card: ₹200/);
  assert.match(fullMessage, /Billed, paid or not: \*₹1,200\*/); assert.match(fullMessage, /To collect from patients: \*₹500\*/);
  const old = (await report(ago(1))).digest;
  assert.equal(old.money.received, 500); assert.equal(old.toCollect, null);
  assert.equal(old.activity.inpatients, 2, "the patient discharged today was still in yesterday");
  for (const bad of [ago(-1), "2026-02-31", "abc"]) assert.equal((await A.get(`/api/dashboard/daily-report?date=${bad}`)).status, 400, bad);
});
test("a branch sees its own figures", async () => {
  const b = await A.hmsAdmin("POST", "/api/branches", { name: "Two", code: "TWO" }); const id = String(b.body._id || b.body.branch?._id || b.body.data?._id);
  await insert("Consultation", { receiptId: "BR1", branchId: new S.mongoose.Types.ObjectId(id), patientId: "U1", patientName: "Asha", items: [{ charges: 70, quantity: 1 }], totalAmount: 70, paymentStatus: "Paid", paymentType: "cash", createdAt: at(0).toISOString() });
  const o = { headers: { "x-branch-id": id } };
  const d = (await A.get("/api/dashboard/statistics?timeframe=today", o)).body, r = (await A.get("/api/dashboard/daily-report", o)).body;
  assert.equal(d.money.in, 70); assert.equal(d.totalRevenue, 70); assert.deepEqual(d.beds, []); assert.equal(d.activity.inpatients, 0);
  assert.equal(r.branchName, "Two"); assert.equal(r.digest.money.received, 70); assert.equal(r.digest.financials.grossCollections, 70);
  await M("Consultation").collection.deleteOne({ receiptId: "BR1" });
});
test("only owners change or send it; other hospitals and roles see nothing", async () => {
  for (const role of ["Doctor", "Nurse", "Receptionist", "PRO", "Pharmacist"]) assert.equal((await A.get("/api/dashboard/daily-report", { role })).status, 403, role);
  for (const role of ["Accountant", "Receptionist"]) {
    assert.equal((await save({ enabled: true }, { role })).status, 403); assert.equal((await A.post("/api/dashboard/daily-report/send", {}, { role })).status, 403);
  }
  assert.equal((await S.B.get("/api/dashboard/statistics?timeframe=month")).body.totalRevenue, 0);
});
test("wrong numbers, times and lists are refused", async () => {
  await reset({ enabled: false, recipients: [], scheduledTime: "21:00" });
  for (const b of [{ recipients: [{ phone: "12345" }] }, { recipients: [{ phone: "1234567890" }] }, { recipients: [owner, { ...owner, phone: "+91 98765 43210" }] }, { recipients: "x" }, { recipients: Array(11).fill(owner) },
    { scheduledTime: "25:00" }, { scheduledTime: "9pm" }, { enabled: "yes" }, { enabled: true, recipients: [] }]) assert.equal((await save(b)).status, 400, JSON.stringify(b));
  assert.equal((await A.post("/api/dashboard/daily-report/send", { overridePhone: "12" })).status, 400);
  const ok = await save({ enabled: true, scheduledTime: "20:30", recipients: [{ ...owner, phone: "+91 98765 43210" }] });
  assert.equal(ok.status, 200); assert.equal((await saved()).recipients[0].phone, "9876543210"); assert.equal(sent.length, 0);
});
test("with nobody listed, the screen shows the hospital number it goes to", async () => {
  await reset({ enabled: true, recipients: [], scheduledTime: "21:00" });
  assert.equal((await report()).settings.recipients[0].phone, "9000000001");
});
test("sent once a day, also when the server was down at the exact minute", async () => {
  const s = { enabled: true, scheduledTime: "21:00" };
  assert.equal(isDue(s, today, "20:59"), false); assert.equal(isDue(s, today, "21:00"), true); assert.equal(isDue(s, today, "21:40"), true); assert.equal(isDue(s, today, "23:30"), false);
  await reset({ ...s, recipients: [owner] });
  await dispatchDue(ist("20:59")); assert.equal(sent.length, 0);
  await Promise.all([dispatchDue(ist("21:07")), dispatchDue(ist("21:07"))]); await dispatchDue(ist("21:08"));
  assert.equal(sent.length, 1); assert.equal((await saved()).lastSentDate, today);
  assert.equal(sent[0].detailedParams.length, 19); assert.equal(sent[0].reportParams.length, 23);
});
test("a report nobody received is tried again, then shown as not sent", async () => {
  await reset({ enabled: true, scheduledTime: "21:00", recipients: [owner] }); broken = () => true;
  await dispatchDue(ist("21:00"));
  let d = await saved(); assert.equal(d.lastSentDate, undefined); assert.equal(d.lastSentAt, undefined); assert.match((await report()).settings.failure.message, /Not sent to Owner/);
  broken = () => false; await dispatchDue(ist("21:01"));
  d = await saved(); assert.equal(sent.length, 1); assert.equal(d.lastSentDate, today); assert.equal(d.failure, undefined);
  await reset({ enabled: true, scheduledTime: "21:00", recipients: [owner] }); let tries = 0; broken = () => { tries += 1; return true; };
  for (const m of ["00", "01", "02", "03", "04"]) await dispatchDue(ist(`21:${m}`));
  assert.equal(tries, 3);
});
test("one wrong number does not stop the others, and is named", async () => {
  await reset({ enabled: true, scheduledTime: "21:00", recipients: [owner, { name: "Old", phone: "9876500000", role: "Owner" }] }); broken = (p) => p === "9876500000";
  const r = (await A.post("/api/dashboard/daily-report/send", {})).body;
  assert.equal(r.success, true); assert.match(r.message, /sent to Owner \(9876543210\)/); assert.match(r.message, /Not sent to Old/);
  assert.equal((await saved()).lastSentDate, undefined, "sending by hand does not cancel tonight's report");
});
test("turned on after its time has passed, the first one goes tomorrow", async () => {
  await reset({ enabled: false, scheduledTime: "00:00", recipients: [owner] });
  const { localHm } = require("../../utils/localDate"); if (localHm() === "00:00") return;
  assert.equal((await save({ enabled: true })).body.settings.next, "tomorrow");
  await dispatchDue(); assert.equal(sent.length, 0);
  if (localHm() < "23:58") { const r = await save({ scheduledTime: "23:59" }); assert.equal(r.body.settings.next, "today"); assert.equal((await saved()).claimedDate, undefined); }
});
test("a hospital without billing gets counts and no money", async () => {
  await S.Hospital.updateOne({ _id: A.id }, { $set: { productMode: "clinical" } });
  await reset({ enabled: true, scheduledTime: "21:00", recipients: [owner] });
  await dispatchDue(ist("21:00"));
  assert.equal(sent.length, 1); assert.doesNotMatch(sent[0].fullFormattedMessage, /₹/); assert.match(sent[0].fullFormattedMessage, /In hospital: \*1\*/); assert.equal(sent[0].detailedParams, undefined);
  await S.Hospital.updateOne({ _id: A.id }, { $unset: { productMode: 1 } });
});
test("the activity log keeps who changed and sent it", async () => {
  const rows = await M("ActivityLog").find({ hospitalId: A.id, area: "Daily report" }).lean();
  assert.ok(rows.some((r) => r.action === "Settings changed") && rows.some((r) => r.action === "Sent on WhatsApp"));
});
