/**
 * Who filled, signed and changed an ERA form.
 *
 * Saving signs: the medical officer (or any other doctor) as `officer`, the
 * patient's own consultant as `consultant`. Anyone else is only `enteredBy`.
 * A change removes the signature of whoever has not seen it.
 */
const { isConsultantOf, mark } = require("./signers");

const CONTENT = [
  "ernote", "consciousness", "gcs", "pupils", "height", "weight", "personalHistory", "casualtyTreatment",
  "casualtyInvestigations", "eraVitalEntry", "counselling", "dischargeOrders", "dischargeTo", "patient_status", "mlcNo",
];
const WRITTEN = ["ernote", "consciousness", "gcs", "pupils", "casualtyTreatment", "casualtyInvestigations", "eraVitalEntry"];

/** The same content written in another way (empty text, new row ids) is not a change. */
function plain(value) {
  if (value === null || value === undefined || value === false || value === "") return undefined;
  if (Array.isArray(value)) {
    const rows = value.map(plain).filter((row) => row !== undefined);
    return rows.length ? rows : undefined;
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if (typeof value.toHexString === "function") return value.toHexString();
    const keys = Object.keys(value).filter((k) => k !== "_id").sort();
    const pairs = keys.map((k) => [k, plain(value[k])]).filter(([, v]) => v !== undefined);
    return pairs.length ? pairs : undefined;
  }
  return String(value).trim() || undefined;
}
const eraContent = (stay) => JSON.stringify(CONTENT.map((key) => plain(stay?.[key]) ?? null));
const isWritten = (stay) => WRITTEN.some((key) => plain(stay?.[key]) !== undefined);

/** A refusal needs one signature; an admission also waits for the consultant. */
function isWaiting(sign, stay) {
  if (!sign || sign.consultant) return false;
  return !(stay?.patient_status === "Refused Admission" && sign.officer);
}

/** The signatures after this save. `stay`: the form as it is now. */
function signOnSave({ sign, stay, person, changed, newConsultant = false }) {
  if (!person?.name || (!sign && !isWritten(stay))) return sign || null;
  const me = mark(person);
  const first = !sign;
  const next = { ...(sign || {}) };
  if (newConsultant) next.consultant = null;
  const slot = isConsultantOf(person, stay) ? "consultant" : ["Doctor", "MO"].includes(person.type) ? "officer" : "";
  if (first) {
    next[slot || "enteredBy"] = me;
  } else if (changed) {
    next.updatedBy = me;
    if (slot !== "consultant") next.consultant = null;
    if (!slot) next.officer = null;
    if (slot) next[slot] = me;
  } else if (slot && !next[slot]) {
    next[slot] = me;
  }
  if (first || changed) next.changedAt = me.at;
  return next;
}

/** Puts the signatures on a stay (a document or a plain object about to be created). */
function applyEraSign(stay, options) {
  const sign = signOnSave({ sign: stay.eraSign, stay, ...options });
  if (!sign) return stay;
  stay.eraSign = sign;
  stay.eraWaiting = isWaiting(sign, stay) || undefined;
  stay.markModified?.("eraSign");
  return stay;
}

module.exports = { CONTENT, applyEraSign, eraContent, isWaiting, signOnSave };
