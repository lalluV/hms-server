const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
process.env.JWT_SECRET = process.env.JWT_SECRET || "x".repeat(48);
const { diffRecords, compactChanges, mergeChanges } = require("../utils/activityDiff");
const { activityLogger, matchRule } = require("../middleware/activityLogger");
const { hasPermission } = require("../config/rolePermissions");

const HID = "64b000000000000000000001";
const SID = "64b000000000000000000002";

test("diff lists old and new values and skips bookkeeping", () => {
  const { changes } = diffRecords(
    { updatedAt: 1, vitals: { bp: "120/80", pulse: "80" }, meds: [{ id: "1", name: "Dolo", dose: "650" }] },
    { updatedAt: 2, vitals: { bp: "130/80", pulse: "80" }, meds: [{ id: "1", name: "Dolo", dose: "500" }, { id: "2", name: "Pan" }] },
  );
  assert.deepEqual(changes.map((c) => [c.field, c.from, c.to]), [
    ["Vitals › Bp", "120/80", "130/80"],
    ["Meds › Dolo › Dose", "650", "500"],
    ["Meds › Pan", "", "Name: Pan"],
  ]);
});

test("clinical < and > signs survive in logged text", () => {
  const { changes } = diffRecords({ note: "SpO2 < 90" }, { note: "SpO2 < 90 and > 85" });
  assert.equal(changes[0].to, "SpO2 < 90 and > 85");
});

test("autosaves keep the first old value and drop undone edits", () => {
  assert.deepEqual(
    mergeChanges([{ field: "A", from: "1", to: "2" }, { field: "B", from: "x", to: "y" }], [{ field: "A", from: "2", to: "3" }, { field: "B", from: "y", to: "x" }]),
    [{ field: "A", from: "1", to: "3" }],
  );
});

test("only admins may read logs; nested paths do not match the parent rule", () => {
  assert.equal(hasPermission("Admin", "activity.read"), true);
  for (const role of ["Doctor", "MO", "LabTechnician", "Nurse"]) assert.equal(hasPermission(role, "activity.read"), false);
  assert.equal(matchRule("PUT", "/api/ip-admissions/1/era").rule.area, "ERA form");
  assert.equal(matchRule("PUT", "/api/ip-admissions/1").rule.area, "Inpatient record");
  assert.equal(matchRule("GET", "/api/patients/1"), null);
});

const chain = (value) => {
  const q = { sort: () => q, select: () => q, lean: async () => value };
  return q;
};
async function run({ method, path, docs, models = {}, body = {}, reply = {}, status = 200 }) {
  const created = [];
  let reads = 0;
  const req = {
    method, baseUrl: "", path, body, query: {}, hospitalId: HID, user: { id: SID, type: "Doctor", userId: "EMP1" },
    tenantDb: {
      model: (name) => {
        if (name === "ActivityLog") return { create: async (r) => created.push(r), findOne: () => chain(null) };
        if (name === "Staff") return { findById: () => chain({ name: "Dr. Test" }) };
        if (name === "Patient" && !models.Patient) return { findOne: () => chain({ UMRNo: "U1", name: "Patient One" }) };
        if (name === "IPAdmission" && !path.includes("ip-admissions")) return { findOne: () => chain(null), exists: async () => null };
        return { findOne: () => chain(docs[Math.min(reads++, docs.length - 1)]) };
      },
    },
  };
  const res = new EventEmitter();
  res.statusCode = status;
  res.json = () => res;
  await activityLogger(req, res, () => {});
  res.json(reply);
  res.emit("finish");
  await new Promise((r) => setTimeout(r, 20));
  return created;
}
const doc = { _id: "64b000000000000000000009", UMRNo: "U1" };

test("ERA edit is recorded with person and patient, and keeps the old words", async () => {
  const [row] = await run({ method: "PUT", path: `/api/ip-admissions/${doc._id}/era`, docs: [{ ...doc, ernote: "Fever" }, { ...doc, ernote: "Fever, cough" }] });
  assert.equal(row.actor.name, "Dr. Test");
  assert.equal(row.actor.role, "Doctor");
  assert.equal(row.patientName, "Patient One");
  assert.deepEqual(row.changes, [{ field: "Presenting complaints", from: "Fever", to: "Fever, cough" }]);
});

test("summary approval is named as such", async () => {
  const [row] = await run({ method: "POST", path: "/api/discharge-draft/U1", docs: [{ ...doc, dischargeSummaryStatus: "pending_approval" }, { ...doc, dischargeSummaryStatus: "approved" }] });
  assert.equal(row.action, "Approved and signed");
});

test("WhatsApp send records the number; failed requests record nothing", async () => {
  const args = { method: "POST", path: `/api/diagnostics-receipts/${doc._id}/send-whatsapp`, docs: [doc], reply: { destination: "919000000000" } };
  assert.equal((await run(args))[0].detail, "Sent to 919000000000");
  assert.equal((await run({ ...args, status: 500 })).length, 0);
});

test("deleting names the record without copying it", async () => {
  const [row] = await run({ method: "DELETE", path: `/api/diagnostics-receipts/${doc._id}`, docs: [{ ...doc, totalAmount: 500 }] });
  assert.equal(row.action, "Deleted");
  assert.equal(row.detail, "Amount 500");
  assert.deepEqual(row.changes, []);
});

test("routine saves are not logged", async () => {
  for (const [method, path] of [
    ["POST", "/api/diagnostics-receipts"], ["POST", "/api/prescriptions"], ["POST", "/api/ip-admissions"],
    ["POST", "/api/ip-admissions/1/transfer-bed"], ["DELETE", "/api/appointments/1"], ["POST", "/api/patients/1/outside-reports"],
    ["POST", "/api/prescriptions/U1/1/send-whatsapp"], ["POST", "/api/certificates/1/send-whatsapp"],
  ]) assert.equal(matchRule(method, path), null, path);
  const put = (path, a, b) => run({ method: "PUT", path, docs: [{ ...doc, ...a }, { ...doc, ...b }] });
  assert.equal((await put(`/api/patients/${doc._id}`, { age: 40 }, { age: 41 })).length, 0);
  assert.equal((await put(`/api/pharmacy-receipts/${doc._id}`, { totalAmount: 500 }, { totalAmount: 400 })).length, 1);
  assert.equal((await put(`/api/pharmacy-receipts/${doc._id}`, { paymentStatus: "due" }, { paymentStatus: "paid" })).length, 0);
  assert.equal((await put(`/api/ip-admissions/${doc._id}`, { nurseNotes: "a", consultantDoctor: "A" }, { nurseNotes: "b", consultantDoctor: "B" })).length, 0);
  assert.equal((await put(`/api/diagnostics-receipts/${doc._id}`, { items: [{ _id: "1", name: "CBC", resultStatus: "pending" }] }, { items: [{ _id: "1", name: "CBC", resultStatus: "completed" }] })).length, 0);
});

test("first lab results are not logged; a corrected result keeps both values", async () => {
  const items = (result) => ({ items: [{ _id: "1", name: "CBC", parameters: [{ id: "hb", name: "Hb", result }, { id: "w", name: "WBC", result: result && "9000" }] }] });
  const save = async (a, b) => (await run({ method: "PUT", path: `/api/diagnostics-receipts/${doc._id}`, docs: [{ ...doc, ...items(a) }, { ...doc, ...items(b) }] }))[0];
  assert.equal(await save("", "11.2"), undefined);
  const fixed = await save("11.2", "12.1");
  assert.equal(fixed.area, "Lab report");
  assert.deepEqual(fixed.changes, [{ field: "CBC › Hb › Result", from: "11.2", to: "12.1" }]);
});

test("summary text is named, medicines and diagnosis keep short values", () => {
  const { changes } = diffRecords(
    { hospitalCourse: "x".repeat(900), finalDiagnosis: "Dengue", dischargeMedications: [{ name: "Dolo", duration: "3 days" }] },
    { hospitalCourse: "y".repeat(900), finalDiagnosis: `Dengue ${"z".repeat(200)}`, dischargeMedications: [{ name: "Dolo", duration: "5 days" }] },
  );
  const out = compactChanges(changes).changes;
  assert.deepEqual(out.find((c) => c.field === "Hospital Course"), { field: "Hospital Course" });
  assert.deepEqual(out.find((c) => c.field.startsWith("Discharge medicines")), { field: "Discharge medicines › Dolo › Duration", from: "3 days", to: "5 days" });
  assert.equal(out.find((c) => c.field === "Final Diagnosis").to.length, 60);
  assert.ok(JSON.stringify(out).length < 400);
});

test("joined saves keep section names once", () => {
  assert.deepEqual(mergeChanges([{ field: "A" }], [{ field: "A" }, { field: "B" }]), [{ field: "A", from: undefined, to: undefined }, { field: "B" }]);
});

test("giving a ward dose is not logged", async () => {
  const dose = (history) => ({ ...doc, treatment: [{ item_code: "1", name: "Dolo", history }] });
  for (const path of [`/api/ip-admissions/${doc._id}`, `/api/ip-admissions/${doc._id}/era`]) {
    assert.equal((await run({ method: "PUT", path, docs: [dose([]), dose([{ action: "Dose Given" }])] })).length, 0);
  }
});
