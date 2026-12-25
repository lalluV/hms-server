// Services end to end over the API: price list, bills, doctor's orders, stays, history totals, cancelling
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; });
test.after(async () => { await env.stop(); });

const as = (role) => ({ role });
const N = as("Nurse"), R = as("Receptionist"), ACC = as("Accountant");
const day = (ahead = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + ahead * 864e5));
const M = (name) => A.db.model(name);
const price = async (name, rate, o = {}) => (await A.post("/api/nurse-desc", { name, rate, category: "Service Charges", ...o })).body;
const patient = async (o = {}) => {
  const k = ++n;
  return (await M("Patient").create({ hospitalId: A.h._id, UMRNo: `UMR-S${k}`, name: `Synthetic Service ${k}`, age: "30", gender: "Male", phone: `90077${String(k).padStart(5, "0")}`, ...o })).toObject();
};
const admit = async (p, procedures = [], o = {}) =>
  (await M("IPAdmission").create({ hospitalId: A.h._id, patientId: p._id, UMRNo: p.UMRNo, patientName: p.name, ipNumber: `IP-S${n}`, patient_status: "Admitted", admissionDate: day(), procedures, ...o })).toObject();
const line = (s, quantity = 1, o = {}) => ({ service_code: s.service_code, name: s.name, rate: s.rate, quantity, ...o });
const bill = (p, items, o = {}, who = N) => A.post("/api/actions", { patientId: p.UMRNo, items, paymentType: "cash", ...o }, who);
const toBill = async (p) => (await A.get(`/api/actions/to-bill/${p.UMRNo}`, N)).body;
const stay = (s) => M("IPAdmission").findById(s._id).lean();
let dressing, stitch;

test("the price list refuses blank, wrong and repeated services and gives each a code", async () => {
  dressing = await price("Wound dressing", 200);
  assert.equal(dressing.service_code, "WOU-001");
  stitch = await price("Suturing", 850.5, { category: "Procedure Charges" });
  const add = (o) => A.post("/api/nurse-desc", { name: "Test", rate: 10, category: "Service Charges", ...o });
  for (const bad of [{ name: " " }, { category: "" }, { rate: "" }, { rate: "abc" }, { rate: -1 }, { rate: 1e9 }, { rate: undefined }]) {
    assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await add({ name: "wound  DRESSING" })).status, 409);
  assert.equal((await add({ service_code: "wou-001" })).status, 409);
  assert.equal((await A.post("/api/nurse-desc", { name: "By nurse", rate: 5, category: "Service Charges" }, N)).status, 403);
});

test("a price change is recorded, and a removed service stays on old bills only", async () => {
  const s = await price("Oxygen per hour", 100), p = await patient();
  const old = (await bill(p, [line(s)])).body;
  assert.equal((await A.put(`/api/nurse-desc/${s._id}`, { rate: 120, active: false, hospitalId: "x" })).status, 200);
  assert.equal((await bill(p, [line(s)])).status, 409, "old price");
  assert.equal((await bill(p, [line({ ...s, rate: 120 })])).status, 201);
  assert.equal((await A.put(`/api/nurse-desc/${s._id}`, { name: "Suturing" })).status, 409);
  assert.equal((await A.del(`/api/nurse-desc/${s._id}`)).status, 200);
  assert.equal((await A.del(`/api/nurse-desc/${s._id}`)).status, 404);
  assert.ok(!(await A.get("/api/nurse-desc", N)).body.some((x) => x._id === s._id));
  assert.equal((await bill(p, [line({ ...s, rate: 120 })])).status, 400);
  assert.equal((await A.get(`/api/actions/${old._id}`, R)).body.items[0].name, "Oxygen per hour");
  assert.equal((await price("Oxygen per hour", 90)).rate, 90, "the name can be used again");
});

test("a clinic without inpatients still has its services", async () => {
  const D = await env.makeHospital("clinic-op", "shared", { subscriptionPlan: "basic" });
  assert.equal((await D.post("/api/nurse-desc", { name: "ECG", rate: 300, category: "Service Charges" })).status, 201);
  assert.equal((await D.get("/api/nurse-desc", N)).body.length, 1);
});

test("a wrong bill is refused and saves nothing", async () => {
  const p = await patient(), ok = [line(dressing)];
  const bad = [
    ["no services", [], {}], ["unknown service", [{ name: "X", service_code: "ZZZ", rate: 1 }], {}], ["no code", [{ name: "Wound dressing", rate: 200 }], {}],
    ["price", [line(dressing, 1, { rate: 1 })], {}], ["quantity 0", [line(dressing, 0)], {}], ["half", [line(dressing, 1.5)], {}], ["huge", [line(dressing, 1000)], {}],
    ["tomorrow", [line(dressing, 1, { date: day(1) })], {}], ["not a date", [line(dressing, 1, { date: "2026-02-31" })], {}],
    ["total", ok, { totalAmount: 1 }], ["discount over", ok, { discount: 201 }], ["discount text", ok, { discount: "abc" }], ["discount below", ok, { discount: -5 }],
    ["gold", ok, { paymentType: "gold" }], ["no method", ok, { paymentType: "" }], ["due and paid", ok, { paymentStatus: "Due" }],
    ["split short", ok, { paymentType: "split", paymentSplit: { UPI: 10, cash: 10 } }], ["split below", ok, { paymentType: "split", paymentSplit: { UPI: 250, cash: -50 } }],
    ["no insurance", ok, { paymentType: "Insurance" }], ["other stay", ok, { admissionId: "6b26f5a55a804cec2ae017fd" }],
  ];
  for (const [why, items, o] of bad) {
    const r = await bill(p, items, o);
    assert.ok([400, 409].includes(r.status), `${why}: ${r.status}`);
    assert.ok(!/validation|cast|path/i.test(r.body.message), r.body.message);
  }
  assert.equal((await bill({ UMRNo: "UMR-NONE" }, ok)).status, 400);
  assert.equal(await M("Action").countDocuments({ patientId: { $in: [p.UMRNo, "UMR-NONE"] } }), 0);
});

test("the server sets the amounts, names, date and payment itself", async () => {
  const p = await patient();
  const r = await bill(p, [line(dressing, 2, { name: "Cheap thing", notes: "left arm" }), line(stitch)], {
    discount: 50.5, totalAmount: 1200, patientName: "Someone Else", createdAt: "2020-01-01", receiptId: "MINE", cancelledAt: day(),
    doctorData: { id: "hosp-a-Doctor", name: "Wrong name" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const b = r.body;
  assert.deepEqual([b.baseTotalAmount, b.discount, b.totalAmount, b.paymentStatus, b.paymentSplit.cash], [1250.5, 50.5, 1200, "Paid", 1200]);
  assert.deepEqual([b.patientName, b.items[0].name, b.items[0].notes, b.doctorData.name], [p.name, "Wound dressing", "left arm", "Doctor hosp-a"]);
  assert.match(b.receiptId, /^SRV-\d{4}-\d{5}$/); assert.equal(b.createdAt.slice(0, 4), String(new Date().getFullYear())); assert.ok(!b.cancelledAt);
  const split = await bill(p, [line(dressing)], { paymentType: "split", paymentSplit: { UPI: 150, cash: 50 } });
  assert.equal(split.status, 201);
  const due = await bill(p, [line(dressing)], { paymentType: "due" });
  assert.deepEqual([due.body.paymentStatus, due.body.paymentSplit.cash], ["Due", 0]);
  const insured = await patient(); await admit(insured, [], { paymentMethod: "Insurance" });
  assert.equal((await bill(insured, [line(dressing)], { paymentType: "Insurance" })).body.paymentStatus, "Pending Insurance Payment");
});

test("the same save sent twice is one bill", async () => {
  const p = await patient(), o = { requestId: "req-1" };
  const both = await Promise.all([bill(p, [line(dressing)], o), bill(p, [line(dressing)], o)]);
  const again = await bill(p, [line(dressing)], o);
  assert.equal(new Set([...both, again].map((r) => r.body.receiptId)).size, 1);
  assert.equal(await M("Action").countDocuments({ patientId: p.UMRNo }), 1);
});

test("a saved bill's services and amounts cannot be changed", async () => {
  const p = await patient(), b = (await bill(p, [line(dressing)])).body;
  for (const change of [{ totalAmount: 1 }, { items: [] }, { paymentStatus: "Due" }, { discount: 100 }, { patientId: "UMR-S1" }]) {
    assert.equal((await A.put(`/api/actions/${b._id}`, change)).status, 409, JSON.stringify(change));
  }
  assert.equal((await A.put(`/api/actions/${b._id}`, { doctorData: { id: "hosp-a-MO" } })).body.doctorData.name, "MO hosp-a");
});

test("a doctor's order for an inpatient is listed until it is billed, once", async () => {
  const p = await patient(), at = new Date().toISOString();
  const s = await admit(p, [
    { name: "Wound dressing", service_code: dressing.service_code, quantity: 3, status: "Pending", updatedAt: at, performedBy: "Dr A" },
    { name: "suturing", status: "Completed", updatedAt: at },
    { name: "Ear syringing", status: "Pending", updatedAt: at },
    { name: "Old one", status: "Paid", updatedAt: at },
  ]);
  const list = await toBill(p);
  assert.equal(list.stay._id, String(s._id));
  assert.deepEqual(list.orders.map((o) => [o.name, o.quantity, o.done, o.service?.rate ?? null]), [["Wound dressing", 3, false, 200], ["suturing", 1, true, 850.5], ["Ear syringing", 1, false, null]]);

  const order = (i) => ({ name: list.orders[i].name, orderedAt: list.orders[i].orderedAt });
  const items = [line(dressing, 3, { order: order(0) }), line(stitch, 1, { order: order(1) })];
  const both = await Promise.all([bill(p, items, { paymentType: "due" }), bill(p, items, { paymentType: "due" })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], "two people cannot bill one order");
  const b = both.find((r) => r.status === 201).body;
  assert.deepEqual([b.admissionId, b.visitType, b.totalAmount], [String(s._id), "IP", 1450.5]);
  assert.deepEqual((await stay(s)).procedures.map((o) => [o.status, o.billNo]), [["Billed", b.receiptId], ["Completed", undefined], ["Pending", undefined], ["Paid", undefined]]);
  assert.deepEqual((await toBill(p)).orders.map((o) => o.name), ["Ear syringing"]);

  // Cancelled: both orders can be billed again.
  assert.equal((await A.post(`/api/actions/${b._id}/cancel`, { reason: "Wrong" }, R)).status, 200);
  assert.deepEqual((await toBill(p)).orders.map((o) => o.name), ["Wound dressing", "suturing", "Ear syringing"]);
  assert.deepEqual((await stay(s)).procedures.map((o) => o.status), ["Pending", "Completed", "Pending", "Paid"]);
});

test("a chart page opened before the bill was made cannot wipe the billed mark", async () => {
  const p = await patient(), at = new Date().toISOString(), D = as("Doctor");
  const s = await admit(p, [
    { name: "Wound dressing", service_code: dressing.service_code, quantity: 1, status: "Pending", updatedAt: at },
    { name: "Suturing", service_code: stitch.service_code, quantity: 1, status: "Pending", updatedAt: at },
  ]);
  const old = (await stay(s)).procedures;
  const b = (await bill(p, [line(dressing, 1, { order: { name: "Wound dressing", orderedAt: at } })], { paymentType: "due" })).body;
  // As the doctor's page does: the list is fresh, the one order on screen is an old copy.
  const save = async (procedures) => A.put(`/api/ip-admissions/${s._id}`, { procedures, base: { procedures: (await stay(s)).procedures } }, D);
  assert.equal((await A.put(`/api/ip-admissions/${s._id}`, { procedures: old }, D)).status, 409, "a plainly old list is refused");
  const billed = async () => (await stay(s)).procedures.map((o) => [o.name, o.status, o.billId === b._id]);
  // The old page completes the billed order; it stays on its bill.
  assert.equal((await save([{ ...old[0], status: "Completed" }, { ...old[1], status: "Billed", billId: b._id }])).status, 200);
  assert.deepEqual(await billed(), [["Wound dressing", "Completed", true], ["Suturing", "Pending", false]]);
  // Leaving it out does not remove it either.
  assert.equal((await save([old[1]])).status, 200);
  assert.ok((await billed()).some(([name, , on]) => name === "Wound dressing" && on));
  assert.deepEqual((await toBill(p)).orders.map((o) => o.name), ["Suturing"]);
});

test("an order is freed again when its bill is refused", async () => {
  const p = await patient(), at = new Date().toISOString();
  await admit(p, [{ name: "Wound dressing", service_code: dressing.service_code, status: "Pending", updatedAt: at }]);
  const r = await bill(p, [line(dressing, 1, { order: { name: "Wound dressing", orderedAt: at } }), line(stitch, 1, { order: { name: "Not ordered", orderedAt: at } })], { paymentType: "due" });
  assert.equal(r.status, 409);
  assert.equal((await toBill(p)).orders.length, 1);
});

test("an inpatient's bill goes on the stay, and nothing is added after the final bill", async () => {
  const p = await patient(), s = await admit(p), other = await patient();
  const b = (await bill(p, [line(dressing)], { paymentType: "due" })).body;
  assert.equal(b.admissionId, String(s._id));
  assert.equal((await bill(other, [line(dressing)], { admissionId: String(s._id) })).status, 400);
  await M("AdvanceReceipt").create({ hospitalId: A.h._id, receiptId: "FB-S", receiptType: "Final Bill", admissionId: String(s._id), patientId: p.UMRNo, advanceAmount: 0 });
  assert.equal((await bill(p, [line(dressing)], { paymentType: "due" })).status, 409);
});

test("the history filters by doctor, day and status, and totals every page", async () => {
  await M("Action").deleteMany({});
  const p = await patient(), s = await patient(); await admit(s);
  const doctorData = { id: "hosp-a-Doctor" };
  await bill(p, [line(dressing, 2)], { doctorData });
  const due = (await bill(p, [line(dressing)], { paymentType: "due" })).body;
  await A.post(`/api/actions/${due._id}/payments`, { amount: 50, method: "cash" }, R);
  await bill(s, [line(dressing)], { paymentType: "due" });
  const gone = (await bill(p, [line(stitch)], { doctorData })).body;
  await A.post(`/api/actions/${gone._id}/cancel`, { reason: "x", method: "cash" }, R);
  const get = async (q) => (await A.get(`/api/actions?${q}`, ACC)).body;
  const all = await get("limit=1&totals=1");
  assert.equal(all.actions.length, 1); assert.equal(all.pagination.totalItems, 4);
  assert.deepEqual(all.totals, { bills: 3, billed: 800, received: 450, due: 150, onStay: 200, insurance: 0, cancelled: 1 });
  assert.equal((await get("doctorId=hosp-a-Doctor")).pagination.totalItems, 2);
  assert.equal((await get("status=Due")).pagination.totalItems, 1);
  assert.equal((await get(`status=${encodeURIComponent("On stay bill")}`)).pagination.totalItems, 1);
  assert.equal((await get(`startDate=${day()}&endDate=${day()}`)).pagination.totalItems, 4);
  assert.equal((await get(`endDate=${day(-1)}`)).pagination.totalItems, 0);
  assert.equal((await get("page=abc&limit=-5")).actions.length, 1);
  assert.equal((await A.get("/api/actions?startDate=abc", ACC)).status, 400);
  assert.equal((await get(`search=${p.phone}`)).pagination.totalItems, 3);
  const book = (await A.get(`/api/accounts/day-book?startDate=${day()}&endDate=${day()}`, ACC)).body;
  assert.ok(book.rows.some((r) => r.amount === 400));
});

test("one hospital cannot see or bill another's services", async () => {
  const p = await patient();
  assert.equal((await env.B.get(`/api/actions/to-bill/${p.UMRNo}`, N)).status, 404);
  assert.equal((await env.B.put(`/api/nurse-desc/${dressing._id}`, { rate: 1 })).status, 404);
  const other = await env.B.db.model("Patient").create({ hospitalId: env.B.h._id, UMRNo: "UMR-B1", name: "Other", age: "30", gender: "Male", phone: "9000000001" });
  assert.equal((await env.B.post("/api/actions", { patientId: other.UMRNo, items: [line(dressing)], paymentType: "cash" }, N)).status, 400);
  assert.equal((await A.get(`/api/actions/to-bill/${p.UMRNo}`, as("HR Manager"))).status, 403);
});
