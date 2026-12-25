// Who may reach what, and what may never come out.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("path");
const { boot, SRV } = require("./harness"); const { endpoints } = require("./endpoints");
const { serviceReady } = require("./service-fixtures");
const { safeHtml } = require("../../utils/safeHtml");
let S, A, B; test.before(async () => { S = await boot(); A = S.A; B = S.B; }); test.after(() => S.stop());
const status = async (method, url, role) => (await A.call(method, url, method === "GET" ? undefined : {}, { role })).status;

test("HR and IT cannot open patient bills, results or summaries", async () => {
  for (const role of ["HR Manager", "IT Support"])
    for (const url of ["actions", "advance-receipts", "pharmacy-receipts", "diagnostics-receipts", "diagnostics-users", "indent-store", "discharge-draft/U1", "patients", "insurance-cases", "accounts/dues"])
      assert.equal(await status("GET", `/api/${url}`, role), 403, `${role} ${url}`);
});
test("bills are not deleted by the staff who raise them", async () => {
  for (const role of ["Receptionist", "Nurse", "Pharmacist", "Accountant", "Doctor"])
    for (const kind of ["actions", "consultations", "pharmacy-receipts", "diagnostics-receipts", "advance-receipts"])
      assert.equal(await status("DELETE", `/api/${kind}/64b000000000000000000001`, role), 403, `${role} ${kind}`);
});
test("price lists, stamps and suppliers are changed only by the staff who keep them", async () => {
  for (const [url, no, yes] of [["nurse-desc", "Nurse", "Admin"], ["stamps", "Nurse", "IT Support"], ["vendors", "Receptionist", "Pharmacist"], ["advance-receipts", "Pharmacist", "Receptionist"], ["clinical-order-packages", "Accountant", "Doctor"]]) {
    assert.equal(await status("POST", `/api/${url}`, no), 403, `${no} ${url}`);
    assert.notEqual(await status("POST", `/api/${url}`, yes), 403, `${yes} ${url}`);
  }
});
test("the older upload addresses follow the same rules", async () => {
  for (const url of ["/api/delete-file", "/api/upload/delete-file"]) assert.equal(await status("POST", url, "Nurse"), 403, url);
  for (const url of ["/api/stamp", "/api/upload/stamp"]) assert.equal(await status("POST", url, "Doctor"), 403, url);
});
test("writing a discharge summary stays with clinical staff", async () => {
  assert.equal(await status("POST", "/api/discharge-draft/U1", "Accountant"), 403);
});
test("every address needs a sign-in, except the public ones", async () => {
  const open = /\/public\/|\/auth\/(login|register|tenant-info)|autocomplete|diagnostics-users\/(phone|send-otp|verify-otp)/;
  const url = (e) => e.url.replace(/:(\w+)\??/g, "64b000000000000000000001").replace(/\*\w+/g, "x");
  const leaks = [];
  // The docmynd.com trial form posts here without a login. Reading and changing leads stays closed.
  const leadForm = (e) => e.method === "POST" && /^\/api\/leads\/?$/.test(e.url);
  const all = endpoints(SRV).filter((e) => !open.test(e.url) && !leadForm(e));
  // A few at a time: hundreds of connections at once are reset by the computer.
  for (let i = 0; i < all.length; i += 25) await Promise.all(all.slice(i, i + 25).map(async (e) => {
    const r = await A.call(e.method, url(e), ["GET", "DELETE"].includes(e.method) ? undefined : {}, { token: null });
    if (![401, 403, 429].includes(r.status)) leaks.push(`${r.status} ${e.method} ${e.url}`);
  }));
  assert.deepEqual(leaks, []);
});
test("a wrong date is refused, not a server error", async () => {
  for (const url of ["actions", "indent-store", "pharmacy-receipts", "advance-receipts"])
    assert.equal(await status("GET", `/api/${url}/date-range?startDate=x`, "Admin"), 400, url);
});
test("one hospital cannot read another's records by id", async () => {
  const bill = await S.B.db.model("PharmacyReceipt").create({ hospitalId: S.B.h._id, receiptId: "OTHER-1", type: "pharmacy-sale", items: [], totalAmount: 1 });
  assert.equal((await A.get(`/api/pharmacy-receipts/${bill._id}`)).status, 404);
  assert.equal((await A.get("/api/pharmacy-receipts?hospitalId=" + S.B.id)).body && JSON.stringify((await A.get("/api/pharmacy-receipts?hospitalId=" + S.B.id)).body).includes("OTHER-1"), false);
});
test("report text cannot carry code", () => {
  for (const bad of ["<img src=x onerror=alert(1)>", '<img src="x"onerror=alert(1)>', "<svg/onload=alert(1)>", "<scr<script></script>ipt>alert(1)</script>", '<a href="javascript:alert(1)">a</a>', "<iframe src=//x></iframe>", "<style>*{}</style>"])
    assert.ok(!/onerror|onload|<script|javascript:|<iframe|<style|<svg/i.test(safeHtml(bad)), bad);
  const good = '<p style="color:red">Hb &lt; 8 on day = 2</p><table><tr><td>1</td></tr></table>';
  assert.equal(safeHtml(good), good);
});

test("staff see colleagues without birth date or home place; managers and the person themself see all", async () => {
  await A.db.model("Staff").updateOne({ _id: A.staff.Doctor._id }, { $set: { dateOfBirth: "1980-01-01", location: "Home Street" } });
  const seen = async (role) => (await A.get("/api/staff", { role })).body.find((s) => s.name === A.staff.Doctor.name);
  for (const role of ["Nurse", "Receptionist", "Pharmacist"]) {
    const row = await seen(role);
    assert.ok(row.phone, "work details stay"); assert.equal(row.dateOfBirth, undefined, role); assert.equal(row.location, undefined, role);
    assert.equal((await A.get(`/api/staff/${A.staff.Doctor.userId}`, { role })).body.dateOfBirth, undefined, role);
  }
  for (const role of ["Doctor", "Admin", "HR Manager"]) assert.equal((await seen(role)).dateOfBirth, "1980-01-01", `${role} sees it`);
});

test("a department belongs to its hospital, and a new name reaches its staff", async () => {
  const made = await A.post("/api/departments", { name: "Eye", hod_name: "X" }, { role: "HR Manager" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await A.db.model("Staff").updateOne({ _id: A.staff.Nurse._id }, { $set: { department: "Eye" } });
  const url = `/api/departments/${made.body._id}`;
  for (const r of [await B.get(url), await B.put(url, { name: "Taken" }), await B.del(url)]) assert.equal(r.status, 404);
  assert.equal((await A.put(url, { name: "Ophthalmology" }, { role: "HR Manager" })).status, 200);
  assert.equal((await A.db.model("Staff").findById(A.staff.Nurse._id).lean()).department, "Ophthalmology");
  assert.equal((await A.put(url, { name: "Hack" }, { role: "Nurse" })).status, 403);
});

test("many good sign-ins never lock an account; many wrong passwords do", async () => {
  const login = (password, userId) => A.call("POST", "/api/auth/login", { userId, password }, { token: "", headers: { origin: `http://${A.code}.localhost:5173` } });
  const desk = A.staff.Receptionist.userId, nurse = A.staff.Nurse.userId;
  for (let i = 0; i < 14; i++) assert.equal((await login("Audit#12345", desk)).status, 200, `sign-in ${i + 1}`);
  const wrong = [];
  for (let i = 0; i < 12; i++) wrong.push((await login("Wrong#12345", nurse)).status);
  assert.equal(wrong.at(-1), 429, wrong.join(" "));
});

test("no bill or price can be below zero, and an edit cannot move or re-sign a bill", async () => {
  const ref = { patientId: "UMR-NEG", patientName: "Neg", paymentStatus: "Paid", paymentType: "cash" };
  await serviceReady(A, { patients: ["UMR-NEG"], services: [["DRS", "Large dressing", 200]] });
  for (const url of ["actions", "consultations", "diagnostics-receipts", "pharmacy-receipts"]) {
    const type = { actions: "action", consultations: "consultation", "diagnostics-receipts": "lab-sale", "pharmacy-receipts": "pharmacy-sale" }[url];
    const r = await A.post(`/api/${url}`, { ...ref, receiptId: `NEG-${url}`, type, items: [{ name: "X", rate: 100, quantity: 1 }], totalAmount: -200, baseTotalAmount: -200 });
    assert.equal(r.status, 400, url);
  }
  const line = await A.post("/api/actions", { ...ref, receiptId: "NEG-line", items: [{ name: "Dressing", rate: -200, quantity: 1 }], totalAmount: 0 });
  assert.equal(line.status, 400);

  const ok = await A.post("/api/actions", { ...ref, receiptId: "POS-1", items: [{ service_code: "DRS", name: "Dressing", rate: 200, quantity: 1 }], totalAmount: 200, baseTotalAmount: 200 });
  assert.equal(ok.status, 201);
  const edit = await A.put(`/api/actions/${ok.body._id}`, { paymentStatus: "Paid", hospitalId: "6b26f5a55a804cec2ae017fd", modifiedBy: [{ user: "Someone else" }] });
  assert.equal(edit.status, 200);
  assert.equal(String(edit.body.hospitalId), String(ok.body.hospitalId));
  assert.equal(edit.body.modifiedBy[0].user, ok.body.modifiedBy[0].user);

  const price = { service_code: "NEG-S", name: "Dressing", category: "Service Charges" };
  assert.equal((await A.post("/api/nurse-desc", { ...price, rate: -5 })).status, 400);
  const good = await A.post("/api/nurse-desc", { ...price, rate: 50 });
  assert.equal(good.status, 201);
  assert.equal((await A.put(`/api/nurse-desc/${good.body._id}`, { rate: -5 })).status, 400);
});
