const { ALL_STAFF_ROLES, normalizeRole } = require("../config/rolePermissions");
const { tidyPhone, isPhone } = require("./patientDetails");
const { isDay, localYmd } = require("./localDate");
const { escapeRegex } = require("./text");

const MIN_PASSWORD_LENGTH = 8;
const MAX_CHARGE = 100000;
const GENDERS = { male: "Male", female: "Female", other: "Other" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._@-]{2,49}$/;

/** These are written by the server, never taken from a screen. */
const SERVER_ONLY = [
  "_id", "__v", "id", "hospitalId", "password", "loginPassword", "passwordChangedAt", "passwordKeepIat",
  "modifiedBy", "createdAt", "createdAtOriginal", "updatedAt",
];
const LONG_TEXT = { location: 300, imgUrl: 1000, signatureUrl: 1000 };

const tidyText = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

const charge = (label) => (v) => {
  const amount = Number(tidyText(v));
  return Number.isFinite(amount) && amount >= 0 && amount <= MAX_CHARGE
    ? { value: String(amount) }
    : { error: `Enter the ${label} as an amount from 0 to ${MAX_CHARGE.toLocaleString("en-IN")}` };
};
const date = (label, { notFuture = false } = {}) => (v) => {
  const day = tidyText(v).slice(0, 10);
  if (!isDay(day)) return { error: `Enter a valid ${label}` };
  return notFuture && day > localYmd() ? { error: `The ${label} cannot be in the future` } : { value: day };
};

const RULES = {
  name: (v) => {
    const name = tidyText(v);
    return name.length > 120 ? { error: "The name is too long" } : { value: name };
  },
  type: (v) => {
    const role = normalizeRole(v);
    return ALL_STAFF_ROLES.includes(role) ? { value: role } : { error: "Choose a role from the list" };
  },
  userId: (v) => (LOGIN.test(tidyText(v))
    ? { value: tidyText(v) }
    : { error: "The login ID needs 3 to 50 letters or numbers, without spaces" }),
  phone: (v) => {
    const value = tidyPhone(v);
    return isPhone(value) ? { value } : { error: "Enter a valid 10-digit mobile number" };
  },
  email: (v) => (EMAIL.test(tidyText(v)) ? { value: tidyText(v) } : { error: "Enter a valid email address" }),
  gender: (v) => {
    const value = GENDERS[tidyText(v).toLowerCase()];
    return value ? { value } : { error: "Select Male, Female or Other" };
  },
  dateOfBirth: date("date of birth", { notFuture: true }),
  joinDate: date("joining date"),
  opCharges: charge("OP fee"),
  ipCharges: charge("IP visit fee"),
};
const REQUIRED = { name: "Enter the name", type: "Choose a role", userId: "Enter a login ID" };

const passwordMistake = (password) => {
  if (typeof password !== "string" || !password) return "Enter a password";
  if (password.length < MIN_PASSWORD_LENGTH) return `The password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  return password.length > 128 ? "The password is too long" : "";
};

/**
 * Checks and tidies a staff member's details. With `current`, only what is being
 * changed is checked, so an old record with odd details can still be corrected.
 */
function checkStaffDetails(source, current = null) {
  const person = {};
  const errors = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (SERVER_ONLY.includes(key) || value === undefined) continue;
    if (typeof value !== "string" && typeof value !== "number") {
      if (["active", "branchIds"].includes(key)) person[key] = value;
      else if (value === null) person[key] = "";
      continue;
    }
    person[key] = value;
  }
  if (person.active !== undefined && typeof person.active !== "boolean") person.active = String(person.active) !== "false";

  for (const [key, message] of Object.entries(REQUIRED)) {
    if (current && person[key] === undefined) continue;
    // An old record made without a login can be saved without one.
    if (current && key === "userId" && !current.userId && !tidyText(person.userId)) {
      delete person.userId;
      continue;
    }
    if (!tidyText(person[key])) errors[key] = message;
  }
  for (const key of Object.keys(person)) {
    if (errors[key] || typeof person[key] === "boolean" || key === "branchIds") continue;
    if (current && String(person[key]) === String(current[key] ?? "")) continue;
    const text = tidyText(person[key]);
    if (!text) {
      person[key] = "";
    } else if (RULES[key]) {
      const { value, error } = RULES[key](text);
      if (error) errors[key] = error;
      else person[key] = value;
    } else if (text.length > (LONG_TEXT[key] || 150)) {
      errors[key] = "That is too long";
    } else {
      person[key] = text;
    }
  }
  return { person, errors, message: Object.values(errors).join(". ") };
}

/** Finds an account by login ID. "Ravi" and "ravi" are the same person. */
async function findByLogin(Staff, scope, userId) {
  const login = tidyText(userId);
  if (!login) return null;
  const same = await Staff.find({ ...scope, userId: { $regex: `^\\s*${escapeRegex(login)}\\s*$`, $options: "i" } })
    .select("+password").limit(10);
  return same.find((s) => s.userId === login) || (same.length === 1 ? same[0] : null);
}

async function isLoginTaken(Staff, hospitalId, userId, exceptId = null) {
  const login = escapeRegex(tidyText(userId));
  return Boolean(await Staff.exists({
    hospitalId,
    userId: { $regex: `^\\s*${login}\\s*$`, $options: "i" },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }));
}

/** The next free employee number: EMP0001, EMP0002… */
async function nextEmployeeId(Staff, hospitalId) {
  const rows = await Staff.find({ hospitalId, id: /^EMP\d{4,5}$/ }).select("id").lean();
  const last = rows.reduce((max, row) => Math.max(max, Number(row.id.slice(3))), 0);
  return `EMP${String(last + 1).padStart(4, "0")}`;
}

module.exports = {
  MIN_PASSWORD_LENGTH, checkStaffDetails, findByLogin, isLoginTaken, nextEmployeeId, passwordMistake, tidyText,
};
