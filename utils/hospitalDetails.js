/** The hospital's own details, shown on every bill and report. */
const { tidyPhone } = require("./patientDetails");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const tidyText = (value) => String(value ?? "").trim().replace(/\s+/g, " ");
const isWebLink = (value) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** One or more numbers: mobiles and landlines, "040-2345678, 98765 43210". */
function phonesOf(value) {
  const parts = tidyText(value).split(/[,/;]/).map((p) => p.trim()).filter(Boolean);
  const good = parts.length <= 4 && parts.every((p) => {
    const digits = p.replace(/\D/g, "");
    return /^\+?[\d\s()-]+$/.test(p) && digits.length >= 6 && digits.length <= 15;
  });
  // Only +91 is dropped: a first 0 may belong to a landline.
  return good ? parts.map((p) => (/^\+?91[\s-]*[6-9]/.test(p) && tidyPhone(p).length === 10 ? tidyPhone(p) : p)).join(", ") : "";
}

const upper = (pattern, message) => (v) => {
  const value = v.replace(/\s/g, "").toUpperCase();
  return pattern.test(value) ? { value } : { error: message };
};
const gstin = upper(GSTIN, "A GSTIN has 15 letters and numbers, like 36ABCDE1234F1Z5");

const ROOT = {
  name: 120, address: 300, city: 80, state: 80, zipCode: 12, phone: 100, email: 120, website: 200, logoUrl: 1000,
};
const SETTINGS = {
  gstNumber: 20, pharmacyGstNumber: 20, panNumber: 20, drugLicenseNumber: 100, labLicenseNumber: 100, receiptFooterNote: 500,
  currency: 10, timezone: 60, dateFormat: 20,
};
const RULES = {
  zipCode: (v) => (/^[1-9]\d{5}$/.test(v.replace(/\s/g, "")) ? { value: v.replace(/\s/g, "") } : { error: "A PIN code has 6 digits" }),
  phone: (v) => (phonesOf(v) ? { value: phonesOf(v) } : { error: "Enter a valid phone number" }),
  email: (v) => (EMAIL.test(v) ? { value: v } : { error: "Enter a valid email address" }),
  website: (v) => {
    const link = /^[a-z][a-z\d+.-]*:/i.test(v) ? v : `https://${v}`;
    return isWebLink(link) && /\.[a-z]{2,}/i.test(link) ? { value: link } : { error: "Enter a valid website, like www.hospital.com" };
  },
  logoUrl: (v) => (isWebLink(v) ? { value: v } : { error: "Upload the logo again" }),
  gstNumber: gstin,
  pharmacyGstNumber: gstin,
  panNumber: upper(PAN, "A PAN has 10 letters and numbers, like ABCDE1234F"),
};

function check(source, limits, current, errors) {
  const out = {};
  for (const [key, max] of Object.entries(limits)) {
    const given = source?.[key];
    if (given === undefined) continue;
    if (given !== null && !["string", "number"].includes(typeof given)) {
      errors[key] = "This is not valid";
      continue;
    }
    const value = key === "receiptFooterNote" ? String(given ?? "").trim() : tidyText(given);
    // An old detail that is not being changed never blocks saving the rest.
    if (value === tidyText(current?.[key])) continue;
    if (value.length > max) errors[key] = "This is too long";
    else if (!value || !RULES[key]) out[key] = value;
    else {
      const result = RULES[key](value);
      if (result.error) errors[key] = result.error;
      else out[key] = result.value;
    }
  }
  return out;
}

/** What to save, and a reason for each field that is wrong. */
function checkHospitalDetails(body, hospital) {
  const errors = {};
  const root = check(body, ROOT, hospital, errors);
  if (root.name === "") errors.name = "Enter the hospital name";
  const settings = check(body?.settings, SETTINGS, hospital.settings, errors);
  const mode = body?.productMode;
  if (mode !== undefined) {
    if (["full", "clinical"].includes(String(mode).toLowerCase())) root.productMode = String(mode).toLowerCase();
    else errors.productMode = "Choose billing on or off";
  }
  const { billPrintSettings, reportApprovers } = body?.settings || {};
  for (const key of ["labApproval", "radiologyApproval", "cardiologyApproval"]) {
    const value = body?.settings?.[key];
    if (value === undefined) continue;
    if (typeof value === "boolean") settings[key] = value;
    else errors[key] = "Choose yes or no";
  }
  if (reportApprovers !== undefined) {
    const sent = reportApprovers && typeof reportApprovers === "object" && !Array.isArray(reportApprovers) ? reportApprovers : null;
    const ids = ["lab", "radiology", "cardiology"].map((key) => [key, String(sent?.[key] || "")]);
    if (sent && ids.every(([, id]) => !id || /^[a-f0-9]{24}$/i.test(id))) settings.reportApprovers = Object.fromEntries(ids);
    else errors.reportApprovers = "Choose a doctor from the list";
  }
  if (billPrintSettings !== undefined) {
    if (billPrintSettings && typeof billPrintSettings === "object" && !Array.isArray(billPrintSettings)) settings.billPrintSettings = billPrintSettings;
    else errors.billPrintSettings = "The print settings are not valid";
  }
  return { root, settings, errors, message: [...new Set(Object.values(errors))].join(". ") };
}

const PROFILE_FIELDS = "name code address city state zipCode phone email website logoUrl settings productMode";
const OWNER_SETTINGS = ["dailyDigest", "proCommission", "referralShares"];

/** What the app gets. Owners' numbers and referral shares are only for admins. */
function hospitalProfile(hospital, { isAdmin }) {
  const doc = hospital.toObject ? hospital.toObject() : hospital;
  const out = { _id: doc._id };
  for (const key of PROFILE_FIELDS.split(" ")) if (doc[key] !== undefined) out[key] = doc[key];
  if (!isAdmin && out.settings) {
    out.settings = Object.fromEntries(Object.entries(out.settings).filter(([key]) => !OWNER_SETTINGS.includes(key)));
  }
  return out;
}

/** The address a patient of this branch should see. The main branch uses the hospital's own. */
async function hospitalForBranch(hospital, db, branchId) {
  if (!hospital || !branchId) return hospital;
  const { getHospitalBranches } = require("./branchScope");
  const branches = await getHospitalBranches(db, hospital._id).catch(() => []);
  const branch = branches.find((b) => String(b._id) === String(branchId) && !b.isDefault);
  if (!branch) return hospital;
  const doc = hospital.toObject ? hospital.toObject() : hospital;
  return {
    ...doc,
    ...(branch.address ? { address: branch.address, city: "", state: "", zipCode: "" } : {}),
    ...(branch.phone ? { phone: branch.phone } : {}),
  };
}

/** The hospital stamp for a paper of this branch: its own, else the one for every branch. */
async function hospitalStampFor(db, hospitalId, branchId) {
  const { getHospitalBranches } = require("./branchScope");
  const [stamps, branches] = await Promise.all([
    db.model("Stamp").find({ hospitalId, category: "hospital", isActive: true }).sort({ createdAt: -1 }).lean(),
    getHospitalBranches(db, hospitalId),
  ]).catch(() => [[], []]);
  // A record from before branches belongs to Main.
  const branch = String(branchId || branches.find((b) => b.isDefault)?._id || "");
  const stamp = stamps.find((s) => s.forBranch && String(s.forBranch) === branch) || stamps.find((s) => !s.forBranch);
  return stamp ? { imageUrl: stamp.imageUrl, name: stamp.name } : null;
}

/** The branch where the patient of this summary stayed. */
async function stayBranch(db, summary) {
  if (!summary?.admissionId) return null;
  const stay = await db.model("IPAdmission").findOne({ _id: summary.admissionId, hospitalId: summary.hospitalId }).select("branchId").lean().catch(() => null);
  return stay?.branchId || null;
}

module.exports = { checkHospitalDetails, hospitalForBranch, hospitalProfile, hospitalStampFor, isWebLink, stayBranch, phonesOf, PROFILE_FIELDS };
