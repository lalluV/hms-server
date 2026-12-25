// Inpatient end to end over the API: wards, admission, transfer, final bill, refund, discharge
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; });
test.after(async () => { await env.stop(); });

const as = (role) => ({ role });
const R = as("Receptionist"), D = as("Doctor");
const day = (back = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - back * 864e5));
const makeWard = async (price = 1500, beds = ["B1", "B2"], o = {}) => {
  const wardId = `IW${++n}`;
  const body = { wardId, wardName: `Ipd Ward ${n}`, price, status: "active", beds: beds.map((bed) => ({ bed, status: "Empty" })), ...o };
  const r = await A.post("/api/wards", body);
  return { ...body, status: r.status, message: r.body.message };
};
const admit = async (ward, bed = "B1", o = {}) => {
  const k = ++n;
  const r = await A.post("/api/ip-admissions", { name: `Synthetic Ipd ${k}`, gender: "Female", age: "44", phone: `90077${String(k).padStart(5, "0")}`, doctorId: "d1", consultantDoctor: "Dr Synthetic", wardId: ward?.wardId, wardName: ward?.wardName, selectedBed: ward ? bed : undefined, ...o }, D);
  return { status: r.status, message: r.body.message, id: r.body.admission?._id, umr: r.body.patient?.UMRNo };
};
const stay = (id) => A.db.model("IPAdmission").findById(id).lean();
const wardDoc = (w) => A.db.model("Ward").findOne({ wardId: w.wardId, hospitalId: A.h._id }).lean();
const finals = (id) => A.db.model("AdvanceReceipt").find({ admissionId: String(id), receiptType: "Final Bill" }).lean();
const advance = (a, amount, o = {}) => A.post("/api/advance-receipts", { receiptId: `ADV-${++n}`, patientId: a.umr, admissionId: String(a.id), visitType: "IP", type: "advance", receiptType: "Advance", advanceAmount: amount, paymentMethod: "cash", paymentStatus: "Paid", ...o }, R);
const discharge = (a, bill, o = {}, role = R) => A.post(`/api/ip-admissions/${a.id}/discharge`, { dischargeDate: day(), paymentStatus: "Paid", ...(bill ? { finalBill: { receiptId: `R${++n}`, paymentMethod: "cash", paymentStatus: "Paid", ...bill } } : {}), ...o }, role);
const cashSummary = async () => (await A.get(`/api/accounts/summary?startDate=${day()}&endDate=${day()}`, as("Accountant"))).body.money;

test("a ward needs a name, a price and its own bed names", async () => {
  assert.equal((await makeWard(1500, ["B1"], { wardName: "  " })).status, 400);
  assert.equal((await makeWard(-5)).status, 400);
  assert.equal((await makeWard("abc")).status, 400);
  assert.equal((await makeWard(1500, [])).status, 400);
  assert.equal((await makeWard(1500, ["B1", "b1"])).status, 400);
  const w = await makeWard(1500, ["B1"]); assert.equal(w.status, 201);
  assert.equal((await makeWard(1500, ["B1"], { wardName: w.wardName.toUpperCase() })).status, 409);
  const fake = await makeWard(1500, ["B1"], { beds: [{ bed: "B1", status: "Occupied", name: "Nobody", UMRNo: "X" }] });
  const bed = (await wardDoc(fake)).beds[0]; assert.equal(bed.status, "Empty"); assert.ok(!bed.name);
});

test("renaming a ward renames it on open stays and keeps the patient in the bed", async () => {
  const w = await makeWard(), a = await admit(w);
  const name = `${w.wardName} New`;
  assert.equal((await A.put(`/api/wards/${w.wardId}`, { wardName: name })).status, 200);
  assert.equal((await stay(a.id)).wardName, name);
  assert.equal((await wardDoc(w)).beds[0].UMRNo, a.umr);
});

test("a stay entered late is charged from the admission date at the ward's price", async () => {
  const w = await makeWard(1500);
  const a = await admit(w, "B1", { admissionDate: day(3), transfers: [{ price: 1, transferDate: day(), wardId: w.wardId, wardName: w.wardName }], bedPrice: 1 });
  const [first] = (await stay(a.id)).transfers;
  assert.equal(first.price, 1500); assert.equal(first.transferDate, day(3));
  const later = await admit(w, "B2", { admissionDate: day(-5) });
  assert.equal(later.status, 400); assert.match(later.message, /future/);
  assert.equal((await wardDoc(w)).beds[1].status, "Empty");
});

test("correcting the admission date also corrects the ward charges", async () => {
  const w = await makeWard(), a = await admit(w);
  const r = await A.put(`/api/ip-admissions/${a.id}/era`, { admissionDate: day(2) }, D);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await stay(a.id)).transfers[0].transferDate, day(2));
});

test("a transfer uses the new ward's price and a sensible date", async () => {
  const w = await makeWard(1000), icu = await makeWard(6000);
  const a = await admit(w, "B1", { admissionDate: day(3) });
  const move = (date, o = {}) => A.post(`/api/ip-admissions/${a.id}/transfer-bed`, { toWardId: icu.wardId, toWardName: "x", toBed: "B1", price: 1, transferDate: date, ...o }, as("Nurse"));
  assert.equal((await move(day(-1))).status, 400);
  assert.equal((await move(day(5))).status, 400);
  assert.equal((await move(day(1), { toWardId: "NOWARD" })).status, 404);
  assert.equal((await move(day(1))).status, 200);
  const row = await stay(a.id);
  assert.equal(row.transfers.length, 2); assert.equal(row.transfers[1].price, 6000); assert.equal(row.transfers[1].wardName, icu.wardName);
  assert.equal((await wardDoc(w)).beds[0].status, "Empty");
  const bed = (await wardDoc(icu)).beds[0]; assert.equal(bed.status, "Occupied"); assert.equal(String(bed.age), "44"); assert.equal(bed.gender, "Female");
  assert.equal((await discharge(a, null, { dischargeDate: day(2) })).status, 400);
});

test("ward history cannot be rewritten and nurses cannot set the bill", async () => {
  const w = await makeWard(), a = await admit(w);
  await A.put(`/api/ip-admissions/${a.id}`, { transfers: [], finalBillAmount: 5, discount: 900 }, as("Nurse"));
  const row = await stay(a.id);
  assert.equal(row.transfers.length, 1); assert.notEqual(row.finalBillAmount, 5); assert.notEqual(row.discount, 900);
});

test("a bill that cannot be saved does not discharge the patient", async () => {
  const w = await makeWard(1500), a = await admit(w);
  const bad = [
    { totalBill: 1500, totalPaid: 0, discount: 9999, insurance: 0, advanceAmount: 0 },
    { totalBill: 1500, totalPaid: 0, discount: -5, insurance: 0, advanceAmount: 1505 },
    { totalBill: 1500, totalPaid: 0, discount: 0, insurance: 0, advanceAmount: -500 },
  ];
  for (const bill of bad) assert.equal((await discharge(a, bill)).status, 400);
  assert.equal((await discharge(a, null, { dischargeDate: day(-2) })).status, 400);
  assert.equal((await stay(a.id)).patient_status, "Admitted");
  assert.equal((await wardDoc(w)).beds[0].status, "Occupied"); assert.equal((await finals(a.id)).length, 0);
});

test("an out-of-date bill is questioned before the patient is discharged", async () => {
  const w = await makeWard(1500), a = await admit(w);
  assert.equal((await advance(a, 1000)).status, 201);
  const old = { totalBill: 1500, totalPaid: 0, discount: 0, insurance: 0, advanceAmount: 1500 };
  const r = await discharge(a, old);
  assert.equal(r.status, 409); assert.equal(r.body.code, "BILL_CHANGED");
  assert.equal((await stay(a.id)).patient_status, "Admitted");
  const ok = await discharge(a, { ...old, totalPaid: 1000, advanceAmount: 500 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.match(ok.body.finalBill.billNumber, /^BILL-\d{4}-\d{5}$/);
});

test("discharging twice at once makes one final bill and frees the bed", async () => {
  const w = await makeWard(1500), a = await admit(w);
  const bill = { totalBill: 1500, totalPaid: 0, discount: 100, insurance: 0, advanceAmount: 1400 };
  const rs = await Promise.all([1, 2, 3].map(() => discharge(a, { ...bill })));
  assert.ok(rs.some((r) => r.status === 200), JSON.stringify(rs.map((r) => r.body)));
  const saved = await finals(a.id); assert.equal(saved.length, 1); assert.equal(saved[0].advanceAmount, 1400);
  assert.equal((await wardDoc(w)).beds[0].status, "Empty");
  const again = await A.post("/api/advance-receipts", { ...bill, receiptId: "again", receiptType: "Final Bill", patientId: a.umr, admissionId: String(a.id) }, R);
  assert.equal(again.status, 200); assert.equal((await finals(a.id)).length, 1);
});

test("extra advance is given back and leaves the cash book", async () => {
  const w = await makeWard(1500), a = await admit(w);
  await advance(a, 5000);
  const before = await cashSummary();
  const r = await discharge(a, { totalBill: 1500, totalPaid: 5000, discount: 0, insurance: 0, advanceAmount: -3500 });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.finalBill.advanceAmount, -3500);
  const after = await cashSummary();
  assert.equal(after.out - before.out, 3500, JSON.stringify(after)); assert.equal(after.in, before.in);
});

test("a doctor can discharge first and the desk makes the bill after", async () => {
  const w = await makeWard(1500), a = await admit(w);
  assert.equal((await discharge(a, null, { paymentStatus: "not_applicable" }, D)).status, 200);
  const bill = { totalBill: 1500, totalPaid: 0, discount: 0, insurance: 0, advanceAmount: 1500 };
  assert.equal((await discharge(a, bill, {}, D)).status, 403);
  const r = await discharge(a, bill);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await finals(a.id)).length, 1);
  assert.equal((await stay(a.id)).paymentStatus, "Paid");
});

test("lab and pharmacy staff cannot admit, move or discharge", async () => {
  const w = await makeWard(), a = await admit(w);
  for (const role of ["LabTechnician", "Pharmacist", "HR Manager"]) {
    assert.equal((await A.post("/api/ip-admissions", { name: "X" }, as(role))).status, 403);
    assert.equal((await A.post(`/api/ip-admissions/${a.id}/transfer-bed`, { toWardId: w.wardId, toBed: "B2" }, as(role))).status, 403);
    assert.equal((await discharge(a, null, {}, as(role))).status, 403);
  }
});

test("a discharge without a bill stays on the desk's list until the bill is made", async () => {
  const w = await makeWard(1500), a = await admit(w), old = await admit(w, "B2");
  const list = async (role = R) => (await A.get("/api/ip-admissions?status=Discharged&bill=missing&limit=100", role)).body.admissions.map((s) => String(s._id));
  assert.ok(!(await list()).includes(String(a.id)), "still in hospital");
  for (const s of [a, old]) assert.equal((await discharge(s, null, {}, D)).status, 200);
  assert.ok((await list()).includes(String(a.id)));
  await discharge(a, { totalBill: 1500, totalPaid: 0, discount: 0, insurance: 0, advanceAmount: 1500 });
  // Bills from before the stay was kept on the receipt.
  await A.db.model("AdvanceReceipt").create({ hospitalId: A.h._id, receiptId: "OLD-FINAL", patientId: old.umr, receiptType: "Final Bill", type: "advance", advanceAmount: 1500 });
  const left = await list();
  assert.ok(!left.includes(String(a.id)) && !left.includes(String(old.id)));
});

test("advances get running numbers and a retry does not use one up", async () => {
  const a = await admit(await makeWard());
  const seq = (r) => Number(/^ADV-\d{4}-(\d{5})$/.exec(r.body.receipt?.billNumber || r.body.billNumber)?.[1]);
  const first = await advance(a, 100, { receiptId: "same" }), retry = await advance(a, 100, { receiptId: "same" }), next = await advance(a, 200);
  assert.ok(seq(first) > 0, JSON.stringify(first.body));
  assert.equal(seq(retry), seq(first)); assert.equal(seq(next), seq(first) + 1);
});

test("a patient who refused admission can come back and be admitted from that ER record", async () => {
  const w = await makeWard(1500), phone = `90088${String(++n).padStart(5, "0")}`, name = `Synthetic Refuse ${n}`;
  const refused = (o = {}) => admit(null, "", { name, phone, patient_status: "Refused Admission", dischargeTo: "Against Medical Advice", ernote: "Chest pain", admissionDate: day(2), ...o });
  const list = async () => (await A.get("/api/ip-admissions?status=Refused%20Admission&limit=100", as("Admin"))).body.admissions;
  const row = async (id) => (await list()).find((x) => String(x._id) === String(id));
  const first = await refused(); assert.equal(first.status, 201);
  let r = await row(first.id);
  assert.equal(r.dischargeTo, "Against Medical Advice"); assert.equal(r.laterStay, null); assert.equal(r.active, false);
  assert.equal((await wardDoc(w)).beds[0].status, "Empty");

  // Their own doctor can still find them; a refusal under another doctor stays hidden.
  const find = async (text) => (await A.get(`/api/patients?search=${encodeURIComponent(text)}`, D)).body.patients.map((p) => p.UMRNo);
  assert.deepEqual(await find(name), []);
  const mine = await refused({ name: `${name} Mine`, phone: `90087${String(n).padStart(5, "0")}`, doctorId: A.staff.Doctor.id });
  assert.deepEqual(await find(name), [mine.umr]);

  // The refusal itself is never turned into an admission, moved or discharged.
  const flip = await A.put(`/api/ip-admissions/${first.id}/era`, { patient_status: "Admitted", wardId: w.wardId, selectedBed: "B1" }, D);
  assert.equal(flip.status, 409); assert.equal((await wardDoc(w)).beds[0].status, "Empty");
  assert.equal((await A.put(`/api/ip-admissions/${first.id}/era`, { patient_status: "Refused Admission", dischargeTo: "Home" }, D)).status, 200);
  assert.equal((await discharge(first, null)).status, 409);

  // Another patient's refusal cannot be used, and nobody is created or put in a bed by trying.
  const other = await admit(w, "B2", { refusedAdmissionId: first.id });
  assert.equal(other.status, 409); assert.equal((await wardDoc(w)).beds[1].status, "Empty");
  assert.equal(await A.db.model("Patient").countDocuments({ name: `Synthetic Ipd ${n}` }), 0);

  // Refuses again, then agrees: each visit is its own record.
  const again = await refused({ UMRNo: first.umr, refusedAdmissionId: first.id, admissionDate: day(1) }); assert.equal(again.status, 201);
  assert.equal((await row(first.id)).laterStay.patient_status, "Refused Admission"); assert.equal((await row(again.id)).laterStay, null);
  const back = await admit(w, "B1", { name, phone, UMRNo: first.umr, refusedAdmissionId: again.id, admissionDate: day() });
  assert.equal(back.status, 201); assert.equal(back.umr, first.umr);
  const s = await stay(back.id);
  assert.equal(s.refusedAdmissionId, String(again.id)); assert.equal(s.patient_status, "Admitted");
  assert.equal(s.transfers[0].transferDate, day()); assert.notEqual(s.ipNumber, (await stay(again.id)).ipNumber);
  assert.equal((await stay(again.id)).patient_status, "Refused Admission");
  assert.equal((await row(again.id)).laterStay.ipNumber, s.ipNumber);
});

test("a brought-dead record cannot be used to admit", async () => {
  const w = await makeWard(), phone = `90089${String(++n).padStart(5, "0")}`, name = `Synthetic Dead ${n}`;
  const a = await admit(null, "", { name, phone, patient_status: "Refused Admission", dischargeTo: "Brought Dead" });
  const r = await admit(w, "B1", { name, phone, UMRNo: a.umr, refusedAdmissionId: a.id });
  assert.equal(r.status, 409); assert.match(r.message, /Brought Dead/); assert.equal((await wardDoc(w)).beds[0].status, "Empty");
});
