/**
 * Departments whose results are a written report (text / attached file)
 * rather than a parameter table. Radiology is the original; the others use
 * the same entry, print and filing flow. Keep in sync with
 * hms/src/helpers/investigationScope.js.
 */
const REPORT_DEPARTMENT_NAMES = [
  "Radiology",
  "Cardiology",
  "Neurology",
  "Pulmonology",
  "Gastroenterology",
  "ENT & Audiology",
  "Ophthalmology",
];

const REPORT_DEPT_REGEX = new RegExp(
  `^(${REPORT_DEPARTMENT_NAMES.map((n) =>
    n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  ).join("|")})$`,
  "i",
);

function isReportDeptName(value) {
  return REPORT_DEPT_REGEX.test(String(value || "").trim());
}

module.exports = { REPORT_DEPARTMENT_NAMES, REPORT_DEPT_REGEX, isReportDeptName };
