/** Rules shared by the chart-editing AI routes: an edit changes only what it says. */

const plainName = (value) =>
  String(typeof value === "string" ? value : value?.name || value?.correctedName || "")
    .toLowerCase()
    .replace(/^(?:tab(?:let)?|cap(?:sule)?|inj(?:ection)?|syp|syrup)\.?\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

const stripStrength = (name) =>
  name.replace(/\s+\d+(?:\.\d+)?\s*(?:mg|mcg|gm|g|ml|iu|units?)?$/, "").trim();

/**
 * Index of the line an instruction means: the exact name, else the only line
 * with that name once strength is ignored (never across two strengths).
 */
function findMedicine(list, query) {
  const wanted = plainName(query);
  if (!wanted) return -1;
  const exact = list.findIndex((item) => plainName(item) === wanted);
  if (exact >= 0 || /\d/.test(wanted)) return exact;
  const near = list
    .map((item, index) => ({ name: stripStrength(plainName(item)), index }))
    .filter((row) => row.name === wanted);
  return near.length === 1 ? near[0].index : -1;
}

/** The old line with the stated changes applied. */
function editMedicine(previous, changes) {
  const next = { ...previous };
  for (const [key, value] of Object.entries(changes || {})) {
    const empty = value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);
    if (!empty) next[key] = value;
  }
  const changed = (key) => JSON.stringify(next[key]) !== JSON.stringify(previous?.[key]);
  const scheduleChanged = changed("dosages") || changed("frequency");
  // A sentence describing the old schedule must not survive a new one.
  for (const key of ["directions", "patientDirections", "instructions"]) {
    if (scheduleChanged && !changes?.[key]) delete next[key];
  }
  if ((scheduleChanged || changed("duration")) && changes?.quantity === undefined) {
    delete next.quantity;
  }
  return next;
}

/** Reply text for a removal that matched nothing. */
const missingMessage = (names) =>
  `No match on this chart for ${names.join(", ")}, so nothing was removed for it.`;

module.exports = { findMedicine, editMedicine, missingMessage, plainName };
