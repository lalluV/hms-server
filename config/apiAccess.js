/**
 * Which staff roles may call which API. SuperAdmin and Admin may do everything;
 * a route with no rule is open to any signed-in staff member.
 *
 * Rules are [methods, path, roles] and the first match wins.
 */
const { normalizeRole } = require("./rolePermissions");

const CLINICAL = ["Doctor", "MO", "Nurse"];
const PRESCRIBERS = ["Doctor", "MO"];
const DESK = ["Receptionist", "PRO"];
const LAB = ["LabTechnician", "RadiologyTechnician", "Phlebotomist"];
/** Everyone who works with patients; not HR or IT. */
const PATIENT_STAFF = [...CLINICAL, ...DESK, ...LAB, "Pharmacist", "Accountant"];

const WRITE = /^(POST|PUT|PATCH|DELETE)$/;
const ANY = /./;

const RULES = [
  // Owner-level finance.
  [/^GET$/, /^\/api\/dashboard\//, ["Accountant"]],
  [WRITE, /^\/api\/dashboard\//, []],
  // The pharmacist counts the stock; only owners and accounts may remove a count.
  [/^DELETE$/, /^\/api\/adjustments(\/|$)/, ["Accountant"]],
  [ANY, /^\/api\/adjustments(\/|$)/, ["Accountant", "Pharmacist"]],
  [/^GET$/, /^\/api\/pharmacy-receipts\/reports\//, ["Pharmacist", "Accountant"]],
  [/^GET$/, /^\/api\/diagnostics-receipts\/reports\//, [...LAB, "Accountant"]],
  [ANY, /^\/api\/(expenses|accounts)(\/|$)/, ["Accountant"]],
  [ANY, /^\/api\/commissions(\/|$)/, ["Accountant"]],

  // Bills are never deleted by the people who raise them.
  [/^DELETE$/, /^\/api\/(diagnostics-receipts|pharmacy-receipts|advance-receipts|indent-store)(\/|$)/, []],
  [/^DELETE$/, /^\/api\/(actions|consultations|diagnostics-users)(\/|$)/, []],
  [/^POST$/, /^\/api\/(actions|consultations)\/[^/]+\/(cancel|payments)$/, ["Accountant", "Receptionist"]],
  [WRITE, /^\/api\/advance-receipts(\/|$)/, ["Accountant", ...DESK]],
  [WRITE, /^\/api\/pharmacy-receipts(\/|$)/, ["Pharmacist", "Accountant", ...DESK]],
  [/^POST$/, /^\/api\/diagnostics-receipts\/[^/]+\/(sample|sample\/reject|critical-informed)$/, [...LAB, ...CLINICAL]],
  [WRITE, /^\/api\/diagnostics-receipts(\/|$)/, [...LAB, ...DESK, "Accountant", "Doctor", "MO", "Pharmacist"]],

  // Price lists and catalogues.
  [WRITE, /^\/api\/nurse-desc(\/|$)/, []],
  [WRITE, /^\/api\/vendors(\/|$)/, ["Pharmacist", "Accountant", ...LAB]],
  [WRITE, /^\/api\/(stamps|(upload\/)?stamp)(\/|$)/, ["IT Support"]],
  [WRITE, /^\/api\/clinical-order-packages(\/|$)/, CLINICAL],
  [WRITE, /^\/api\/master-medicines(\/|$)/, ["Pharmacist"]],
  [WRITE, /^\/api\/(master-lab-items|master-diagnostics|master-parameters)(\/|$)/, LAB],
  [WRITE, /^\/api\/(diagnostics|parameters|lab-inventory)(\/|$)/, LAB],
  [WRITE, /^\/api\/pharmacy(\/|$)/, ["Pharmacist"]],
  [WRITE, /^\/api\/(wards|departments|holidays|shifts)(\/|$)/, ["HR Manager"]],
  [/^GET$/, /^\/api\/insurance-cases\/report$/, ["Accountant"]],
  [WRITE, /^\/api\/insurance-cases\//, ["Accountant", ...DESK]],
  [WRITE, /^\/api\/insurance-(companies|tariffs|exclusions|settings)(\/|$)/, ["Accountant"]],

  // Admitting, moving and discharging inpatients.
  [WRITE, /^\/api\/ip-admissions\/[^/]+\/(transfer-bed|discharge)$/, [...CLINICAL, ...DESK, "Accountant"]],
  [/^POST$/, /^\/api\/ip-admissions\/?$/, [...CLINICAL, ...DESK]],

  // Patient records, bills and results. HR and IT have no access to these.
  [/^DELETE$/, /^\/api\/prescriptions\//, ["Doctor"]],
  [/^DELETE$/, /^\/api\/(consents|consent-templates|certificates)(\/|$)/, ["Doctor"]],
  // Uploads answer at /api/upload/… and, for older apps, straight under /api.
  [/^POST$/, /^\/api\/(upload\/)?delete-file$/, ["Doctor"]],
  [/^POST$/, /^\/api\/(upload\/)?(upload-report|report|outside-report|scan-lab-report|extract-[a-z-]+|upload-single|upload-consent)$/, PATIENT_STAFF],
  [WRITE, /^\/api\/consent-templates(\/|$)/, [...CLINICAL, ...DESK]],
  [ANY, /^\/api\/(opd-ai|ipd-ai|era-ai|discharge-ai|discharge-summary|gemini-live|doctor-memory)(\/|$)/, CLINICAL],
  [WRITE, /^\/api\/discharge-draft(\/|$)/, CLINICAL],
  // Who may sign which paper is decided in routes/approvals.js.
  [ANY, /^\/api\/approvals(\/|$)/, [...CLINICAL, ...LAB]],
  [ANY, /^\/api\/(patients|prescriptions|ip-admissions|consultations|appointments|consents|certificates|insurance-cases|actions|advance-receipts|pharmacy-receipts|diagnostics-receipts|diagnostics-users|discharge-draft|indent-store)(\/|$)/, PATIENT_STAFF],
];

function isAllowed(role, method, path) {
  const type = normalizeRole(role);
  if (type === "SuperAdmin" || type === "Admin") return true;
  const rule = RULES.find(([m, p]) => m.test(method) && p.test(path));
  return !rule || rule[2].includes(type);
}

module.exports = { isAllowed, CLINICAL, PRESCRIBERS };
