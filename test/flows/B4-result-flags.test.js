const test = require("node:test"); const assert = require("node:assert/strict"); const path = require("path"); const fs = require("fs"); const os = require("os"); const { pathToFileURL } = require("url");
require("./guard"); const HMS = path.resolve(__dirname, "../../../hms"); const esbuild = require(path.join(HMS, "node_modules/esbuild")); let m;
test.before(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "b4-")); const out = path.join(d, "o.mjs");
  const stub = { name: "stub", setup(b) { b.onResolve({ filter: /mongoApi$|config\/api$/ }, (a) => ({ path: a.path, namespace: "s" })); b.onLoad({ filter: /.*/, namespace: "s" }, () => ({ contents: "const f=()=>{};export default {};export const mongoGetData=f,mongoGetDataById=f,mongoCreateData=f,mongoUpdateData=f,mongoDeleteData=f,mongoGetDataByQuery=f;" })); } };
  await esbuild.build({ entryPoints: [path.join(HMS, "src/services/mongoDiagnosticsReceiptsService.js")], bundle: true, format: "esm", outfile: out, plugins: [stub], logLevel: "silent" }); m = await import(pathToFileURL(out));
});
const v = (r, range, p = { age: "40", gender: "Male" }) => m.validateTestResult(r, { normal_range: { adult_male: range, adult_female: range, child: "" } }, p).isAbnormal;
test("B4-025 three-decimal results keep their decimal point", () => { const got = { "TSH 0.003": v("0.003", "0.4-4.5"), "TSH 0.001": v("0.001", "0.4-4.5"), "SG 1.050": v("1.050", "1.005-1.030"), "Troponin 0.020 (ref 0-0.04)": v("0.020", "0-0.04") }; console.log(got); assert.deepEqual(got, { "TSH 0.003": true, "TSH 0.001": true, "SG 1.050": true, "Troponin 0.020 (ref 0-0.04)": false }); });
test("B4-026 one-sided and qualitative ranges are flagged", () => { const got = { "Chol 350 <200": v("350", "<200"), "HDL 20 >40": v("20", ">40"), "HIV Reactive": v("Reactive", "Non-Reactive"), "Dengue Positive": v("Positive", "Negative") }; console.log(got); assert.ok(Object.values(got).every(Boolean)); });
test("B4-027 a 15-day-old written as 15d is a child", () => { console.log(m.parsePatientAgeYears("15d"), m.parsePatientAgeYears("15 d"), m.parsePatientAgeYears("45 M")); assert.equal(m.isChildPatient("15d"), true); });
