// Patients over the API: registering, duplicates, searching, editing, deleting and the public link
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; });
test.after(async () => { await env.stop(); });

const R = { role: "Receptionist" }, ADMIN = { role: "Admin" };
const M = (name) => A.db.model(name);
const details = (o = {}) => {
  const k = ++n;
  return { name: `Synthetic Person ${k}`, gender: "Female", age: "30", phone: `90077${String(k).padStart(5, "0")}`, doctorId: "d-pat", consultantDoctor: "Dr Synthetic", ...o };
};
const register = (o) => A.post("/api/patients", details(o), R);
const find = async (text) => (await A.get(`/api/patients?limit=100&search=${encodeURIComponent(text)}`, R));
const umrs = async (text) => { const r = await find(text); assert.equal(r.status, 200, text); return r.body.patients.map((p) => p.UMRNo); };

test("wrong details are refused with a reason for each one", async () => {
  for (const [bad, key] of [[{ name: "   " }, "name"], [{ gender: "x" }, "gender"], [{ age: "999" }, "age"], [{ age: "-1" }, "age"], [{ age: "" }, "age"], [{ phone: "12" }, "phone"], [{ email: "not-an-email" }, "email"], [{ emergency_phone: "abc" }, "emergency_phone"], [{ emergency_email: "nope" }, "emergency_email"]]) {
    const r = await register(bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.ok(r.body.errors[key], key);
  }
});

test("details are tidied, and who registered comes from the login", async () => {
  const phone = `90066${String(++n).padStart(5, "0")}`;
  const r = await register({ name: "  Kavya   Reddy ", gender: "female", age: 0, phone: `+91 ${phone.slice(0, 5)} ${phone.slice(5)}`, emergency_email: "a@b.in", registered_by: "Someone Else", registration_date: "2001-01-01", publicRegistrationKey: "x", modifiedBy: [{ user: "Someone Else" }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const p = await M("Patient").findById(r.body._id).lean();
  assert.deepEqual([p.name, p.gender, p.age, p.phone, p.emergency_email], ["Kavya Reddy", "Female", "0", phone, "a@b.in"]);
  assert.notEqual(p.registered_by, "Someone Else");
  assert.equal(p.modifiedBy.length, 1); assert.notEqual(p.modifiedBy[0].user, "Someone Else");
  assert.ok(p.registration_date.startsWith("20") && !p.registration_date.startsWith("2001"));
  assert.equal(p.publicRegistrationKey, undefined);
  assert.equal(p.postal_code, undefined); assert.equal(p.state, undefined);
  assert.ok(r.body.initialVisit); assert.equal(r.body.visitFailed, false);
});

test("the same person is noticed, a relative on the same number is not", async () => {
  const first = details();
  const one = await A.post("/api/patients", first, R);
  const again = await A.post("/api/patients", { ...first, name: ` ${first.name.toUpperCase()} `, phone: `0${first.phone}` }, R);
  assert.equal(again.status, 409); assert.equal(again.body.code, "PATIENT_EXISTS");
  assert.equal(again.body.matches[0].UMRNo, one.body.UMRNo);
  assert.equal((await A.post("/api/patients", { ...first, name: "Synthetic Relative" }, R)).status, 201);
  assert.equal((await A.post("/api/patients", { ...first, allowSamePatient: true }, R)).status, 201);
  assert.equal((await A.get(`/api/patients/phone/${encodeURIComponent(`+91 ${first.phone}`)}`, R)).body.length, 3);
});

test("search copes with symbols, +91, spaces and names in any order", async () => {
  const p = details({ name: "Synthetic Venkata (Bunny) Rao" });
  const { UMRNo } = (await A.post("/api/patients", p, R)).body;
  const ph = p.phone;
  for (const text of ["Venkata (", "Synthetic Rao (", "rao venkata", "venkata  rao", "Rao Bunny", ph, `+91${ph}`, `+91 ${ph.slice(0, 5)} ${ph.slice(5)}`, `0${ph}`, ph.slice(-6), UMRNo, UMRNo.toLowerCase()]) {
    assert.ok((await umrs(text)).includes(UMRNo), text);
  }
  for (const text of ["+91", "((", "[a", "**", "\\"]) assert.equal((await find(text)).status, 200, text);
  assert.ok(!(await umrs("Venkata Zzz")).includes(UMRNo));
  // The OPD queue and the admissions list search the same way.
  for (const url of ["/api/prescriptions/queue", "/api/ip-admissions"]) {
    for (const text of ["Venkata (", "[a"]) {
      assert.equal((await A.get(`${url}?page=1&limit=10&search=${encodeURIComponent(text)}`, R)).status, 200, `${url} ${text}`);
    }
  }
  const visits = (await A.get(`/api/prescriptions/queue?page=1&limit=10&search=${encodeURIComponent("rao venkata")}`, R)).body;
  assert.ok(JSON.stringify(visits).includes(UMRNo));
  const others = (await A.get("/api/prescriptions/queue?page=1&limit=10&search=Venkata%20Zzz", R)).body;
  assert.ok(!JSON.stringify(others).includes(UMRNo));
});

test("pages never repeat or miss a patient registered at the same moment", async () => {
  const at = "2026-01-05T05:00:00.000Z";
  const base = await M("Patient").findOne().lean();
  await M("Patient").insertMany(Array.from({ length: 25 }, (_, i) => ({ hospitalId: base.hospitalId, UMRNo: `PAGE${i}`, name: "Synthetic Pager", gender: "Male", age: "40", phone: "9005500000", registration_date: at })));
  const page = async (k) => (await A.get(`/api/patients?search=Synthetic%20Pager&limit=10&page=${k}`, R)).body.patients.map((p) => p.UMRNo);
  const all = [...await page(1), ...await page(2), ...await page(3)];
  assert.equal(all.length, 25); assert.equal(new Set(all).size, 25);
});

test("editing keeps the history and cannot rewrite who registered", async () => {
  const p = (await register()).body;
  const put = (body) => A.put(`/api/patients/${p._id}`, body, R);
  for (const bad of [{ phone: "12" }, { name: " " }, { age: "200" }, { email: "x" }, { emergency_email: "x" }]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await put({ email: "a@b.in", registered_by: "Someone Else", modifiedBy: [], registration_date: "2001-01-01" })).status, 200);
  assert.equal((await put({ email: "", city: "Hanamkonda" })).status, 200);
  const saved = await M("Patient").findById(p._id).lean();
  assert.equal(saved.email, ""); assert.equal(saved.city, "Hanamkonda");
  assert.equal(saved.modifiedBy.length, 3);
  assert.equal(saved.registered_by, p.registered_by); assert.equal(saved.registration_date, p.registration_date);
  // An old record with an odd number can still have something else corrected.
  await M("Patient").updateOne({ _id: p._id }, { $set: { phone: "12" } });
  assert.equal((await put({ phone: "12", city: "Warangal" })).status, 200);
});

test("only an unused registration can be deleted, and it is written down", async () => {
  const p = (await register()).body;
  assert.equal((await A.del(`/api/patients/${p._id}`, { role: "Doctor" })).status, 403);
  assert.equal((await A.del(`/api/patients/${p._id}`, R)).status, 200);
  assert.equal(await M("Patient").countDocuments({ _id: p._id }), 0);
  assert.equal(await M("Prescription").countDocuments({ patientId: p._id }), 0);

  const seen = (await register()).body;
  await M("Prescription").updateOne({ patientId: seen._id }, { $set: { symptoms: "Fever" } });
  const no = await A.del(`/api/patients/${seen._id}`, ADMIN);
  assert.equal(no.status, 409); assert.match(no.body.message, /visits with notes/);

  const billed = (await register()).body;
  await A.post("/api/consultations", { patientId: billed.UMRNo, patientName: billed.name, items: [{ name: "Dr Synthetic", charges: 500, quantity: 1 }], totalAmount: 500, baseTotalAmount: 500, discount: 0, paymentStatus: "Paid", paymentType: "cash", type: "consultation" }, R);
  assert.match((await A.del(`/api/patients/${billed._id}`, ADMIN)).body.message, /consultation bills/);
  assert.equal(await M("Patient").countDocuments({ _id: { $in: [seen._id, billed._id] } }), 2);
});

test("an outside report shows who really uploaded it", async () => {
  const p = (await register()).body;
  const r = await A.post(`/api/patients/${p._id}/outside-reports`, { url: "https://files.test/a.pdf", name: "Old scan", uploadedBy: "Someone Else" }, R);
  assert.equal(r.status, 201); assert.notEqual(r.body.outsideReport.uploadedBy, "Someone Else");
  assert.equal((await A.del(`/api/patients/${p._id}`, ADMIN)).status, 409);
});

test("a returning patient who uses the public link joins today's list once", async () => {
  const { addReturningPatientToToday, validatePublicOpPayload } = require("../../utils/publicOpRegistration");
  const p = await M("Patient").findById((await register({ doctorId: undefined })).body._id).lean();
  const add = () => addReturningPatientToToday(A.db, { hospitalId: p.hospitalId, patient: p, doctor: { id: "d-pub", name: "Dr Synthetic" } });
  assert.equal(await add(), "Dr Synthetic"); assert.equal(await add(), "Dr Synthetic");
  assert.equal(await M("Prescription").countDocuments({ patientId: p._id, doctorId: "d-pub" }), 1);
  const other = validatePublicOpPayload({ name: "A B", gender: "Other", age: 3, phone: "9000011111", doctorId: "d" });
  assert.equal(other.ok, true); assert.equal(other.data.gender, "Other"); assert.equal(other.data.postal_code, "");
});
