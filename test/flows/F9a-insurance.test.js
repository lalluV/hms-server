// Pure-function checks of the real insurance calculation; no database or server needed.
const test = require("node:test"); const assert = require("node:assert/strict"); require("./guard"); const fs = require("fs"), path = require("path");
const file = path.join(__dirname, "../../utils/insuranceCalculation.js"); const { calculateInsuranceCoverage: calc, calculateBillBreakdown } = require(file); const src = fs.readFileSync(file, "utf8");
const key = "Pharmacy";
const prefix = [...src.matchAll(/(\w+)(?:CoveragePercentage|Percentage)/g)].map((x) => x[1]); const T = (x) => ({ companyId: "C1", coveragePercentage: 80, ...Object.fromEntries([...new Set(prefix)].flatMap((p) => [[p + "CoveragePercentage", 80], [p + "Percentage", 80]])), coPayPercentage: 0, ...x });
const run = (tariffs, exclusions = [], patient = {}) => calc({ insurance_providerId: "C1", policy_number: "P", ...patient }, tariffs, exclusions, { [key]: 1000 }, { settings: {} });
const old = T({ validityFrom: "2024-01-01", validityTo: "2025-01-01" }), cur = T({ validityFrom: "2026-01-01", validityTo: "2030-01-01" });
test("control: a valid tariff gives cover", () => { const r = run([cur]); assert.ok(r.insuranceCoverage > 0, JSON.stringify(r).slice(0, 400)); });
test("F9a-023 a renewed tariff is used when the expired one is also on file", () => { const r = run([old, cur]); assert.ok(r.insuranceCoverage > 0, "cover " + r.insuranceCoverage + "; " + r.warnings.join()); });
test("F9a-024 an exclusion for one condition does not remove cover for another", () => { const r = run([cur], [{ companyId: "C1", status: "active", excludedService: key, excludedCondition: "Cosmetic surgery" }], { provisionalDiagnosis: "Dengue" }); assert.ok(r.insuranceCoverage > 0, "cover " + r.insuranceCoverage); });
