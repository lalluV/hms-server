// Settings end to end over the API: hospital details, stamps, branches, own profile, who signs a report, activity log
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, B;
test.before(async () => { env = await boot(); ({ A, B } = env); });
test.after(async () => { await env.stop(); });

const as = (role) => ({ role });
const PROFILE = "/api/auth/hospital-profile";
const M = (name) => A.db.model(name);
const picture = "https://files.example.test/stamp.png";
const settle = () => new Promise((r) => setTimeout(r, 250));
const logs = async (area) => (await A.get(`/api/activity-logs?area=${encodeURIComponent(area)}`, { headers: { "x-branch-id": "all" } })).body.rows;

test("wrong hospital details are refused with a reason for each field, and nothing is saved", async () => {
  const bad = await A.put(PROFILE, {
    name: " ", email: "nomail", phone: "12", zipCode: "12", website: "javascript:alert(1)", logoUrl: "javascript:alert(1)",
    address: { a: 1 }, productMode: "x", settings: { gstNumber: "ABC", panNumber: "1", labApproval: "yes", billPrintSettings: [] },
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.errors).sort(), [
    "address", "billPrintSettings", "email", "gstNumber", "labApproval", "logoUrl", "name", "panNumber", "phone", "productMode", "website", "zipCode",
  ]);
  assert.equal((await A.get(PROFILE)).body.name, "Synthetic hosp-a");
  const good = await A.put(PROFILE, {
    phone: "08562 245678, +91 98765 43210", website: "www.hospital.test", zipCode: "516 001", city: "Kadapa",
    settings: { gstNumber: "36abcde1234f1z5", panNumber: "abcde1234f", receiptFooterNote: "Get well\nsoon" },
  });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal(good.body.phone, "08562 245678, 9876543210");
  assert.equal(good.body.website, "https://www.hospital.test");
  assert.equal(good.body.zipCode, "516001");
  assert.equal(good.body.settings.gstNumber, "36ABCDE1234F1Z5");
  assert.equal(good.body.settings.receiptFooterNote, "Get well\nsoon");
  assert.equal(good.body.databaseName, undefined);
  assert.equal((await A.put(PROFILE, { name: "x" }, as("Doctor"))).status, 403);
});

test("an old odd detail does not stop the rest from being saved", async () => {
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { email: "old", "settings.gstNumber": "OLD" } });
  const r = await A.put(PROFILE, { email: "old", state: "AP", settings: { gstNumber: "OLD" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, "AP");
});

test("owners' numbers and referral shares go only to admins", async () => {
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { "settings.dailyDigest.recipients": [{ name: "Owner", phone: "9876543210" }], "settings.referralShares": { Doctor: { lab: 0.1 } } } });
  for (const role of env.ROLES) {
    const { settings } = (await A.get(PROFILE, as(role))).body;
    const isAdmin = ["Admin", "SuperAdmin"].includes(role);
    for (const key of ["dailyDigest", "proCommission", "referralShares"]) assert.equal(key in settings, isAdmin, `${role} ${key}`);
    assert.ok("labApproval" in settings);
  }
  await A.put(PROFILE, { settings: { proCommission: { threshold: 1 }, dailyDigest: { enabled: true } } });
  const kept = (await env.Hospital.findById(A.h._id).lean()).settings;
  assert.equal(kept.proCommission.threshold, 500000);
  assert.equal(kept.dailyDigest.enabled, false);
});

test("stamps: checked, one name each, kept inside the hospital, only for admins and IT", async () => {
  const stamp = { name: "Main seal", department: "General", category: "hospital", imageUrl: picture };
  for (const [o, field] of [[{ name: " " }, "name"], [{ department: "Nowhere" }, "department"], [{ category: "x" }, "category"], [{ imageUrl: "javascript:alert(1)" }, "imageUrl"], [{ isActive: "yes" }, "isActive"]]) {
    const r = await A.post("/api/stamps", { ...stamp, ...o });
    assert.equal(r.status, 400, field);
    assert.ok(r.body.errors[field], field);
  }
  const made = await A.post("/api/stamps", { ...stamp, hospitalId: B.id, createdBy: "Someone else" });
  assert.equal(made.status, 201);
  assert.equal(made.body.hospitalId, A.id);
  assert.equal(made.body.createdBy, "Admin hosp-a");
  assert.equal((await A.post("/api/stamps", { ...stamp, name: "main  SEAL" })).status, 409);
  const url = `/api/stamps/${made.body._id}`;
  assert.equal((await A.put(url, { name: "Seal", hospitalId: B.id })).body.hospitalId, A.id);
  assert.equal((await A.put(`${url}/toggle`, { isActive: false })).body.isActive, false);
  assert.equal((await A.put(`${url}/toggle`, { isActive: false })).body.isActive, false, "a second click changes nothing");
  assert.equal((await A.get("/api/stamps/category/hospital")).body.length, 0);
  assert.equal((await A.post("/api/stamps", { ...stamp, name: "IT" }, as("IT Support"))).status, 201);
  for (const role of ["Doctor", "Receptionist", "Accountant", "HR Manager"]) {
    assert.equal((await A.post("/api/stamps", { ...stamp, name: role }, as(role))).status, 403, role);
    assert.equal((await A.del(url, as(role))).status, 403, role);
  }
  assert.equal((await B.get(url)).status, 404);
  assert.equal((await B.del(url)).status, 404);
  assert.equal((await A.del(url)).status, 200);
  assert.equal((await A.del(url)).status, 404);
  await settle();
  assert.deepEqual((await logs("Stamp")).map((r) => r.action).reverse(), ["Stamp added", "Stamp changed", "Stamp turned off", "Stamp turned off", "Stamp added", "Stamp deleted"]);
});

test("a branch prints its own stamp, and the other branches the shared one", async () => {
  const { hospitalStampFor } = require("../../utils/hospitalDetails");
  const branch = (await A.hmsAdmin("POST", "/api/branches", { name: "Stamp branch", code: "STB" })).body;
  const seal = (name, forBranch) => A.post("/api/stamps", { name, department: "General", category: "hospital", imageUrl: `https://files.example.test/${name}.png`, forBranch });
  assert.equal((await seal("lost", "6b0000000000000000000000")).status, 400);
  assert.equal((await seal("lost", { $ne: 1 })).body.forBranch ?? null, null);
  await M("Stamp").deleteMany({});
  const on = async (id) => (await hospitalStampFor(A.db, A.h._id, id))?.name ?? null;
  const own = await seal("own", branch._id);
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.deepEqual([await on(branch._id), await on(null)], ["own", null], "never another branch's stamp");
  await seal("shared", "");
  assert.deepEqual([await on(branch._id), await on(null)], ["own", "shared"]);
  await A.put(`/api/stamps/${own.body._id}/toggle`, { isActive: false });
  assert.equal(await on(branch._id), "shared");
  await A.put(`/api/stamps/${own.body._id}`, { forBranch: "" });
  assert.equal((await M("Stamp").findById(own.body._id).lean()).forBranch, null);
  await M("Stamp").deleteMany({});
  assert.equal((await A.hmsAdmin("DELETE", `/api/branches/${branch._id}`)).status, 200);
});

test("branches: one name, real phone, and not closed while people depend on it", async () => {
  const north = await A.hmsAdmin("POST", "/api/branches", { name: "North  Clinic", code: "north", phone: "9876543210", address: "2 North Road, Kadapa" });
  assert.equal(north.status, 201);
  assert.equal(north.body.name, "North Clinic");
  assert.equal((await A.hmsAdmin("POST", "/api/branches", { name: "north clinic", code: "N2" })).status, 409);
  assert.equal((await A.hmsAdmin("POST", "/api/branches", { name: "South", code: "NORTH" })).status, 409);
  assert.equal((await A.hmsAdmin("POST", "/api/branches", { name: "South", code: "S", phone: "abc" })).status, 400);
  for (const role of ["SuperAdmin", "Admin", "Receptionist"]) {
    assert.equal((await A.post("/api/branches", { name: "South", code: "S" }, as(role))).status, 403, `${role} cannot add a branch`);
  }
  const id = north.body._id, close = () => A.hmsAdmin("PUT", `/api/branches/${id}`, { active: false });

  const stay = await M("IPAdmission").create({ hospitalId: A.h._id, UMRNo: "UMR-B1", patientName: "Synthetic", ipNumber: "IP-B1", patient_status: "Admitted", patientId: A.h._id, admissionDate: "2026-12-20", branchId: id });
  // The hospital corrects what prints on its papers, nothing else.
  const own = await A.put(`/api/branches/${id}`, { phone: "9876500000", name: "Other", code: "OTH", active: false });
  assert.deepEqual([own.status, own.body.phone, own.body.name, own.body.code, own.body.active], [200, "9876500000", "North Clinic", "NORTH", true]);
  assert.equal((await A.del(`/api/branches/${id}`)).status, 403);
  assert.match((await close()).body.message, /1 patient is still admitted/);
  await M("IPAdmission").updateOne({ _id: stay._id }, { $set: { patient_status: "Discharged" } });

  await A.put(`/api/staff/${A.staff.Nurse.id}`, { branchIds: [id] });
  const stuck = await close();
  assert.equal(stuck.status, 409);
  assert.match(stuck.body.message, /Nurse hosp-a works only in this branch/);
  await A.put(`/api/staff/${A.staff.Nurse.id}`, { branchIds: [] });
  assert.equal((await A.hmsAdmin("DELETE", `/api/branches/${id}`)).status, 409, "it has a stay");
  assert.equal((await close()).status, 200);
  assert.equal((await A.hmsAdmin("PUT", `/api/branches/${id}`, { active: true })).status, 200);
});

test("a branch with only a service bill, consultation bill or claim cannot be deleted", async () => {
  for (const name of ["Action", "Consultation", "InsuranceClaim"]) {
    const branch = (await A.hmsAdmin("POST", "/api/branches", { name: `For ${name}`, code: name })).body;
    await M(name).collection.insertOne({ hospitalId: A.h._id, branchId: new env.mongoose.Types.ObjectId(branch._id) });
    assert.equal((await A.hmsAdmin("DELETE", `/api/branches/${branch._id}`)).status, 409, name);
    await M(name).collection.deleteMany({ branchId: new env.mongoose.Types.ObjectId(branch._id) });
    assert.equal((await A.hmsAdmin("DELETE", `/api/branches/${branch._id}`)).status, 200, name);
  }
});

test("a public lab report is signed only by the person who did it, with the branch's address", async () => {
  const { createLabReportToken } = require("../../utils/labReportToken");
  const north = (await A.get("/api/branches")).body.find((b) => b.name === "North Clinic");
  await M("Staff").updateOne({ _id: A.staff.LabTechnician._id }, { $set: { signatureUrl: "https://files.example.test/tech.png" } });
  const make = (o = {}, item = {}) => M("DiagnosticsReceipt").create({
    hospitalId: A.h._id, receiptId: `L-${Math.random()}`, patientName: "Synthetic", patientId: "UMR-L", doctorName: "Outside Doctor",
    items: [{ name: "Sugar", deptname: "Biochemistry", resultStatus: "completed", parameters: [{ name: "Sugar", result: "90" }], ...item }], ...o,
  });
  const see = async (bill) => (await A.get(`/api/diagnostics-receipts/public/${createLabReportToken({ hospitalId: A.id, receiptId: String(bill._id) })}`, { token: null })).body;

  const unsigned = await see(await make());
  assert.equal(unsigned.signerName, "", "not the referring doctor");
  assert.equal(unsigned.signatureUrl, null, "not any technician who has a signature");
  assert.equal(unsigned.hospital.city, "Kadapa");
  const done = await see(await make({ branchId: north._id, createdAt: new Date("2026-01-01") }, { completedBy: "LabTechnician hosp-a", completedAt: "2026-01-03T05:00:00.000Z" }));
  assert.equal(done.reportedAt, "2026-01-03T05:00:00.000Z", "dated when the result was finished, not billed");
  assert.equal(done.signerName, "LabTechnician hosp-a");
  assert.equal(done.signatureUrl, "https://files.example.test/tech.png");
  assert.equal(done.hospital.address, "2 North Road, Kadapa");
  assert.equal(done.hospital.phone, "9876500000", "as the hospital corrected it");
  const approved = await see(await make({ approvals: { lab: { needed: true, by: { staffId: String(A.staff.Doctor._id), name: "Doctor hosp-a" }, at: new Date() } } }, { completedBy: "LabTechnician hosp-a" }));
  assert.equal(approved.signerName, "Doctor hosp-a");
  assert.equal(approved.signatureLabel, "Approved by");
  assert.equal(approved.signatureUrl, null, "the doctor has no signature on file");
});

test("a doctor cannot change their own fee, joining date or role", async () => {
  const me = A.staff.Doctor;
  const r = await A.put(`/api/staff/${me.id}`, { opCharges: "999", joinDate: "2020-01-01", type: "Admin", qualification: "MD" }, as("Doctor"));
  assert.equal(r.status, 200);
  assert.equal(r.body.qualification, "MD");
  assert.equal(r.body.type, "Doctor");
  assert.notEqual(r.body.opCharges, "999");
  assert.notEqual(r.body.joinDate, "2020-01-01");
});

test("the activity log shows changes to the hospital, branches, staff and cancelled bills, only to admins", async () => {
  await A.put(PROFILE, { productMode: "clinical" });
  await A.put(PROFILE, { productMode: "full", settings: { billPrintSettings: { paperSize: "A5" } } });
  await A.put(`/api/staff/${A.staff.Phlebotomist.id}/reset-password`, { newPassword: "Another#123" });
  await A.put(`/api/staff/${A.staff.PRO.id}/status`, { active: false });
  // Branches were added above, so work happens in one of them.
  const main = (await A.get("/api/branches")).body.find((b) => b.isDefault);
  const here = (role = "Admin") => ({ role, headers: process.env.TEST_BRANCH ? {} : { "x-branch-id": main._id } });
  const p = await M("Patient").create({ hospitalId: A.h._id, UMRNo: "UMR-X1", name: "Synthetic Cancel", age: "30", gender: "Male", phone: "9007700001" });
  const service = (await A.post("/api/nurse-desc", { name: "Dressing", rate: 200, category: "Service Charges" }, here())).body;
  const bill = (await A.post("/api/actions", { patientId: p.UMRNo, items: [{ service_code: service.service_code, name: "Dressing", rate: 200, quantity: 1 }], paymentType: "cash" }, here("Nurse"))).body;
  assert.ok(bill._id, JSON.stringify(bill));
  const cancelled = await A.post(`/api/actions/${bill._id}/cancel`, { reason: "Wrong patient", method: "cash" }, here());
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  await A.post("/api/adjustments", { items: [{ item_code: "X1", name: "Cotton", quantities: 3, type: "Deduction" }] }, here());
  await settle();
  assert.match((await logs("Stock correction"))[0]?.detail || "", /Cotton -3/);

  const hospital = await logs("Hospital details");
  assert.ok(hospital.some((r) => r.changes.some((c) => c.field === "Phone")));
  for (const action of ["Billing turned off", "Billing turned on", "Print settings changed"]) assert.ok(hospital.some((r) => r.action === action), action);
  const branch = (await logs("Branch")).map((r) => r.action);
  for (const action of ["Branch added", "Branch closed", "Branch opened", "Branch deleted"]) assert.ok(branch.includes(action), action);
  const staff = await logs("Staff");
  assert.ok(staff.some((r) => r.action === "Password reset" && r.detail.startsWith("Phlebotomist hosp-a")));
  assert.ok(staff.some((r) => r.action === "Account turned off"));
  assert.ok(!JSON.stringify(staff).includes("Another#123"), "never the password");
  const bills = await logs("Service / procedure bill");
  assert.match(bills.find((r) => r.action === "Bill cancelled")?.detail || "", /₹200 given back, Wrong patient/);
  assert.ok((await A.get("/api/activity-logs?search=Wrong%20patient")).body.total >= 1, "found by its reason");
  assert.equal((await B.get("/api/activity-logs")).body.total, 0);
  for (const role of env.ROLES) {
    if (["Admin", "SuperAdmin", "PRO", "Phlebotomist"].includes(role)) continue;
    assert.equal((await A.get("/api/activity-logs", as(role))).status, 403, role);
  }
});
