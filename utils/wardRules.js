/** Checks shared by every screen and app that saves a ward. */
const { escapeRegex } = require("./text");

const clean = (v) => String(v ?? "").trim();
const emptyBed = (bed) => ({ ...bed, bed: clean(bed.bed), status: "Empty", UMRNo: "", name: "", age: "", gender: "" });

/** Why these ward details cannot be saved, or null. Only fields that are sent are checked. */
function wardProblem(ward, { creating = false } = {}) {
  if ((creating || ward.wardName !== undefined) && !clean(ward.wardName)) return "Enter a ward name.";
  if (creating || ward.price !== undefined) {
    const price = ward.price === "" || ward.price === null ? NaN : Number(ward.price);
    if (!Number.isFinite(price) || price < 0) return "Enter the bed charge for a day.";
  }
  if (creating || ward.beds !== undefined) {
    if (!Array.isArray(ward.beds) || !ward.beds.length) return "Add at least one bed.";
    const names = ward.beds.map((b) => clean(b?.bed).toLowerCase());
    if (names.some((name) => !name) || new Set(names).size !== names.length) return "Every bed needs its own name.";
  }
  return null;
}

/** Another ward of this hospital (and branch) that already has the name. */
const wardNamed = (Ward, filter, name, exceptId) =>
  Ward.findOne({
    ...filter,
    wardName: { $regex: `^\\s*${escapeRegex(clean(name))}\\s*$`, $options: "i" },
    ...(exceptId ? { wardId: { $ne: exceptId } } : {}),
  }).lean();

module.exports = { clean, emptyBed, wardNamed, wardProblem };
