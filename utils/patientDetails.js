const { escapeRegex } = require("./text");
const { normalizeName, pickPerson } = require("./patientFields");

const REQUIRED = {
  name: "Enter the patient's name",
  gender: "Select the gender",
  age: "Enter the age",
  phone: "Enter the mobile number",
};
const GENDERS = { male: "Male", m: "Male", female: "Female", f: "Female", other: "Other", o: "Other" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** These are written by the server, never taken from a screen. */
const SERVER_ONLY = ["registered_by", "registration_date", "publicRegistrationKey", "modifiedBy"];

const tidyText = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

/** An Indian number without +91 or a leading 0; a foreign one keeps its +code. */
function tidyPhone(value) {
  const text = String(value ?? "").trim();
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+") && !digits.startsWith("91")) return `+${digits}`;
  const local = digits.replace(/^0+/, "");
  return local.length === 12 && local.startsWith("91") ? local.slice(2) : local;
}
const isPhone = (value) => /^[1-9]\d{9}$/.test(value) || /^\+[1-9]\d{7,14}$/.test(value);

const RULES = {
  name: (v) => {
    const name = tidyText(v);
    return name.length > 120 ? { error: "The name is too long" } : { value: name };
  },
  gender: (v) => {
    const value = GENDERS[tidyText(v).toLowerCase()];
    return value ? { value } : { error: "Select Male, Female or Other" };
  },
  age: (v) => {
    const text = tidyText(v);
    return /^\d{1,3}(\.\d+)?$/.test(text) && Number(text) <= 120
      ? { value: String(Number(text)) }
      : { error: "Enter an age between 0 and 120" };
  },
  phone: (v) => {
    const value = tidyPhone(v);
    return isPhone(value) ? { value } : { error: "Enter a valid 10-digit mobile number" };
  },
  emergency_phone: (v) => {
    const value = tidyPhone(v);
    return isPhone(value) ? { value } : { error: "Enter a valid 10-digit emergency number" };
  },
  email: (v) => (EMAIL.test(tidyText(v)) ? { value: tidyText(v) } : { error: "Enter a valid email address" }),
  emergency_email: (v) =>
    EMAIL.test(tidyText(v)) ? { value: tidyText(v) } : { error: "Enter a valid emergency email address" },
};

/**
 * Checks and tidies patient details. With `current`, only what is being changed
 * is checked, so an old record with odd details can still be corrected in parts.
 */
function checkPatientDetails(source, current = null) {
  const person = pickPerson(source || {});
  for (const key of SERVER_ONLY) delete person[key];
  const errors = {};

  for (const [key, message] of Object.entries(REQUIRED)) {
    if (current && person[key] === undefined) continue;
    if (!tidyText(person[key])) errors[key] = message;
  }
  for (const [key, rule] of Object.entries(RULES)) {
    if (errors[key] || person[key] === undefined) continue;
    if (!tidyText(person[key])) {
      person[key] = "";
      continue;
    }
    if (current && String(person[key]) === String(current[key] ?? "")) continue;
    const { value, error } = rule(person[key]);
    if (error) errors[key] = error;
    else person[key] = value;
  }
  const message = Object.values(errors).join(". ");
  return { person, errors, message };
}

/** The ways one number may have been typed in older records. */
function phoneVariants(value) {
  const phone = tidyPhone(value);
  if (!phone) return [];
  if (phone.startsWith("+")) return [phone, phone.slice(1)];
  return [phone, `+91${phone}`, `91${phone}`, `0${phone}`, `+91 ${phone}`];
}

/** Patients already registered with this name and mobile number. */
async function findSamePatient(Patient, hospitalId, person) {
  const rows = await Patient.find({ hospitalId, phone: { $in: phoneVariants(person.phone) } })
    .select("UMRNo name age gender phone registration_date")
    .limit(50)
    .lean();
  return rows.filter((row) => normalizeName(row.name) === normalizeName(person.name));
}

/** Matches a UMR, a mobile number however it is typed, or the words of a name in any order. */
function patientSearchQuery(text) {
  const typed = tidyText(text).split(" ").filter(Boolean);
  // A stray bracket or dash on its own is not part of a name.
  const named = typed.filter((word) => /[\p{L}\p{N}]/u.test(word));
  const words = named.length ? named : typed;
  const like = (value) => ({ $regex: escapeRegex(value), $options: "i" });
  const or = [
    { UMRNo: like(words.join(" ")) },
    { $and: words.map((word) => ({ name: like(word) })) },
  ];
  const digits = String(text).replace(/\D/g, "");
  if (digits.length >= 2 && /^[\d\s()+-]+$/.test(text)) {
    or.push({ phone: like(digits.length > 10 ? tidyPhone(text) : digits) });
    if (digits.length === 11 && digits.startsWith("0")) or.push({ phone: like(digits) });
  }
  return { $or: or };
}

module.exports = {
  checkPatientDetails,
  findSamePatient,
  isPhone,
  patientSearchQuery,
  phoneVariants,
  tidyPhone,
};
