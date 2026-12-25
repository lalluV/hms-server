// Staff over the API: adding, logins, editing, deleting, leaves, shifts, holidays, departments and doctor numbers
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, B, C, n = 0;
test.before(async () => { env = await boot(); ({ A, B, C } = env); });
test.after(async () => { await env.stop(); });

const SU = { role: "SuperAdmin" }, ADMIN = { role: "Admin" }, HR = { role: "HR Manager" }, NURSE = { role: "Nurse" };
const M = (name) => A.db.model(name);
const PW = "Synthetic#99";
const details = (o = {}) => ({ name: `Synthetic Worker ${++n}`, type: "Nurse", phone: "9876500001", userId: `worker.${n}`, password: PW, ...o });
const add = async (o, as = ADMIN) => { const r = await A.post("/api/staff", details(o), as); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const login = async (userId, password = PW, code = "hosp-a") => {
  const r = await fetch(env.base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: `http://${code}.localhost:5173` }, body: JSON.stringify({ userId, password }) });
  return { status: r.status, body: await r.json() };
};
const day = (add = 0) => new Date(Date.now() + 19800000 + add * 86400000).toISOString().slice(0, 10);

test("wrong staff details are refused with a reason for each one", async () => {
  for (const [bad, key] of [[{ name: "  " }, "name"], [{ type: "Wizard" }, "type"], [{ type: "" }, "type"], [{ phone: "12" }, "phone"], [{ email: "bad" }, "email"], [{ userId: "" }, "userId"], [{ userId: "a b c" }, "userId"], [{ password: "" }, "password"], [{ password: "seven77" }, "password"], [{ opCharges: "-500" }, "opCharges"], [{ ipCharges: "abc" }, "ipCharges"], [{ dateOfBirth: day(3) }, "dateOfBirth"], [{ joinDate: "soon" }, "joinDate"], [{ gender: "x" }, "gender"]]) {
    const r = await A.post("/api/staff", details(bad), ADMIN);
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.ok(r.body.errors[key], key);
  }
});

test("details are tidied, the number is made here and nothing private is taken from the screen", async () => {
  const s = await add({ name: "  Kavya   Rao ", type: "doctor", phone: "+91 98765 00002", opCharges: "0500", hospitalId: B.id, modifiedBy: [{ user: "Someone Else" }], passwordKeepIat: 5 });
  const row = await M("Staff").findById(s._id).lean();
  assert.deepEqual([row.name, row.type, row.phone, row.opCharges, String(row.hospitalId)], ["Kavya Rao", "Doctor", "9876500002", "500", A.id]);
  assert.match(row.id, /^EMP\d{4}$/); assert.equal(row.passwordKeepIat, undefined);
  assert.equal(row.modifiedBy.length, 1); assert.notEqual(row.modifiedBy[0].user, "Someone Else");
  assert.equal(s.password, undefined);
  const many = await Promise.all([1, 2, 3, 4].map(() => add()));
  assert.equal(new Set(many.map((m) => m.id)).size, 4);
});

test("one login ID belongs to one person, however it is typed", async () => {
  const s = await add({ userId: "Ravi.K" });
  for (const userId of ["ravi.k", "RAVI.K", " Ravi.K "]) {
    const r = await A.post("/api/staff", details({ userId }), ADMIN);
    assert.equal(r.status, 409, userId); assert.ok(r.body.errors.userId);
  }
  const other = await add();
  const r = await A.put(`/api/staff/${other.id}`, { userId: "ravi.K" }, ADMIN);
  assert.equal(r.status, 409); assert.doesNotMatch(r.body.message, /E11000/);
  assert.equal((await A.put(`/api/staff/${s.id}`, { userId: "Ravi.K", name: "Ravi Kumar" }, ADMIN)).status, 200);
  const both = await Promise.all([1, 2].map(() => A.post("/api/staff", details({ userId: "same.time" }), ADMIN)));
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
  assert.equal((await login("ravi.k")).status, 200); assert.equal((await login(" RAVI.K ")).status, 200);
});

test("the same login ID works in two hospitals, each with its own password", async () => {
  for (const [H, password] of [[A, "Hospital#AA1"], [B, "Hospital#BB1"], [C, "Hospital#CC1"]]) {
    assert.equal((await H.post("/api/staff", details({ userId: "frontdesk", password }), ADMIN)).status, 201);
  }
  assert.equal((await login("frontdesk", "Hospital#AA1", "hosp-a")).status, 200);
  assert.equal((await login("frontdesk", "Hospital#BB1", "hosp-b")).status, 200);
  assert.equal((await login("frontdesk", "Hospital#CC1", "clinic-c")).status, 200);
  assert.equal((await login("frontdesk", "Hospital#AA1", "hosp-b")).status, 400);
});

test("editing checks only what changed and keeps old records workable", async () => {
  const s = await add();
  for (const bad of [{ name: " " }, { phone: "1" }, { type: "Wizard" }, { opCharges: "-1" }]) assert.equal((await A.put(`/api/staff/${s.id}`, bad, SU)).status, 400, JSON.stringify(bad));
  await M("Staff").updateOne({ _id: s._id }, { $set: { phone: "12", email: "old" } });
  const r = await A.put(`/api/staff/${s.id}`, { name: "New Name", phone: "12", email: "old", position: "Senior nurse" }, ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.position, "Senior nurse");
  assert.equal((await A.put(`/api/staff/${s.id}`, { type: "Doctor" }, ADMIN)).status, 403);
  assert.equal((await A.put(`/api/staff/${s.id}`, { type: "MO" }, SU)).body.type, "MO");
});

test("passwords need 8 characters and a reset signs the person out", async () => {
  const s = await add();
  const { token } = (await login(s.userId)).body;
  assert.equal((await A.put(`/api/staff/${s.id}/reset-password`, { newPassword: "seven77" }, ADMIN)).status, 400);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await A.put(`/api/staff/${s.id}/reset-password`, { newPassword: "Another#123" }, ADMIN)).status, 200);
  assert.equal((await A.get("/api/staff", { token })).status, 401);
  assert.equal((await login(s.userId)).status, 400); assert.equal((await login(s.userId, "Another#123")).status, 200);
});

test("an inactive person is signed out, cannot sign in and leaves the shift", async () => {
  const s = await add();
  const { token } = (await login(s.userId)).body;
  await A.post("/api/shifts", { shiftName: "Leaver shift", startTime: "09:00", endTime: "17:00" }, HR);
  const put = await A.post("/api/shifts/move-employee", { employee: { id: s.id }, toShiftName: "Leaver shift" }, HR);
  assert.equal(put.body.find((x) => x.shiftName === "Leaver shift").employees[0].name, s.name);
  assert.equal((await A.put(`/api/staff/${s.id}/status`, { status: "Inactive" }, ADMIN)).body.active, false);
  assert.equal((await A.get("/api/staff", { token })).status, 401); assert.equal((await login(s.userId)).status, 403);
  assert.equal((await M("Shift").findOne({ shiftName: "Leaver shift" }).lean()).employees.length, 0);
  assert.equal((await A.post("/api/shifts/move-employee", { employee: { id: s.id }, toShiftName: "Leaver shift" }, HR)).status, 400);
  assert.equal((await A.put(`/api/staff/${s.id}/status`, { status: "maybe" }, ADMIN)).status, 400);
  assert.equal((await A.put(`/api/staff/${s.id}`, { active: true }, ADMIN)).status, 200); assert.equal((await login(s.userId)).status, 200);
});

test("nobody can lock themself out, and one SuperAdmin always stays", async () => {
  const me = A.staff.SuperAdmin.id;
  assert.equal((await A.del(`/api/staff/${me}`, SU)).status, 400);
  assert.equal((await A.put(`/api/staff/${me}/status`, { active: false }, SU)).status, 400);
  assert.equal((await A.put(`/api/staff/${me}`, { type: "Nurse" }, SU)).status, 400);
  assert.equal((await A.put(`/api/staff/${me}`, { active: false }, SU)).status, 400);
  const second = await add({ type: "SuperAdmin" }, SU);
  const { token } = (await login(second.userId)).body;
  assert.equal((await A.put(`/api/staff/${me}/status`, { active: false }, { token })).status, 200);
  assert.equal((await A.put(`/api/staff/${me}/status`, { active: true }, { token })).status, 200);
  assert.equal((await A.del(`/api/staff/${second.id}`, SU)).status, 200);
});

test("only someone with no work on record can be deleted", async () => {
  const free = await add();
  assert.equal((await A.del(`/api/staff/${free.id}`, ADMIN)).status, 403);
  assert.equal((await A.del(`/api/staff/${free.id}`, SU)).status, 200);
  const doctor = await add({ type: "Doctor", specialization: "General" });
  const p = await A.post("/api/patients", { name: "Synthetic Patient", gender: "Male", age: "40", phone: "9009900001", doctorId: doctor.id, consultantDoctor: doctor.name }, { role: "Receptionist" });
  assert.equal(p.status, 201);
  const r = await A.del(`/api/staff/${doctor.id}`, SU);
  assert.equal(r.status, 409); assert.match(r.body.message, /patient visits/); assert.match(r.body.message, /inactive/);
  assert.ok(await M("Staff").exists({ _id: doctor._id }));
});

test("only managers may add or change staff, and login IDs stay private", async () => {
  for (const role of ["HR Manager", "Nurse", "IT Support", "Doctor"]) assert.equal((await A.post("/api/staff", details(), { role })).status, 403, role);
  assert.equal((await A.post("/api/staff", details({ type: "SuperAdmin" }), ADMIN)).status, 403);
  const seen = (await A.get("/api/staff", NURSE)).body;
  assert.ok(seen.length > 5);
  for (const s of seen) if (s._id !== String(A.staff.Nurse._id)) assert.equal(s.userId, undefined);
  assert.ok((await A.get("/api/staff", ADMIN)).body.every((s) => s.userId));
});

test("leave always waits for approval, and only for oneself unless a manager", async () => {
  const mine = await A.post("/api/leaves", { employeeId: A.staff.Doctor.id, employeeName: "Someone", leaveType: "Casual Leave", from: day(1), to: day(3), status: "Approved" }, NURSE);
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  assert.deepEqual([mine.body.employeeId, mine.body.status, mine.body.numberOfDays], [A.staff.Nurse.id, "Pending", 3]);
  for (const bad of [{ from: day(5), to: day(4) }, { from: "x" }, { leaveType: "" }, { to: day(900) }]) {
    assert.equal((await A.post("/api/leaves", { leaveType: "Casual Leave", from: day(5), to: day(6), ...bad }, NURSE)).status, 400, JSON.stringify(bad));
  }
  const again = await A.post("/api/leaves", { leaveType: "Medical Leave", from: day(3), to: day(4) }, NURSE);
  assert.equal(again.status, 409);
  assert.equal((await A.put(`/api/leaves/${mine.body._id}`, { status: "Approved" }, NURSE)).status, 403);
  assert.equal((await A.put(`/api/leaves/${mine.body._id}`, { leaveReason: "x" }, { role: "Receptionist" })).status, 403);
  assert.equal((await A.del(`/api/leaves/${mine.body._id}`, { role: "Receptionist" })).status, 403);
  assert.ok((await A.get("/api/leaves", { role: "Receptionist" })).body.every((l) => l.employeeId === A.staff.Receptionist.id));
  assert.equal((await A.get(`/api/leaves/staff/${A.staff.Nurse.id}`, { role: "Receptionist" })).status, 403);
  const ok = await A.put(`/api/leaves/${mine.body._id}`, { status: "Approved" }, HR);
  assert.equal(ok.body.status, "Approved"); assert.equal(ok.body.modifiedBy.at(-1).user, A.staff["HR Manager"].name);
  assert.equal((await A.del(`/api/leaves/${mine.body._id}`, NURSE)).status, 409);
  const cancel = await A.post("/api/leaves", { leaveType: "Casual Leave", from: day(20), to: day(20) }, NURSE);
  assert.equal((await A.get("/api/leaves/mine", NURSE)).body.length, 2);
  assert.equal((await A.del(`/api/leaves/${cancel.body._id}`, NURSE)).status, 200);
});

test("an HR manager files leave for others but cannot approve their own", async () => {
  const forOther = await A.post("/api/leaves", { employeeId: A.staff.Pharmacist.id, leaveType: "Medical Leave", from: day(1), to: day(1) }, HR);
  assert.equal(forOther.body.employeeId, A.staff.Pharmacist.id);
  const own = await A.post("/api/leaves", { leaveType: "Casual Leave", from: day(1), to: day(1) }, HR);
  assert.equal((await A.put(`/api/leaves/${own.body._id}`, { status: "Approved" }, HR)).status, 403);
  assert.equal((await A.put(`/api/leaves/${own.body._id}`, { status: "Approved" }, ADMIN)).status, 200);
  assert.equal((await A.put(`/api/leaves/${own.body._id}`, { status: "Maybe" }, ADMIN)).status, 400);
  const two = await Promise.all([1, 2].map(() => A.post("/api/leaves", { leaveType: "Casual Leave", from: day(40), to: day(41) }, { role: "Accountant" })));
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
});

test("shifts keep right names, one shift per person and are not deleted with people in them", async () => {
  const s = await add();
  const make = (o) => A.post("/api/shifts", { shiftName: "Morning ward", startTime: "08:00", endTime: "14:00", ...o }, HR);
  const a = await make(); assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal((await make({ shiftName: "morning WARD" })).status, 409); assert.equal((await make({ shiftName: "" })).status, 400);
  assert.equal((await make({ shiftName: "X1", startTime: "25:00" })).status, 400); assert.equal((await make({ shiftName: "X2", endTime: "08:00" })).status, 400);
  const b = await make({ shiftName: "Evening ward", startTime: "14:00", endTime: "20:00" });
  const put = (id) => A.post(`/api/shifts/${id}/assign-employee`, { employee: { id: s.id, name: "Wrong name" } }, HR);
  await put(a.body.id); const r = await put(b.body.id);
  assert.deepEqual(r.body.filter((x) => x.employees.some((e) => e.id === s.id)).map((x) => x.shiftName), ["Evening ward"]);
  assert.equal(r.body.find((x) => x.shiftName === "Evening ward").employees[0].name, s.name);
  assert.equal((await A.post(`/api/shifts/${a.body.id}/assign-employee`, { employee: { id: "nobody" } }, HR)).status, 404);
  await A.put(`/api/staff/${s.id}`, { name: "Renamed Worker" }, ADMIN);
  assert.equal((await M("Shift").findOne({ id: b.body.id }).lean()).employees[0].name, "Renamed Worker");
  assert.equal((await A.put(`/api/shifts/${b.body.id}`, { startTime: "15:00", employees: [], hospitalId: B.id }, HR)).body.employees.length, 1);
  assert.equal((await A.del(`/api/shifts/${b.body.id}`, HR)).status, 409); assert.equal((await A.del(`/api/shifts/${a.body.id}`, HR)).status, 200);
  assert.equal((await A.post("/api/shifts", { shiftName: "Mine", startTime: "08:00", endTime: "14:00" }, NURSE)).status, 403);
});

test("holidays need a name and a date, once each, with the right weekday", async () => {
  const r = await A.post("/api/holidays", { occasion: " Republic  Day ", holidayDate: "2027-01-26", day: "Funday" }, HR);
  assert.deepEqual([r.status, r.body.occasion, r.body.day], [201, "Republic Day", "Tuesday"]);
  assert.equal((await A.post("/api/holidays", { occasion: "republic day", holidayDate: "2027-01-26" }, HR)).status, 409);
  assert.equal((await A.post("/api/holidays", { occasion: "", holidayDate: "2027-01-26" }, HR)).status, 400);
  assert.equal((await A.post("/api/holidays", { occasion: "X", holidayDate: "2027-02-31" }, HR)).status, 400);
  const e = await A.put(`/api/holidays/${r.body._id}`, { holidayDate: "2027-01-27" }, HR);
  assert.deepEqual([e.body.day, e.body.occasion], ["Wednesday", "Republic Day"]);
  assert.equal((await A.del(`/api/holidays/${r.body._id}`, NURSE)).status, 403); assert.equal((await A.del(`/api/holidays/${r.body._id}`, HR)).status, 200);
});

test("a department needs no head, has one name, and stays while people are in it", async () => {
  const r = await A.post("/api/departments", { name: "Orthopaedics" }, HR);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await A.post("/api/departments", { name: " orthopaedics " }, HR)).status, 409); assert.equal((await A.post("/api/departments", { name: " " }, HR)).status, 400);
  const s = await add({ department: "Orthopaedics" });
  const doctor = await add({ type: "Doctor", specialization: "Orthopaedics" });
  await A.put(`/api/departments/${r.body._id}`, { name: "Bone and Joint", hod_name: s.name }, HR);
  assert.equal((await M("Staff").findById(s._id).lean()).department, "Bone and Joint");
  const kept = await M("Staff").findById(doctor._id).lean();
  assert.deepEqual([kept.department, kept.specialization], ["Bone and Joint", "Orthopaedics"]);
  await A.put(`/api/staff/${s.id}`, { name: "Head Renamed" }, ADMIN);
  assert.equal((await M("Department").findById(r.body._id).lean()).hod_name, "Head Renamed");
  assert.equal((await A.del(`/api/departments/${r.body._id}`, HR)).status, 409);
  await A.put(`/api/staff/${s.id}`, { department: "" }, ADMIN); await A.put(`/api/staff/${doctor.id}`, { department: "" }, ADMIN);
  assert.equal((await A.del(`/api/departments/${r.body._id}`, HR)).status, 200);
});

test("doctor numbers count their own bills by the Reports rules", async () => {
  const d = await add({ type: "Doctor", specialization: "General", opCharges: "500" });
  const other = await add({ type: "Doctor", specialization: "General" });
  const p = (await A.post("/api/patients", { name: "Count Me", gender: "Male", age: "40", phone: "9009900002", doctorId: d.id, consultantDoctor: d.name }, { role: "Receptionist" })).body;
  const now = new Date(), by = [{ user: "x", type: "Receptionist" }], hospitalId = A.h._id;
  const bill = (o) => ({ hospitalId, patientId: p._id, patientName: "Count Me", date: now.toISOString(), doctorData: { id: d.id, name: d.name }, modifiedBy: by, paymentStatus: "Paid", ...o });
  const C = M("Consultation");
  await C.collection.insertMany([
    bill({ receiptId: "C1", items: [{ name: "Consultation", charges: 500, quantity: 1 }], totalAmount: 500, createdAt: now }),
    bill({ receiptId: "C2", items: [{ name: "Consultation", charges: 500, quantity: 1 }], totalAmount: 500, createdAt: now, cancelledAt: now }),
    bill({ receiptId: "C3", items: [{ name: "Consultation", charges: 700, quantity: 1 }], totalAmount: 700, createdAt: now, doctorData: { id: other.id, name: other.name } }),
  ]);
  await M("DiagnosticsReceipt").collection.insertMany([
    { hospitalId, type: "lab-sale", receiptId: "L1", patientName: "Count Me", totalAmount: 900, items: [{ name: "CBC", price: 900 }], doctorData: { name: `Dr. ${d.name}` }, createdAt: now, paymentStatus: "Paid" },
    { hospitalId, type: "lab-sale-return", receiptId: "L2", originalReceiptId: "L1", patientName: "Count Me", totalAmount: 200, items: [{ name: "CBC", price: 200 }], doctorData: { id: d.id, name: d.name }, createdAt: now },
  ]);
  const url = (id, from = day(), to = day()) => `/api/staff/${id}/activity?startDate=${from}&endDate=${to}`;
  const r = await A.get(url(d.id), ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.visits, r.body.patients, r.body.income.consultation, r.body.income.lab, r.body.income.total, r.body.billCount], [1, 1, 500, 700, 1200, 3]);
  const reports = (await A.get(`/api/accounts/reports?startDate=${day()}&endDate=${day()}`, ADMIN)).body.doctors.find((x) => x.doctor.includes(d.name));
  assert.equal(reports.total, r.body.income.total);
  assert.equal((await A.get(url(d.id, day(-9), day(-8)), ADMIN)).body.income.total, 0);
  assert.equal((await A.get(url(d.id), NURSE)).status, 403); assert.equal((await A.get(url(A.staff.Nurse.id), ADMIN)).status, 404);
  assert.equal((await A.get(url(d.id, day(), day(-1)), ADMIN)).status, 400);
  assert.equal((await B.get(url(d.id), ADMIN)).status, 404);
});

test("a shift cannot take the shown name of one of the first shifts", async () => {
  await A.post("/api/shifts", { shiftName: "NoonShifts", startTime: "14:00", endTime: "22:00" }, HR);
  assert.equal((await A.post("/api/shifts", { shiftName: "Noon shift", startTime: "09:00", endTime: "17:00" }, HR)).status, 409);
  const other = await A.post("/api/shifts", { shiftName: "Evening OPD", startTime: "17:00", endTime: "21:00" }, HR);
  assert.equal(other.status, 201);
  assert.equal((await A.put(`/api/shifts/${other.body.id}`, { shiftName: "noon shifts" }, HR)).status, 409);
  assert.equal((await A.put(`/api/shifts/${other.body.id}`, { shiftName: "Evening OPD", endTime: "20:30" }, HR)).status, 200);
});

test("IT Support sets a new password for staff, but not for an Admin or SuperAdmin", async () => {
  const IT = { role: "IT Support" }, reset = (id, as = IT) => A.put(`/api/staff/${id}/reset-password`, { newPassword: "Forgotten#1" }, as);
  const s = await add({ dateOfBirth: "1990-01-01" });
  const list = (await A.get("/api/staff", IT)).body.find((x) => x.id === s.id);
  assert.equal(list.userId, s.userId); assert.equal(list.dateOfBirth, undefined); assert.equal(list.password, undefined);
  const done = await reset(s.id);
  assert.equal(done.status, 200); assert.deepEqual(Object.keys(done.body), ["message"]);
  assert.equal((await login(s.userId)).status, 400); assert.equal((await login(s.userId, "Forgotten#1")).status, 200);
  const boss = await add({ type: "Admin" }), owner = await add({ type: "SuperAdmin" }, SU);
  for (const id of [boss.id, owner.id, A.staff.SuperAdmin.id]) assert.equal((await reset(id)).status, 403);
  assert.equal((await login(boss.userId)).status, 200);
  assert.equal((await A.put(`/api/staff/${s.id}`, { type: "Admin" }, IT)).status, 403);
  assert.equal((await A.put(`/api/staff/${s.id}/status`, { active: false }, IT)).status, 403);
  assert.equal((await A.del(`/api/staff/${s.id}`, IT)).status, 403);
  for (const as of [HR, NURSE]) assert.equal((await reset(s.id, as)).status, 403);
});
