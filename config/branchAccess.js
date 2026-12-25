/**
 * What is not tied to one branch.
 *
 * Every record belongs to the branch it was made in and is only seen there
 * (utils/branchScope.js). The two lists below are the only exceptions.
 */

const ID = "[^/]+";

/**
 * The patient's file. Any branch may read it, so a doctor sees old visits,
 * stays, reports and allergies. Other branches' bill amounts are taken out.
 */
const PATIENT_FILE = [
  new RegExp(`^/api/prescriptions/(patient/${ID}|(?!queue|patient|public)${ID})/?$`),
  new RegExp(`^/api/ip-admissions/(?!active|patient|ward-patient-counts)${ID}/?$`),
  new RegExp(`^/api/diagnostics-receipts/(?!reports|patient|type|status|account|public)${ID}/?$`),
  /^\/api\/(discharge-draft|discharge-summary|consents|certificates)(\/|$)/,
];
/** Lists that show every branch only when the patient file asks (?history=1). Billing screens never do. */
const HISTORY_LISTS = new RegExp(`^/api/(ip-admissions/patient/${ID}|diagnostics-receipts)/?$`);
/** Reads the history through a body, and writes no hospital record. */
const HISTORY_READERS = /^\/api\/(opd-ai|ipd-ai|era-ai|discharge-ai|doctor-memory|gemini-live)(\/|$)/;

function readsPatientFile(req) {
  const path = `${req.baseUrl}${req.path}`;
  if (HISTORY_READERS.test(path)) return true;
  if (req.method !== "GET") return false;
  if (PATIENT_FILE.some((rule) => rule.test(path))) return true;
  const onePatient = Boolean(req.query?.patientId) || path.includes("/patient/");
  return onePatient && req.query?.history === "1" && HISTORY_LISTS.test(path);
}

/** Changes that need no branch: people, set-up and lists the whole hospital shares. */
const HOSPITAL_WIDE = [
  /^\/api\/(staff|leaves|holidays|shifts|departments|vendors|branches|stamps|activity-logs|hospitals|auth|upload)(\/|$)/,
  /^\/api\/insurance-(companies|tariffs|exclusions|settings)(\/|$)/,
  /^\/api\/(consent-templates|clinical-order-packages|parameters|diagnostics-users)(\/|$)/,
  /^\/api\/(commissions\/(settings|pro-rules)|dashboard)(\/|$)/,
  // Reads a paper invoice or answers a question; saving comes later.
  /^\/api\/pharmacy\/(process-invoice|ai-invoice-scan)\/?$/,
  /^\/api\/docmynd-agent(\/|$)/,
  // A doctor signs papers of any branch; each paper keeps its own branch.
  /^\/api\/approvals(\/|$)/,
  HISTORY_READERS,
];

function needsBranch(req) {
  if (/^(GET|HEAD|OPTIONS)$/.test(req.method)) return false;
  return !HOSPITAL_WIDE.some((rule) => rule.test(`${req.baseUrl}${req.path}`));
}

/** Only owners may look at all branches together. */
const SEES_ALL_BRANCHES = ["SuperAdmin", "Admin"];

module.exports = { SEES_ALL_BRANCHES, needsBranch, readsPatientFile };
