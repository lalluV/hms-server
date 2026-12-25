// A hospital with several branches: each works on its own. Only staff and the patient's medical file are shared.
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
const { localYmd } = require("../../utils/localDate");

let env, A, main, east, n = 0;
const today = localYmd();
const M = (name) => A.db.model(name);
const at = (branch, role = "Admin") => ({ role, headers: { "x-branch-id": branch ? String(branch._id) : "all" } });
const none = (role) => ({ role });
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
const rowsOf = (body) => (Array.isArray(body) ? body : Object.values(body || {}).find(Array.isArray) || []);
const id = (doc) => String(doc?._id || doc?.id || "");
const doctor = { doctorId: "hosp-a-Doctor", consultantDoctor: "Doctor hosp-a" };
const register = async (name, branch) => {
  const body = ok(await A.post("/api/patients", { name, gender: "Female", age: "30", phone: `90088${String(++n).padStart(5, "0")}`, patient_type: "OP", ...doctor }, at(branch, "Receptionist")), "register");
  return M("Patient").findOne({ UMRNo: (body.patient || body).UMRNo }).lean();
};
const visit = async (p, branch) => { const v = ok(await A.post("/api/prescriptions/check-in", { UMRNo: p.UMRNo, doctorId: "hosp-a-Doctor", doctorName: "Doctor hosp-a" }, at(branch, "Receptionist")), "check-in"); return v.prescription || v; };
const ward = async (name, branch) => ok(await A.post("/api/wards", { wardId: `W-${name}`, wardName: name, price: 1000, status: "active", beds: [{ bed: "1", status: "Empty" }, { bed: "2", status: "Empty" }] }, at(branch)), "ward");
const admit = (p, w, branch) => A.post("/api/ip-admissions", { UMRNo: p.UMRNo, name: p.name, gender: p.gender, age: p.age, phone: p.phone, wardId: w.wardId, wardName: w.wardName, selectedBed: "1", ...doctor }, at(branch, "Receptionist"));
const service = async (branch, name) => rowsOf((await A.get("/api/nurse-desc?limit=200", at(branch))).body).find((s) => s.name === name);
const labTest = async (branch, name) => rowsOf((await A.get(`/api/diagnostics?limit=200&search=${encodeURIComponent(name)}`, at(branch))).body).find((d) => d.name === name);
const fee = async (branch) => rowsOf((await A.get("/api/staff", at(branch))).body).find((s) => s.id === "hosp-a-Doctor")?.opCharges;
const addBranch = async (name) => { const body = ok(await A.hmsAdmin("POST", "/api/branches", { name, code: name.slice(0, 6).toUpperCase() }), "branch"); return { _id: body._id, name }; };

test.before(async () => {
  env = await boot(); A = env.A;
  // Made before the hospital had a second branch, so it belongs to Main.
  await A.post("/api/nurse-desc", { name: "Dressing", rate: 200, category: "Services" });
  await A.post("/api/nurse-desc", { name: "Suture", rate: 500, category: "Services" });
  await A.post("/api/diagnostics", { name: "Sugar", code: "SUG", deptname: "Biochemistry", price: 100, mrp: 120 });
  await A.put("/api/staff/hosp-a-Doctor", { opCharges: "300" });
  east = await addBranch("East");
  main = await M("Branch").findOne({ hospitalId: A.h._id, isDefault: true }).lean();
  M("DiagnosticsReceipt"); // models are ready
});
test.after(async () => { await env.stop(); });

test("each branch sees only its own records, and owners see all of them together", async () => {
  const p = await register("Synthetic Both", east);
  const line = { service_code: (await service(east, "Dressing")).service_code, name: "Dressing", rate: 200, quantity: 1 };
  const kinds = [
    ["/api/actions", { patientId: p.UMRNo, items: [line], paymentType: "cash" }],
    ["/api/expenses", { category: "Rent", amount: 100, description: "d", date: today }],
    ["/api/appointments", { name: "Synthetic Booking", phone: "9000000001", doctor: "Doctor hosp-a", doctorId: "hosp-a-Doctor", date: "2031-01-01", time: "10:00" }],
    ["/api/wards", { wardId: "W-LIST", wardName: "List", price: 500, beds: [{ bed: "1", status: "Empty" }] }],
    ["/api/pharmacy", { item_code: "APART", generic_name: "APART", batches: [{ batch_no: "B1", quantity: 10, mrp: 10, expiry_date: "2031-01-01" }] }],
    ["/api/lab-inventory", { item_code: "TUBE", name: "Tube", batches: [{ batch_no: "T1", quantity: 5, pack_size: 1, purchase_price: 5, expiry_date: "2031-01-31" }] }],
    ["/api/advance-receipts", { receiptId: "ADV-APART", patientId: p.UMRNo, patientName: p.name, advanceAmount: 500, paymentMethod: "cash" }],
    ["/api/indent-store", { indentId: "IND-APART", type: "pharmacy-Indent", patientId: p.UMRNo, items: [{ item_code: "APART", quantity: 1 }], active: true }],
    ["/api/adjustments", { items: [{ item_code: "APART", batch_no: "B1", type: "Deduction", quantities: 1 }] }],
    ["/api/diagnostics-receipts", { type: "lab-sale", requestId: "apart-lab", patientId: p.UMRNo, patientName: p.name, items: [{ code: "SUG", name: "Sugar", deptname: "Biochemistry", price: 100, parameters: [] }], baseTotalAmount: 100, totalAmount: 100, discount: 0, paymentStatus: "Paid", paymentType: "cash", overallStatus: "pending" }],
    ["/api/pharmacy-receipts", { type: "pharmacy-sale", moveStock: true, requestId: "apart-ph", patientId: p.UMRNo, items: [{ item_code: "APART", description: "APART", quantity: 1, batches: [{ batch_no: "B1", quantity: 1, mrp: 10, bill_amount: 10, gst_rate: 5, purchase_price: 5, pack_size: 1 }] }], totalAmount: 10, discount: 0, paymentStatus: "Paid", paymentType: "cash" }],
  ];
  for (const [url, body] of kinds) {
    const count = async (branch) => rowsOf((await A.get(`${url}?limit=200`, at(branch))).body).length;
    const before = [await count(main), await count(east), await count(null)];
    // Looking at all branches never saves anything.
    const refused = await A.post(url, body, at(null));
    assert.deepEqual([refused.status, refused.body.code], [409, "CHOOSE_BRANCH"], url);
    ok(await A.post(url, body, at(east)), url);
    assert.deepEqual([await count(main), await count(east), await count(null)], [before[0], before[1] + 1, before[2] + 1], url);
  }
});

test("a record of another branch cannot be changed, and the answer says where it is", async () => {
  const expense = ok(await A.post("/api/expenses", { category: "Fuel", amount: 70, description: "d", date: today }, at(main)), "expense");
  const w = await ward("Main ward", main);
  for (const [method, url, body] of [
    ["PUT", `/api/expenses/${id(expense)}`, { category: "Fuel", amount: 1, description: "d" }],
    ["POST", `/api/expenses/${id(expense)}/cancel`, { reason: "x" }],
    ["PUT", `/api/wards/${w.wardId}`, { price: 1 }],
    ["DELETE", `/api/wards/${w.wardId}`],
  ]) {
    const r = await A.call(method, url, body, at(east));
    assert.deepEqual([r.status, r.body.code], [409, "OTHER_BRANCH"], `${method} ${url} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /Main/);
  }
  assert.equal((await M("Expense").findById(id(expense)).lean()).amount, 70);
  assert.equal((await M("Ward").findOne({ wardId: w.wardId }).lean()).price, 1000);
});

test("both branches can have a ward of the same name", async () => {
  ok(await A.post("/api/wards", { wardId: "W-GEN-1", wardName: "General", price: 900, beds: [{ bed: "1", status: "Empty" }] }, at(main)), "main");
  ok(await A.post("/api/wards", { wardId: "W-GEN-2", wardName: "General", price: 700, beds: [{ bed: "1", status: "Empty" }] }, at(east)), "east");
});

test("a patient is in one bed at a time, whichever branch it is in", async () => {
  const p = await register("Synthetic Stay", main), wm = await ward("Stay main", main), we = await ward("Stay east", east);
  const stay = ok(await admit(p, wm, main), "admit").admission;
  const again = await admit(p, we, east);
  assert.deepEqual([again.status, again.body.code], [409, "ADMITTED_ELSEWHERE"]);
  assert.match(again.body.message, /still admitted in Main/);
  assert.equal((await M("Ward").findOne({ wardId: we.wardId }).lean()).beds.filter((b) => b.status === "Occupied").length, 0);

  // In East the patient is found, and shown as admitted in Main.
  const seen = (await A.get(`/api/patients/${p.UMRNo}`, at(east))).body;
  assert.deepEqual([seen.patient_type, seen.admittedElsewhere?.branch, seen.admittedElsewhere?.wardName], ["OP", "Main", "Stay main"]);
  assert.equal((await A.get(`/api/patients/${p.UMRNo}`, at(main))).body.patient_type, "IP");
  assert.equal(rowsOf((await A.get("/api/patients?patient_type=IP&limit=200", at(east))).body).some((x) => x.UMRNo === p.UMRNo), false);
  assert.equal((await A.post(`/api/ip-admissions/${id(stay)}/discharge`, {}, at(east))).body.code, "OTHER_BRANCH");

  ok(await A.post(`/api/ip-admissions/${id(stay)}/discharge`, {}, at(main)), "discharge");
  ok(await admit(p, we, east), "admit in the other branch");
});

test("a branch lists its own patients and finds everyone by searching", async () => {
  const p = await register("Synthetic Mainonly", main);
  const list = async (branch) => rowsOf((await A.get("/api/patients?limit=500", at(branch, "Receptionist"))).body).some((x) => x.UMRNo === p.UMRNo);
  assert.deepEqual([await list(main), await list(east)], [true, false]);
  assert.equal(rowsOf((await A.get("/api/patients?limit=50&search=Mainonly", at(east, "Receptionist"))).body).length, 1);
  await visit(p, east);
  // The doctor finds a patient they saw in the other branch, but does not have them in this branch's queue.
  const r = await register("Synthetic Doctorseen", main);
  await visit(r, main);
  const found = rowsOf((await A.get("/api/patients?limit=50&search=Doctorseen", at(east, "Doctor"))).body);
  assert.deepEqual(found.map((x) => [x.UMRNo, Boolean(x.lastVisitDate || x.lastVisit), Boolean(x.todayVisit)]), [[r.UMRNo, true, false]]);
  assert.equal(rowsOf((await A.get("/api/patients?limit=500", at(east, "Doctor"))).body).some((x) => x.UMRNo === r.UMRNo), false);
  assert.deepEqual([await list(main), await list(east)], [true, true], "after a visit both know the patient");
  assert.equal(String((await M("Patient").findById(p._id).lean()).branchId), String(main._id), "registered where it was");
});

test("every branch reads the medical history, without the other's amounts", async () => {
  const p = await register("Synthetic History", main);
  const v = await visit(p, main);
  ok(await A.put(`/api/prescriptions/${v.prescriptionId}`, { provisionalDiagnosis: "Synthetic fever" }, at(main, "Doctor")), "diagnosis");
  const w = await ward("History ward", main);
  const stay = ok(await admit(p, w, main), "admit").admission;
  ok(await A.post(`/api/ip-admissions/${id(stay)}/discharge`, { finalBillAmount: 7777 }, at(main)), "discharge");
  const bill = ok(await A.post("/api/diagnostics-receipts", { type: "lab-sale", requestId: "hist-lab", patientId: p.UMRNo, patientName: p.name, items: [{ code: "SUG", name: "Sugar", deptname: "Biochemistry", price: 100, parameters: [{ id: "s", name: "Sugar", result: "99" }] }], baseTotalAmount: 100, totalAmount: 100, discount: 0, paymentStatus: "Paid", paymentType: "cash", overallStatus: "completed" }, at(main, "Receptionist")), "bill");

  const visits = rowsOf((await A.get(`/api/prescriptions/patient/${p.UMRNo}`, at(east, "Doctor"))).body);
  assert.deepEqual(visits.map((x) => [x.provisionalDiagnosis, x.otherBranch, x.branchName]), [["Synthetic fever", true, "Main"]]);
  const stays = rowsOf((await A.get(`/api/ip-admissions/patient/${p.UMRNo}?history=1`, at(east, "Doctor"))).body);
  assert.deepEqual(stays.map((x) => [x.wardName, x.finalBillAmount, x.branchName]), [["History ward", undefined, "Main"]]);
  const reports = rowsOf((await A.get(`/api/diagnostics-receipts?patientId=${p.UMRNo}&history=1`, at(east, "Doctor"))).body);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].items[0].parameters[0].result, "99");
  assert.ok(!("totalAmount" in reports[0]) && !("price" in reports[0].items[0]), "no amounts of another branch");
  const one = (await A.get(`/api/diagnostics-receipts/${id(bill)}`, at(east, "Doctor"))).body;
  assert.ok(one.items.length && !("totalAmount" in one));

  // Billing screens ask without the history, and get nothing of the other branch.
  assert.equal(rowsOf((await A.get(`/api/diagnostics-receipts?patientId=${p.UMRNo}`, at(east))).body).length, 0);
  assert.equal(rowsOf((await A.get(`/api/ip-admissions/patient/${p.UMRNo}`, at(east))).body).length, 0);
  // The branch that made it still sees the amounts.
  assert.equal(rowsOf((await A.get(`/api/diagnostics-receipts?patientId=${p.UMRNo}&history=1`, at(main))).body)[0].totalAmount, 100);
  // Its papers are only changed there.
  assert.equal((await A.put(`/api/prescriptions/${v.prescriptionId}`, { provisionalDiagnosis: "Changed" }, at(east, "Doctor"))).body.code, "OTHER_BRANCH");
});

test("a prescription sold in another branch is marked there, so it is not sold twice", async () => {
  const p = await register("Synthetic Crossrx", main);
  const v = await visit(p, main);
  const rx = v.prescriptionId || v.prescription?.prescriptionId || v.visit?.prescriptionId;
  assert.ok(rx, "the visit has its number");
  await M("Prescription").updateOne({ prescriptionId: rx }, { $set: {
    medicineData: [{ name: "Synth Dolo", dosage: "1" }, { name: "Synth Pan", dosage: "1" }],
    diagnosticData: [{ test_name: "Synth CBC" }],
  } });
  const billed = (branch, body) => A.post(`/api/prescriptions/${rx}/billed`, body, at(branch));
  const pan = { kind: "pharmacy", lines: [{ index: 1, name: "Synth Pan" }] };
  assert.equal((await billed(null, pan)).status >= 400, true, "not from All branches");
  assert.deepEqual(ok(await billed(east, pan), "mark"), { marked: 1 });
  assert.deepEqual(ok(await billed(main, pan), "again"), { marked: 0 });
  // Lines moved since the seller looked: the name decides, not the place.
  assert.deepEqual(ok(await billed(east, { kind: "lab", lines: [{ index: 7, name: "synth  cbc" }] }), "lab"), { marked: 1 });
  assert.equal((await billed(east, { kind: "notes", lines: [{ index: 0, name: "x" }] })).status, 400);
  const now = await M("Prescription").findOne({ prescriptionId: rx }).lean();
  assert.deepEqual(now.medicineData.map((m) => [m.name, m.dosage, Boolean(m.pharmacyBilled)]), [["Synth Dolo", "1", false], ["Synth Pan", "1", true]]);
  assert.equal(now.diagnosticData[0].labBilled, true);
});

test("prices: a branch starts with Main's, then each changes only its own", async () => {
  const price = async (branch) => (await service(branch, "Dressing")).rate;
  assert.deepEqual([await price(main), await price(east), await price(null)], [200, 200, 200]);
  const item = await service(east, "Dressing");
  ok(await A.put(`/api/nurse-desc/${id(item)}`, { ...item, rate: 150 }, at(east)), "east price");
  assert.deepEqual([await price(main), await price(east), await price(null)], [200, 150, 200]);
  ok(await A.put(`/api/nurse-desc/${id(item)}`, { ...item, rate: 260 }, at(main)), "main price");
  assert.deepEqual([await price(main), await price(east)], [260, 150]);

  // East never touched this one: it keeps the price it had when Main raises its own.
  const suture = await service(main, "Suture");
  ok(await A.put(`/api/nurse-desc/${id(suture)}`, { ...suture, rate: 900 }, at(main)), "suture");
  assert.deepEqual([(await service(main, "Suture")).rate, (await service(east, "Suture")).rate], [900, 500]);

  // The bill is charged at the branch's own price.
  const p = await register("Synthetic Price", east);
  const bill = (branch, rate) => A.post("/api/actions", { patientId: p.UMRNo, items: [{ service_code: item.service_code, name: "Dressing", rate, quantity: 2 }], paymentType: "cash" }, at(branch));
  assert.deepEqual([ok(await bill(east, 150), "east bill").totalAmount, ok(await bill(main, 260), "main bill").totalAmount], [300, 520]);
  const wrong = await bill(east, 260);
  assert.equal(wrong.status, 409);
  assert.match(wrong.body.message, /₹150 now/, "another branch's price is not taken");
});

test("prices of tests and doctors' fees are the branch's own too", async () => {
  const sugar = await labTest(east, "Sugar");
  ok(await A.put(`/api/diagnostics/${id(sugar)}`, { price: 80, mrp: 90 }, at(east, "LabTechnician")), "east test");
  assert.deepEqual([[(await labTest(main, "Sugar")).price, (await labTest(main, "Sugar")).mrp], [(await labTest(east, "Sugar")).price, (await labTest(east, "Sugar")).mrp]], [[100, 120], [80, 90]]);
  ok(await A.put(`/api/diagnostics/${id(sugar)}`, { price: 110 }, at(main, "LabTechnician")), "main test");
  assert.deepEqual([(await labTest(main, "Sugar")).price, (await labTest(east, "Sugar")).price], [110, 80]);

  ok(await A.put("/api/staff/hosp-a-Doctor", { opCharges: "250" }, at(east)), "east fee");
  assert.deepEqual([String(await fee(main)), String(await fee(east))], ["300", "250"]);
  ok(await A.put("/api/staff/hosp-a-Doctor", { opCharges: "400" }, at(main)), "main fee");
  assert.deepEqual([String(await fee(main)), String(await fee(east))], ["400", "250"]);
  // Saving something else on the doctor moves no fee.
  ok(await A.put("/api/staff/hosp-a-Doctor", { opCharges: "250", specialization: "General" }, at(east)), "other detail");
  assert.deepEqual([String(await fee(main)), String(await fee(east))], ["400", "250"]);
});

test("a new branch starts with Main's prices of today", async () => {
  const west = await addBranch("West");
  assert.equal((await service(west, "Dressing")).rate, 260);
  assert.equal((await labTest(west, "Sugar")).price, 110);
  assert.equal(String(await fee(west)), "400");
  assert.equal((await service(east, "Dressing")).rate, 150);
});

test("a service or test removed in one branch stays in the others, and can come back", async () => {
  const item = await service(east, "Suture");
  ok(await A.del(`/api/nurse-desc/${id(item)}`, at(east)), "remove");
  assert.equal(await service(east, "Suture"), undefined);
  assert.equal((await service(main, "Suture")).rate, 900);
  ok(await A.post("/api/nurse-desc", { name: "suture", rate: 450, category: "Services" }, at(east)), "again");
  assert.equal(rowsOf((await A.get("/api/nurse-desc?limit=200", at(east))).body).filter((s) => /^suture$/i.test(s.name)).length, 1);
  assert.equal(await M("NurseDesc").countDocuments({ hospitalId: A.h._id, name: /^suture$/i }), 1, "never kept twice");
  assert.equal((await service(main, "Suture"))?.rate ?? (await service(main, "suture")).rate, 900);

  const sugar = await labTest(east, "Sugar");
  ok(await A.del(`/api/diagnostics/${id(sugar)}`, at(east, "LabTechnician")), "remove test");
  assert.equal(await labTest(east, "Sugar"), undefined);
  assert.equal((await labTest(main, "Sugar")).price, 110);
  ok(await A.post("/api/diagnostics", { name: "Sugar", deptname: "Biochemistry", price: 85 }, at(east, "LabTechnician")), "test again");
  assert.deepEqual([(await labTest(main, "Sugar")).price, (await labTest(east, "Sugar")).price], [110, 85]);
});

test("staff work only in the branches the admin gave them", async () => {
  ok(await A.put(`/api/staff/${A.staff.Receptionist.id}`, { branchIds: [String(east._id)] }), "one branch");
  assert.equal((await A.get("/api/expenses", at(main, "Receptionist"))).status, 403);
  const mine = ok(await A.post("/api/appointments", { name: "Synthetic Own", phone: "9000000002", doctor: "Doctor hosp-a", doctorId: "hosp-a-Doctor", date: "2031-02-01", time: "09:00" }, none("Receptionist")), "no choice needed");
  assert.equal(String(mine.branchId || (await M("Appointment").findById(id(mine)).lean()).branchId), String(east._id));
  assert.deepEqual((await A.get("/api/branches", none("Receptionist"))).body.map((b) => b.name), ["East"]);

  // Someone allowed everywhere picks one before saving.
  const free = await A.post("/api/appointments", { name: "Synthetic Free", phone: "9000000003", doctor: "Doctor hosp-a", doctorId: "hosp-a-Doctor", date: "2031-02-02", time: "09:00" }, none("Nurse"));
  assert.equal(free.body.code, "CHOOSE_BRANCH");

  const names = async (branch, more = "") => rowsOf((await A.get(`/api/staff${more}`, at(branch))).body).map((s) => s.type);
  assert.ok((await names(east)).includes("Receptionist"));
  assert.ok(!(await names(main)).includes("Receptionist"), "not offered where they do not work");
  assert.ok((await names(main, "?everyBranch=1")).includes("Receptionist"));
  ok(await A.put(`/api/staff/${A.staff.Receptionist.id}`, { branchIds: [] }), "all branches");
});

test("a doctor cannot be booked in two branches at the same time", async () => {
  const slot = { phone: "9000000004", doctor: "Doctor hosp-a", doctorId: "hosp-a-Doctor", date: "2031-03-01", time: "11:00" };
  ok(await A.post("/api/appointments", { name: "Synthetic First", ...slot }, at(main)), "first");
  assert.equal((await A.post("/api/appointments", { name: "Synthetic Second", ...slot }, at(east))).status, 409);
});

test("bill numbers never repeat across branches", async () => {
  const stock = (branch) => A.post("/api/pharmacy", { item_code: "NUM", generic_name: "NUM", batches: [{ batch_no: "B1", quantity: 100, mrp: 10, expiry_date: "2031-01-01" }] }, at(branch));
  ok(await stock(main), "main stock"); ok(await stock(east), "east stock");
  const sell = (branch, i) => A.post("/api/pharmacy-receipts", { type: "pharmacy-sale", moveStock: true, requestId: `num-${i}`, items: [{ item_code: "NUM", description: "NUM", quantity: 1, batches: [{ batch_no: "B1", quantity: 1, mrp: 10, bill_amount: 10, gst_rate: 5, purchase_price: 5, pack_size: 1 }] }], totalAmount: 10, discount: 0, paymentStatus: "Paid", paymentType: "cash" }, at(branch, "Pharmacist"));
  const bills = await Promise.all(Array.from({ length: 10 }, (_, i) => sell(i % 2 ? main : east, i)));
  const numbers = bills.map((b) => ok(b, "sale").receiptId);
  assert.equal(new Set(numbers).size, 10, numbers.join());
});

test("dashboard, daily report and accounts count each branch, and all of them for owners", async () => {
  const money = async (branch) => (await A.get("/api/dashboard/statistics?timeframe=today", at(branch))).body;
  const [m, e, w, all] = [await money(main), await money(east), await money(await M("Branch").findOne({ name: "West" }).lean()), await money(null)];
  assert.ok(m.totalRevenue > 0 && e.totalRevenue > 0);
  assert.equal(w.totalRevenue, 0);
  assert.equal(Math.round(m.totalRevenue + e.totalRevenue), Math.round(all.totalRevenue));
  assert.equal(m.totalPatients + e.totalPatients + w.totalPatients, all.totalPatients, "a patient counts where they were registered");
  const taken = async (branch) => (await A.get(`/api/accounts/summary?startDate=${today}&endDate=${today}`, at(branch))).body;
  const [am, ae, aa] = [await taken(main), await taken(east), await taken(null)].map((s) => JSON.stringify(s));
  assert.notEqual(am, ae); assert.notEqual(ae, aa);
});

test("a patient registering by link chooses the branch and joins its queue", async () => {
  const pub = (method, url, body) => fetch(env.base + url, { method, headers: { "content-type": "application/json", origin: "http://hosp-a.localhost" }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const info = await pub("GET", "/api/patients/public/register-op-info?subdomain=hosp-a");
  assert.equal(info.status, 200, JSON.stringify(info.body));
  assert.deepEqual(info.body.branches.map((b) => b.name).sort(), ["East", "Main", "West"]);
  const form = { name: "Synthetic Link", gender: "Male", age: "41", phone: "9000077777", doctorId: "hosp-a-Doctor" };
  const missed = await pub("POST", "/api/patients/public/register-op?subdomain=hosp-a", form);
  assert.deepEqual([missed.status, Boolean(missed.body.errors?.branchId)], [400, true]);
  const done = await pub("POST", "/api/patients/public/register-op?subdomain=hosp-a", { ...form, branchId: String(east._id) });
  assert.ok(done.status < 300, JSON.stringify(done.body));
  const p = await M("Patient").findOne({ name: "Synthetic Link" }).lean();
  const v = await M("Prescription").findOne({ hospitalId: A.h._id, UMRNo: p.UMRNo }).lean();
  assert.deepEqual([String(p.branchId), String(v.branchId)], [String(east._id), String(east._id)]);
});

test("commission is paid by the branch that owes it", async () => {
  for (const [branch, umr] of [[main, "U-CM"], [east, "U-CE"]]) {
    const p = await M("Patient").create({ hospitalId: A.h._id, UMRNo: umr, name: umr, phone: "9000000000", age: "30", gender: "Male" });
    await M("Prescription").create({ hospitalId: A.h._id, branchId: branch._id, patientId: p._id, UMRNo: umr, ...doctor, prescriptionId: `V-${umr}`, date: today, commissionEarnerType: "PRO", commissionEarnerId: "E-BR", commissionEarnerName: "E", commissionRates: { pharmacy: 0.1, lab: 0.1 } });
    await M("PharmacyReceipt").create({ hospitalId: A.h._id, branchId: branch._id, receiptId: `R-${umr}`, prescriptionId: `V-${umr}`, patientId: umr, type: "pharmacy-sale", baseTotalAmount: 1000, totalAmount: 1000, items: [], paymentStatus: "Paid" });
  }
  const owed = async (branch) => (await A.get("/api/commissions", at(branch))).body.filter((c) => c.commissionEarnerId === "E-BR");
  const [m, e] = [await owed(main), await owed(east)];
  assert.deepEqual([m.length, e.length, (await owed(null)).length], [1, 1, 2]);
  const pay = (branch, rows) => A.post("/api/commissions/payouts", { earnerType: "PRO", earnerId: "E-BR", ids: rows.map((c) => c.commissionId), amount: 100, method: "cash" }, at(branch));
  ok(await pay(main, m), "main pays"); ok(await pay(east, e), "east pays");
  assert.deepEqual([rowsOf((await A.get("/api/commissions/payouts", at(main))).body).length, rowsOf((await A.get("/api/commissions/payouts", at(east))).body).length], [1, 1]);
});

test("a hospital with one branch works as before, without choosing anything", async () => {
  const B = env.B;
  for (const headers of [{}, { "x-branch-id": "all" }]) {
    ok(await B.post("/api/expenses", { category: "Rent", amount: 5, description: "d", date: today }, { headers }), "expense");
  }
  ok(await B.post("/api/nurse-desc", { name: "Plain", rate: 10, category: "Services" }), "service");
  const item = rowsOf((await B.get("/api/nurse-desc")).body).find((s) => s.name === "Plain");
  ok(await B.put(`/api/nurse-desc/${id(item)}`, { ...item, rate: 20 }), "price");
  assert.equal(rowsOf((await B.get("/api/nurse-desc")).body).find((s) => s.name === "Plain").rate, 20);
  ok(await B.del(`/api/nurse-desc/${id(item)}`), "remove");
  assert.equal(rowsOf((await B.get("/api/nurse-desc")).body).length, 0);
});

test("money slips and the insurance bill know their branch, so they print its stamp and address", async () => {
  const p = await register("Synthetic Papers", east);
  const v = await visit(p, east);
  ok(await A.post("/api/expenses", { category: "Rent", amount: 71, description: "East paper", date: today }, at(east)), "paid expense");
  ok(await A.post("/api/expenses", { category: "Rent", amount: 72, description: "East due", date: today, paymentStatus: "Due" }, at(east)), "due expense");
  const book = ok(await A.get(`/api/accounts/day-book?startDate=${today}&endDate=${today}`, at(null)), "day book");
  assert.equal(String(rowsOf(book).find((r) => r.amount === 71)?.branchId), String(east._id));
  const dues = ok(await A.get("/api/accounts/dues", at(null)), "dues");
  assert.equal(String(dues.rows.find((r) => r.total === 72)?.branchId), String(east._id));
  const bill = ok(await A.get(`/api/patients/${p.UMRNo}/interim-bill?prescriptionId=${v.prescriptionId}`, at(east)), "insurance bill");
  assert.equal(String(bill.patient.branchId), String(east._id));
});
