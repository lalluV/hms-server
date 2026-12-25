const test = require("node:test"), assert = require("node:assert/strict"), path = require("path"), fs = require("fs"), os = require("os");
require("./guard"); const HMS = path.resolve(__dirname, "../../../hms"); const esbuild = require(path.join(HMS, "node_modules/esbuild"));
async function load(rel, names) { // unmodified source; private helpers exported in memory only, other imports stubbed
  const file = path.join(HMS, "src", rel), out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "f5-")), "o.cjs");
  await esbuild.build({ entryPoints: [file], bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent", jsx: "automatic", plugins: [{ name: "x", setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (a.kind === "entry-point" || /labPackageResults|investigationScope|mongoDiagnosticsReceiptsService/.test(a.path) ? undefined : { path: a.path, namespace: "s" }));
    b.onLoad({ filter: /.*/, namespace: "s" }, () => ({ contents: "module.exports = new Proxy(function(){}, { get: () => () => {} })" }));
    b.onLoad({ filter: /\.jsx$/ }, (a) => ({ loader: "jsx", contents: fs.readFileSync(a.path, "utf8") + `\nexport { ${names} };` })); } }] });
  return require(out);
}
test("F5-009 an abnormal result stays flagged when printed right after entry and save", async () => {
  const { mergeTestParametersForPrint, getParameterStatus } = await load("Pages/Lab/SaleBills/LabResultPrintPreview.jsx", "mergeTestParametersForPrint, getParameterStatus");
  // param = what save stored (flag true); results map = what handleResultChange leaves (flag false, never updated by save)
  const t = { _id: "T", parameters: [{ id: "K", name: "Potassium", result: "7.1", isAbnormal: true }] };
  const [p] = mergeTestParametersForPrint(t, { T: { K: { value: "7.1", status: "pending", isAbnormal: false, remarks: "" } } });
  console.log("printed status", getParameterStatus(p)); assert.equal(getParameterStatus(p), "Abnormal");
});
// Decided by the hospital on 24 Dec 2026: saving any value finishes the test.
test("F5-001 one of three parameters filled is completed, none is pending", async () => {
  const m = await load("helpers/labPackageResults.js", "").catch(() => null) || {};
  const ps = [{ result: "9" }, { result: null }, { result: "" }];
  console.log(m.deriveResultStatusFromParams(ps)); assert.equal(m.deriveResultStatusFromParams(ps), "completed");
  assert.equal(m.deriveResultStatusFromParams([{ result: null }, { result: " " }]), "pending");
});
