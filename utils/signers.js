/** Who is signed in, and which doctor may sign what. Always from the staff record, never from the screen. */
const mongoose = require("mongoose");
const { normalizeRole } = require("../config/rolePermissions");

const FIELDS = "id userId name type position qualification licenseNumber signatureUrl phone active";
/** Duty doctors prepare papers; the responsible doctor signs them. */
const DUTY = /dmo|duty|resident|junior|officer/i;

const bare = (name) => String(name || "").replace(/^((dr\.?|doctor)\s+)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
const isId = (value) => mongoose.Types.ObjectId.isValid(String(value || "")) && String(value).length === 24;

const personOf = (staff) => ({
  staffId: String(staff._id), id: staff.id || "", userId: staff.userId || "", name: staff.name || "",
  type: normalizeRole(staff.type), position: staff.position || "",
});

async function signedIn(req) {
  const staff = isId(req.user?.id) ? await req.tenantDb.model("Staff").findById(req.user.id).select(FIELDS).lean() : null;
  if (staff) return { ...personOf(staff), staff };
  return { staffId: String(req.user?.id || ""), id: "", userId: "", name: req.user?.name || "", type: normalizeRole(req.user?.type), position: "" };
}

/** What a paper keeps about the person who signed it. */
const mark = (person, at = new Date().toISOString()) => ({ staffId: person.staffId, id: person.id, name: person.name, type: person.type, at });

const samePerson = (person, ref) => Boolean(ref) && (ref.staffId ? ref.staffId === person.staffId : Boolean(ref.id) && ref.id === person.id);

/** Is this the patient's own consultant? Older stays only have the name. */
const isConsultantOf = (person, stay) =>
  person.type === "Doctor" &&
  (stay?.doctorId
    ? [person.staffId, person.id, person.userId].filter(Boolean).includes(String(stay.doctorId))
    : Boolean(bare(stay?.consultantDoctor)) && bare(stay.consultantDoctor) === bare(person.name));

/** An active doctor of this hospital, by either of the two ids or by a name only one doctor has. */
async function findDoctor(db, hospitalId, { id, name } = {}) {
  const Staff = db.model("Staff");
  const base = { hospitalId, type: "Doctor", active: { $ne: false } };
  if (id) {
    const or = [{ id: String(id) }, ...(isId(id) ? [{ _id: id }] : [])];
    return Staff.findOne({ ...base, $or: or }).select(FIELDS).lean();
  }
  if (!bare(name)) return null;
  const same = (await Staff.find(base).select(FIELDS).lean()).filter((s) => bare(s.name) === bare(name));
  return same.length === 1 ? same[0] : null;
}

/** The saved signature picture of a person who signed, or null. */
async function signatureOf(db, hospitalId, ref) {
  if (!isId(ref?.staffId)) return null;
  const staff = await db.model("Staff").findOne({ _id: ref.staffId, hospitalId }).select("signatureUrl").lean().catch(() => null);
  return staff?.signatureUrl || null;
}

module.exports = { DUTY, bare, findDoctor, isConsultantOf, isId, mark, personOf, samePerson, signatureOf, signedIn };
