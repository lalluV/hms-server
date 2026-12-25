// Checks that two older audit tests can no longer reach (they now stop earlier).
const test = require("node:test"), assert = require("node:assert/strict");
const { boot } = require("./harness");
let S; test.before(async () => { S = await boot(); }); test.after(() => S.stop());

test("a negative price is refused for a role that may set prices", async () => {
  for (const role of ["Admin", "LabTechnician"]) {
    const r = await S.A.post("/api/diagnostics", { name: "Neg " + role, price: -5 }, { role });
    assert.equal(r.status, 400, role);
  }
});

test("a signed public summary carries no script or event handler", async () => {
  const P = S.A.db.model("Patient"), I = S.A.db.model("IPAdmission");
  const p = await P.collection.insertOne({ hospitalId: S.A.h._id, UMRNo: "UMR-DOC", name: "Synthetic" });
  const a = await I.collection.insertOne({ hospitalId: S.A.h._id, UMRNo: "UMR-DOC", patientId: p.insertedId, patient_status: "Admitted" });
  const admissionId = String(a.insertedId);
  const summary = '<p>ok</p><img src=x onerror=alert(1)><svg/onload=alert(2)><a href="javascript:x()">l</a><script>bad()</script>';
  const saved = await S.A.post("/api/discharge-draft/UMR-DOC", { admissionId, summary, statusTransition: true, dischargeSummaryStatus: "approved" }, { role: "Doctor" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { createDischargeSummaryToken } = require("../../utils/dischargeSummaryToken");
  const token = createDischargeSummaryToken({ hospitalId: S.A.id, umrNo: "UMR-DOC", admissionId });
  const r = await (await fetch(`${S.base}/api/discharge-draft/public/${encodeURIComponent(token)}`)).json();
  assert.match(r.summary.html, /<p>ok<\/p>/);
  assert.doesNotMatch(r.summary.html, /onerror|onload|javascript:|<script/i);
});
