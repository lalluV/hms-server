// Runs the real frontend helpers (bundled in memory, source unchanged).
const test = require("node:test"); const assert = require("node:assert/strict"); require("./guard"); const path = require("path"), fs = require("fs"), os = require("os"); let m;
test.before(async () => {
  const { loadPanel } = require("./F1-bundle"); await loadPanel(); const HMS = path.resolve(__dirname, "../../../hms"); const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "f8-")), "o.cjs");
  await require(path.join(HMS, "node_modules/esbuild")).build({ stdin: { contents: `export * from "./src/helpers/ipdClinicalNoteApply.js"; export { getClinicalNotesText, splitClinicalNotesForPrint } from "./src/components/Prescription/PrescriptionPrintBody.jsx";`, resolveDir: HMS, loader: "js" }, bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent", jsx: "automatic", define: { "import.meta.env": "{}" }, loader: { ".js": "jsx", ".svg": "dataurl", ".png": "dataurl", ".jpg": "dataurl", ".jpeg": "dataurl", ".css": "empty", ".webp": "dataurl", ".mp3": "dataurl" } }); m = require(out);
});
const note = (content) => ({ doctorNotes: [{ content }] });
test("F8a-001 printed prescription shows the patient's allergy (doctor note present)", () => { const t = m.getClinicalNotesText(note("Complaints:\n• Fever 3 days\n\nAdvice:\n• Rest"), { allergiesHistory: "Penicillin anaphylaxis" }); assert.match(t, /Penicillin/, JSON.stringify(t)); });
test("F8a-001 printed prescription shows the patient's allergy (no doctor note)", () => { const t = m.getClinicalNotesText({ symptoms: "Fever", provisionalDiagnosis: "Viral fever" }, { allergiesHistory: "Penicillin anaphylaxis" }); assert.match(t, /Penicillin/, JSON.stringify(t)); });
test("F8a-002 'No fever, cough, vomiting' does not print cough as present", () => { const t = m.getClinicalNotesText(note("Complaints:\nNo fever, cough, vomiting"), {}); assert.doesNotMatch(t, /^\W*(cough|vomiting)\W*$/im, JSON.stringify(t)); });
test("F8a-004 dose change stops the old strength and adds the new one", () => { const old = [{ name: "Telma 40", item_code: "T40", isActive: true }]; const stopped = m.applyStopMedicinesForIpd(old, [{ name: "Telma 40" }], { name: "D" }); const after = m.appendIpdTreatment(stopped, [{ name: "Telma 80", item_code: "T80", isActive: true }]); assert.ok(after.some((x) => x.name === "Telma 80" && x.isActive !== false), JSON.stringify(after.map((x) => [x.name, x.isActive]))); });
test("F8a-005 stopping Adrenaline leaves Noradrenaline running", () => { const a = m.applyStopMedicinesForIpd([{ name: "Adrenaline", isActive: true }, { name: "Noradrenaline", isActive: true }], [{ name: "Adrenaline" }], { name: "D" }); assert.equal(a.find((x) => x.name === "Noradrenaline").isActive, true); });
test("control: stopping one unrelated medicine leaves the other alone", () => { const a = m.applyStopMedicinesForIpd([{ name: "Pantop 40", isActive: true }, { name: "Ceftriaxone", isActive: true }], [{ name: "Pantop 40" }], { name: "D" }); assert.deepEqual(a.map((x) => x.isActive), [false, true]); });
for (const [n, o, w] of [["same medicine, OD to BD", { name: "Telma 40", item_code: "T40", frequency: "OD", dosages: [{ time: "Morning" }] }, { name: "Telma 40", item_code: "T40", frequency: "BD", dosages: [{ time: "Morning" }, { time: "Evening" }] }], ["new strength, same generic name", { name: "Telma 40", generic_name: "Telmisartan", item_code: "T40" }, { name: "Telma 80", generic_name: "Telmisartan", item_code: "T80" }]])
  test(`F8a-004b ${n}: the replacement order is added`, () => { const s = m.applyStopMedicinesForIpd([{ ...o, isActive: true }], [{ name: o.name }], { name: "D" }); const a = m.appendIpdTreatment(s, [{ ...w, isActive: true }]); assert.ok(a.some((x) => x.isActive !== false), "no active medicine left: " + JSON.stringify(a.map((x) => [x.name, x.isActive]))); });
const running = (rows) => rows.filter((x) => x.isActive !== false).map((x) => x.name);
const stopOn = (chart, said) => m.applyStopMedicinesForIpd(chart.map((name) => ({ name, isActive: true })), [{ name: said }], { name: "D" });
test("fix: stopping Telma leaves the combination Telma AM running", () => assert.deepEqual(running(stopOn(["Telma 40", "Telma AM"], "Telma")), ["Telma AM"]));
test("fix: a short name stops the only medicine it can mean", () => assert.deepEqual(running(stopOn(["Telma AM", "Pantop 40"], "Telma")), ["Pantop 40"]));
test("fix: a name that could mean two medicines stops neither and is reported", () => {
  const chart = [{ name: "Telma AM", isActive: true }, { name: "Telma H", isActive: true }];
  assert.deepEqual(running(m.applyStopMedicinesForIpd(chart, [{ name: "Telma" }], { name: "D" })), ["Telma AM", "Telma H"]);
  assert.deepEqual(m.unmatchedWardOrders(chart, [{ name: "Telma" }, { name: "Telma H" }]), ["Telma"]);
});
for (const [label, chartRow, said] of [["without dose details", { name: "Pantop 40", item_code: "P", frequency: { value: 1 }, route: "IV", dosages: [{ time: "Morning", dose: 1 }] }, { name: "Pantop 40", item_code: "P" }], ["with a form prefix and no strength", { name: "Pantop 40", item_code: "P" }, { name: "Inj Pantop", item_code: "P" }]])
  test(`fix: restating a running medicine ${label} adds no second order`, () => assert.equal(m.appendIpdTreatment([{ ...chartRow, isActive: true }], [{ ...said, isActive: true }]).length, 1));
test("fix: a changed dose replaces the running order and is reported", () => {
  const ward = [{ name: "Telma 40", isActive: true }, { name: "Pantop 40", isActive: true }];
  const incoming = [{ name: "Telma 80", isActive: true }, { name: "Ceftriaxone 1g", isActive: true }];
  const after = m.appendIpdTreatment(ward, incoming);
  assert.deepEqual(m.replacedWardOrders(ward, after), ["Telma 40"]);
  assert.deepEqual(after.filter((o) => o.isActive !== false).map((o) => o.name), ["Pantop 40", "Telma 80", "Ceftriaxone 1g"]);
});
