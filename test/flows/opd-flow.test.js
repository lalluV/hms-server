// Outpatients end to end over the API: booking, check-in, tokens, bill numbers, collecting, cancelling and refunding
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
const { serviceReady } = require("./service-fixtures");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; await serviceReady(A, { services: [["NEB", "Nebulization", 150]] }); });
test.after(async () => { await env.stop(); });

const as = (role) => ({ role });
const R = as("Receptionist"), D = as("Doctor"), ACC = as("Accountant");
const day = (ahead = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + ahead * 864e5));
const M = (name) => A.db.model(name);
const patient = async () => {
  const k = ++n;
  const r = await A.post("/api/patients", { name: `Synthetic Opd ${k}`, gender: "Male", age: "30", phone: `90088${String(k).padStart(5, "0")}` }, R);
  const id = r.body._id || r.body.patient?._id;
  return M("Patient").findById(id).lean();
};
const book = (o = {}) => A.post("/api/appointments", { name: "Synthetic Booking", phone: "9000012345", doctorId: `doc-${n}`, doctor: "Dr Synthetic", appointmentDate: day(2), slotDate: day(2), slotTime: "10:00 - 10:15", time: "10:00 - 10:15", status: "confirmed", ...o }, R);
const idOf = (r) => r.body._id || r.body.appointment?._id;
const checkIn = (p, o = {}) => A.post("/api/prescriptions/check-in", { UMRNo: p.UMRNo, patientId: p._id, doctorId: "d-opd", consultantDoctor: "Dr Synthetic", reuseToday: true, ...o }, R);
const bill = (p, o = {}) => A.post("/api/consultations", { patientId: p.UMRNo, patientName: p.name, items: [{ name: "Dr Synthetic", charges: 500, quantity: 1 }], totalAmount: 500, baseTotalAmount: 500, discount: 0, paymentStatus: "Paid", paymentType: "cash", type: "consultation", ...o }, R);
const service = (p, o = {}) => A.post("/api/actions", { receiptId: "x", patientId: p.UMRNo, patientName: p.name, items: [{ name: "Nebulization", service_code: "NEB", rate: 150, quantity: 1, category: "Services" }], totalAmount: 150, paymentStatus: "Paid", paymentType: "UPI", ...o }, R);
const queue = async (doctorId = "d-opd") => (await A.get(`/api/prescriptions/queue?fromDate=${day()}&toDate=${day()}&limit=500&doctorId=${doctorId}`)).body.visits;
const cash = async () => (await A.get(`/api/accounts/day-book?startDate=${day()}&endDate=${day()}`, ACC)).body;
const income = async (id) => (await A.get(`/api/accounts/summary?startDate=${day()}&endDate=${day()}`, ACC)).body.profit.income.find((r) => r.id === id).amount;

test("a booking needs a real future time that its doctor has free", async () => {
  n++;
  const first = await book(); assert.equal(first.status, 201);
  assert.equal((await book({ slotDate: day(-1), appointmentDate: day(-1) })).status, 400);
  assert.equal((await book({ slotTime: "11:00 - 10:00", time: "11:00 - 10:00" })).status, 400);
  assert.equal((await book({ phone: "12", slotTime: "12:00 - 12:15", time: "12:00 - 12:15" })).status, 400);
  const clash = await book({ slotTime: "10:10 - 10:30", time: "10:10 - 10:30" });
  assert.equal(clash.status, 409); assert.match(clash.body.message, /already has/);
  assert.equal((await book({ slotTime: "10:15 - 10:30", time: "10:15 - 10:30" })).status, 201);
  assert.equal((await book({ doctorId: "someone-else" })).status, 201);
  const both = await Promise.all([1, 2].map(() => book({ slotTime: "15:00 - 15:15", time: "15:00 - 15:15" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
});

test("rescheduling checks the new time and frees the old one", async () => {
  n++;
  const a = await book(), b = await book({ slotTime: "11:00 - 11:15", time: "11:00 - 11:15" });
  const move = (id, slotTime) => A.put(`/api/appointments/${id}`, { status: "rescheduled", slotDate: day(2), slotTime }, R);
  assert.equal((await move(idOf(b), "10:05 - 10:20")).status, 409);
  assert.equal((await move(idOf(b), "12:00 - 12:15")).status, 200);
  assert.equal((await book({ slotTime: "11:00 - 11:15", time: "11:00 - 11:15" })).status, 201);
  assert.equal((await A.put(`/api/appointments/${idOf(a)}`, { status: "cancelled" }, R)).status, 200);
  assert.equal((await book()).status, 201);
});

test("dates typed or saved as day/month/year are stored in one form", async () => {
  n++;
  const [y, m, d] = day(3).split("-");
  const r = await book({ slotDate: `${d}/${m}/${y}`, appointmentDate: `${d}/${m}/${y}` });
  assert.equal(r.status, 201);
  const saved = await M("Appointment").findById(idOf(r)).lean();
  assert.equal(saved.slotDate, day(3));
});

test("a checked-in appointment cannot be deleted", async () => {
  n++;
  const a = await book();
  await M("Appointment").updateOne({ _id: idOf(a) }, { $set: { status: "converted_to_consultation" } });
  assert.equal((await A.del(`/api/appointments/${idOf(a)}`)).status, 409);
});

test("checking in twice is one visit, and tokens follow arrival and never move", async () => {
  const [a, b, c] = [await patient(), await patient(), await patient()];
  const doctorId = "d-token";
  const first = await checkIn(a, { doctorId });
  const again = await checkIn(a, { doctorId });
  assert.equal(again.body.created, false);
  assert.equal(again.body.prescription.prescriptionId, first.body.prescription.prescriptionId);
  await checkIn(b, { doctorId }); await checkIn(c, { doctorId });
  const tokens = async () => Object.fromEntries((await queue(doctorId)).map((v) => [v.UMRNo, v.tokenNumber]));
  const want = { [a.UMRNo]: 1, [b.UMRNo]: 2, [c.UMRNo]: 3 };
  assert.deepEqual(await tokens(), want);
  const page = (await A.get(`/api/prescriptions/queue?fromDate=${day()}&toDate=${day()}&limit=1&page=2&doctorId=${doctorId}`)).body.visits;
  assert.equal(page[0].tokenNumber, 2);
});

test("bills are numbered by the server, one after another", async () => {
  const p = await patient();
  const made = await Promise.all([bill(p, { receiptId: "typed-by-screen" }), bill(p), bill(p)]);
  const seq = made.map((r) => r.body.receiptId).sort();
  assert.equal(new Set(seq).size, 3);
  for (const id of seq) assert.match(id, /^CON-\d{4}-\d{5}$/);
  assert.match((await service(p)).body.receiptId, /^SRV-\d{4}-\d{5}$/);
});

test("the front desk collects a due bill, in parts, and never too much", async () => {
  const p = await patient();
  const b = (await bill(p, { paymentStatus: "Due", paymentType: "due" })).body;
  const pay = (amount, who = R) => A.post(`/api/consultations/${b._id}/payments`, { amount, method: "cash" }, who);
  assert.equal((await pay(200, D)).status, 403);
  assert.equal((await pay(600)).status, 400);
  assert.equal((await pay(200)).status, 201);
  assert.equal((await pay(300)).status, 201);
  assert.equal((await pay(1)).status, 409);
  assert.equal((await M("Consultation").findById(b._id).lean()).paymentStatus, "Paid");
  // The counter route is only for its own kind of bill.
  assert.equal((await A.post(`/api/actions/${b._id}/payments`, { amount: 1, method: "cash" }, R)).status, 404);
});

test("cancelling a paid consultation gives the money back and clears the queue", async () => {
  const p = await patient(), doctorId = "d-cancel";
  const visit = (await checkIn(p, { doctorId })).body.prescription;
  const other = await patient(); await checkIn(other, { doctorId });
  const before = await income("consultation");
  const b = (await bill(p, { prescriptionId: visit.prescriptionId, discount: 50, totalAmount: 450 })).body;
  assert.equal(await income("consultation"), before + 450);
  const cancel = (body, who = R) => A.post(`/api/consultations/${b._id}/cancel`, body, who);
  for (const role of ["Doctor", "Nurse", "MO", "Pharmacist", "LabTechnician", "PRO"]) {
    assert.equal((await cancel({ reason: "Left", method: "cash" }, as(role))).status, 403, role);
    assert.equal((await A.post(`/api/consultations/${b._id}/payments`, { amount: 1, method: "cash" }, as(role))).status, 403, role);
  }
  assert.equal((await cancel({ method: "cash" })).status, 400);
  assert.equal((await cancel({ reason: "Left" })).status, 400);
  const both = await Promise.all([1, 2].map(() => cancel({ reason: "Left", method: "UPI" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const done = both.find((r) => r.status === 200).body;
  assert.equal(done.refund, 450); assert.equal(done.removedFromQueue, true); assert.equal(done.bill.paymentStatus, "Refunded");

  assert.equal(await income("consultation"), before);
  const rows = (await cash()).rows.filter((r) => r.id === String(b._id));
  assert.deepEqual(rows.map((r) => [r.dir, r.amount, r.method]).sort(), [["in", 450, "cash"], ["out", 450, "UPI"]]);
  assert.equal(rows.find((r) => r.dir === "out").refund, true);
  assert.deepEqual((await queue(doctorId)).map((v) => [v.UMRNo, v.tokenNumber]), [[other.UMRNo, 2]]);
  const reports = (await A.get(`/api/accounts/reports?startDate=${day()}&endDate=${day()}`, ACC)).body;
  assert.ok(reports.refunds.some((r) => r.against === b.receiptId && r.amount === 450));

  // It came back: the same visit, the same token.
  assert.equal((await checkIn(p, { doctorId })).body.prescription.prescriptionId, visit.prescriptionId);
  assert.equal((await queue(doctorId)).find((v) => v.UMRNo === p.UMRNo).tokenNumber, 1);
});

test("cancelling an unpaid or part-paid bill returns only what was paid", async () => {
  const p = await patient();
  const due = (await bill(p, { paymentStatus: "Due", paymentType: "due" })).body;
  const r = await A.post(`/api/consultations/${due._id}/cancel`, { reason: "Billed by mistake" }, R);
  assert.equal(r.status, 200); assert.equal(r.body.refund, 0); assert.equal(r.body.bill.paymentStatus, "Cancelled");
  assert.equal((await A.post(`/api/consultations/${due._id}/payments`, { amount: 500, method: "cash" }, R)).status, 409);

  const part = (await service(p, { paymentStatus: "Due", paymentType: "due" })).body;
  assert.equal((await A.post(`/api/actions/${part._id}/payments`, { amount: 100, method: "cash" }, R)).status, 201);
  const s = await A.post(`/api/actions/${part._id}/cancel`, { reason: "Not done", method: "cash" }, R);
  assert.equal(s.body.refund, 100);
  const rows = (await cash()).rows.filter((x) => x.id === String(part._id));
  assert.deepEqual(rows.map((x) => [x.dir, x.amount]).sort(), [["in", 100], ["out", 100]]);
  const dues = (await A.get("/api/accounts/dues", ACC)).body.rows;
  assert.ok(!dues.some((x) => [String(due._id), String(part._id)].includes(x.id)));
});

test("a cancelled bill cannot be edited, and a screen cannot send one as cancelled", async () => {
  const p = await patient();
  const b = (await bill(p, { cancelledAt: new Date(), cancellation: { refund: 9 } })).body;
  assert.ok(!b.cancelledAt); assert.ok(!b.cancellation?.refund);
  await A.post(`/api/consultations/${b._id}/cancel`, { reason: "x", method: "cash" }, R);
  assert.equal((await A.put(`/api/consultations/${b._id}`, { paymentStatus: "Paid" })).status, 404);
});

test("bills sent to insurance or settled in a final bill are not cancelled here", async () => {
  const p = await patient();
  const ins = (await bill(p, { paymentStatus: "Pending Insurance Payment", paymentType: "insurance" })).body;
  assert.equal((await A.post(`/api/consultations/${ins._id}/cancel`, { reason: "x", method: "cash" }, R)).status, 409);
  const stay = "64b000000000000000000001";
  const ip = (await bill(p, { admissionId: stay, visitType: "IP" })).body;
  await M("AdvanceReceipt").create({ hospitalId: A.h._id, receiptId: `F-${++n}`, patientId: p.UMRNo, admissionId: stay, receiptType: "Final Bill", advanceAmount: 0 });
  assert.equal((await A.post(`/api/consultations/${ip._id}/cancel`, { reason: "x", method: "cash" }, R)).status, 409);
});

test("a patient the doctor has started stays in the queue, and a billed visit is not deleted", async () => {
  const p = await patient(), doctorId = "d-seen";
  const visit = (await checkIn(p, { doctorId })).body.prescription;
  const b = (await bill(p, { prescriptionId: visit.prescriptionId })).body;
  await M("Prescription").updateOne({ prescriptionId: visit.prescriptionId }, { $set: { doctorNotes: [{ content: "Seen" }] } });
  const gone = await A.del(`/api/prescriptions/${visit.prescriptionId}`, D);
  assert.equal(gone.status, 409); assert.match(gone.body.message, /billed/);
  const r = await A.post(`/api/consultations/${b._id}/cancel`, { reason: "x", method: "cash" }, R);
  assert.equal(r.body.removedFromQueue, false);
  assert.equal((await queue(doctorId)).length, 1);
  const free = (await checkIn(await patient(), { doctorId })).body.prescription;
  assert.equal((await A.del(`/api/prescriptions/${free.prescriptionId}`, D)).status, 200);
});
