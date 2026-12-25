// Bundles the real AIClinicalNotePanel module helpers (unmodified source, exports appended in memory only).
const path = require("path"), fs = require("fs"), os = require("os");
const HMS = path.resolve(__dirname, "../../../hms");
async function loadPanel() {
  const esbuild = require(path.join(HMS, "node_modules/esbuild"));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "f1-")), "panel.cjs");
  await esbuild.build({
    stdin: { contents: `export * from "./src/components/AIClinicalNoteModal/AIClinicalNotePanel.jsx"; export * from "./src/helpers/masterMedicineResolve.js"; export * from "./src/helpers/ipdClinicalNoteApply.js"; export { default as _d } from "./src/components/AIClinicalNoteModal/AIClinicalNotePanel.jsx";`, resolveDir: HMS, loader: "js" },
    bundle: true, platform: "node", format: "cjs", outfile: out, logLevel: "silent", jsx: "automatic",
    define: { "import.meta.env": "{}" },
    loader: { ".js": "jsx", ".svg": "dataurl", ".png": "dataurl", ".jpg": "dataurl", ".jpeg": "dataurl", ".css": "empty", ".webp": "dataurl", ".mp3": "dataurl" },
    plugins: [{ name: "x", setup(b) { b.onLoad({ filter: /AIClinicalNotePanel\.jsx$/ }, (a) => ({ loader: "jsx", contents: fs.readFileSync(a.path, "utf8") + "\nexport { normalizeReviewMedicine, medicineHasAllergyConflict, parseAllergyList, buildPracticeMedicineInput, saveScopesFromChartDiff, normalizeReviewVitals };" })); } }],
  });
  const store = new Map(); const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.localStorage ??= ls; globalThis.sessionStorage ??= ls;
  globalThis.window ??= { location: { hostname: "localhost", href: "http://localhost/", origin: "http://localhost" }, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage: ls, sessionStorage: ls };
  globalThis.document ??= { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), addEventListener() {}, querySelector: () => null, head: { appendChild() {}, insertBefore() {} }, documentElement: { style: {} }, body: { style: {} } };
  return require(out);
}
module.exports = { loadPanel };
