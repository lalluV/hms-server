/** Plain-language before/after differences between two saved records. */

const IGNORED = new Set([
  "_id", "__v", "id", "key", "hospitalId", "branchId", "patientId", "admissionId",
  "createdAt", "updatedAt", "lastSavedAt", "modifiedBy", "modifiedTime", "lastModifiedBy",
  "savedBy", "autofillMemory", "summary", "dischargeSummary", "summaryType",
  "reportImpressions", "dischargeSummaryMeta", "dischargeSummaryStatus",
  "resultDate", "resultBy", "isAbnormal", "completedAt", "reportGeneratedAt",
  "normal_range", "critical_values", "_live", "parameterId", "reportContent",
  "counters", "seq", "publicRegistrationKey", "password", "loginPassword", "token",
  "base", "history", "whatsappSent", "whatsappSentAt", "doctorId", "origin", "action", "confidence",
]);

const LABELS = {
  UMRNo: "UMR number",
  ernote: "Presenting complaints",
  grbs: "GRBS",
  gcs: "GCS",
  spo2: "SpO2",
  spo2RoomAir: "SpO2 (room air)",
  spo2Oxygen: "SpO2 (with O2)",
  oxygenFlow: "O2 L/min",
  dischargeInstructions: "Discharge advice",
  followUpPlan: "Review / Follow-up",
  dangerSigns: "Urgent care",
  counselling: "Remarks",
  sectionOverrides: "Summary text",
  html: "Text",
  summarySections: "Summary",
  documentSections: "Heading layout",
  dischargeMedications: "Discharge medicines",
  casualtyTreatment: "Medicines given in ER",
  scannedReportUrl: "Scanned report file",
  reportUrl: "Report file",
};

const label = (key) =>
  LABELS[key] ||
  String(key)
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());

const isPlainObject = (value) =>
  value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);

const isEmpty = (value) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlainObject(value) && Object.keys(value).length === 0);

function show(value) {
  if (isEmpty(value)) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  let out;
  if (Array.isArray(value)) {
    out = value.map((v) => itemName(v) || show(v)).filter(Boolean).join(", ");
  } else if (isPlainObject(value)) {
    out = Object.entries(value)
      .filter(([k, v]) => !IGNORED.has(k) && !isEmpty(v))
      .map(([k, v]) => `${label(k)}: ${show(v)}`)
      .join("; ");
  } else {
    out = String(value);
  }
  if (/^data:/i.test(out)) return "(file)";
  out = out
    .replace(/⟦[^⟧]*⟧/g, "")
    .replace(/<br\s*\/?>|<\/(p|li|div|tr)>/gi, "\n")
    .replace(/<[a-z/][^>]*>/gi, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return out.length > 400 ? `${out.slice(0, 400)}…` : out;
}

function itemName(item) {
  if (!isPlainObject(item)) return "";
  return String(
    item.title || item.name || item.medicineName || item.testName || item.antibiotic ||
      item.description || item.itemDesc || item.time || "",
  ).trim();
}

const itemKey = (item, index) => {
  if (!isPlainObject(item)) return null;
  const id = item.id || item._id || item.code;
  return id ? `id:${id}` : itemName(item) ? `name:${itemName(item).toLowerCase()}` : `at:${index}`;
};

function walk(before, after, path, out) {
  if (isEmpty(before) && isEmpty(after)) return;
  if (Array.isArray(before) || Array.isArray(after)) {
    const left = Array.isArray(before) ? before : [];
    const right = Array.isArray(after) ? after : [];
    const objects = [...left, ...right].every(isPlainObject);
    if (!objects) {
      push(before, after, path, out);
      return;
    }
    const index = (list) => {
      const map = new Map();
      list.forEach((item, i) => {
        let key = itemKey(item, i);
        while (map.has(key)) key += "+";
        map.set(key, item);
      });
      return map;
    };
    const a = index(left);
    const b = index(right);
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(key);
      const y = b.get(key);
      const name = itemName(y || x) || "Entry";
      if (!x || !y) push(x, y, [...path, name], out);
      else walk(x, y, [...path, name], out);
    }
    return;
  }
  if (isPlainObject(before) || isPlainObject(after)) {
    const left = isPlainObject(before) ? before : {};
    const right = isPlainObject(after) ? after : {};
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!IGNORED.has(key)) walk(left[key], right[key], [...path, label(key)], out);
    }
    return;
  }
  push(before, after, path, out);
}

function push(before, after, path, out) {
  const from = show(before);
  const to = show(after);
  if (from !== to) out.push({ field: path.join(" › "), from, to });
}

/** JSON copy: ObjectIds and dates become strings, so equal values compare equal. */
const plain = (doc) => (doc ? JSON.parse(JSON.stringify(doc)) : {});

function diffRecords(before, after, { limit = 60 } = {}) {
  const left = plain(before);
  const right = plain(after);
  const order = (doc) => (doc.documentSections || []).map((s) => s.title);
  const hidden = (doc) =>
    (doc.documentSections || []).filter((s) => s.visible === false).map((s) => s.title);
  const out = [];
  const layouts = [
    ["Heading order", order(left), order(right)],
    ["Hidden headings", hidden(left), hidden(right)],
  ];
  const hadLayout = Array.isArray(left.documentSections);
  delete left.documentSections;
  delete right.documentSections;
  walk(left, right, [], out);
  if (hadLayout) {
    for (const [field, a, b] of layouts) {
      // Adding or removing a heading is already listed with its text.
      const sameSet = [...a].sort().join("|") === [...b].sort().join("|");
      if (field === "Heading order" && !sameSet) continue;
      push(a, b, [field], out);
    }
  }
  return { changes: out.slice(0, limit), moreChanges: Math.max(0, out.length - limit) };
}

const MAX_VALUE = 60;
const MAX_CHANGES = 20;
const short = (value, max = MAX_VALUE) => {
  const line = String(value || "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** The ERA form prints only its latest text, so the old words are kept here. */
const ERA_TEXT = /^(Presenting complaints|Consciousness|GCS|Pupils|Personal History|Medicines given in ER|Casualty Investigations|Mlc No)( ›|$)/;
const ERA_MAX = 400;

/** Changes whose old and new values matter for safety or money. */
const VALUE_FIELDS =
  /^(Final Diagnosis|Provisional Diagnosis|Discharge medicines|Medicine Data|Total Amount|Discount|Advance Amount|Refund Amount|Total Claim Amount|Final Bill Amount|Name|Phone|UMR number|Discharge Condition)( ›|$)/;
const RESULT_FIELD = / › (Result|Organism)$| › Sensitivity › /;

/** Groups like "Items › CBC › …" are named by their second part. */
const GROUPS = new Set(["Items", "Summary", "Summary text"]);
const sectionName = (field) => {
  const parts = field.split(" › ");
  const name = GROUPS.has(parts[0]) && parts[1] ? parts[1] : parts[0];
  return short(name);
};

/**
 * Keep a log row small: the name of each changed section, and the old and new
 * value only where it matters. A result typed for the first time is already in
 * the report, so only corrections keep their values.
 */
function compactChanges(changes = [], alreadyMore = 0) {
  const named = new Map();
  const valued = [];
  for (const change of changes) {
    const correction = RESULT_FIELD.test(change.field) && change.from;
    const era = ERA_TEXT.test(change.field);
    if (VALUE_FIELDS.test(change.field) || correction || era) {
      const max = era ? ERA_MAX : MAX_VALUE;
      valued.push({
        field: change.field
          .split(" › ")
          .filter((part) => !["Items", "Parameters"].includes(part))
          .join(" › ")
          .slice(0, 120),
        from: short(change.from, max),
        to: short(change.to, max),
      });
    } else {
      const field = sectionName(change.field);
      if (!named.has(field)) named.set(field, { field });
    }
  }
  const all = [...valued, ...named.values()];
  return {
    changes: all.slice(0, MAX_CHANGES),
    moreChanges: Math.max(0, all.length - MAX_CHANGES) + alreadyMore,
  };
}

/** Join a later autosave onto an earlier one: keep the first "from". */
function mergeChanges(earlier = [], later = []) {
  const map = new Map(earlier.map((c) => [c.field, { field: c.field, from: c.from, to: c.to }]));
  for (const change of later) {
    const prev = map.get(change.field);
    if (prev) prev.to = change.to;
    else map.set(change.field, { ...change });
  }
  // Entries without values only name a section; the others may have been undone.
  return [...map.values()].filter(
    (c) => (!c.from && !c.to) || (c.from || "") !== (c.to || ""),
  );
}

module.exports = { diffRecords, compactChanges, mergeChanges };
