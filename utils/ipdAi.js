/**
 * IPD AI Follow-up & Clinical Note Management Engine
 * Dedicated helper for Inpatient (Ward / IPD) clinical notes, ward orders,
 * medicine stops, and restarts.
 */

const NOTE_SECTION_ORDER = [
  ["complaints", "Complaints"],
  ["history", "History"],
  ["examination", "Examination"],
  ["diagnosis", "Diagnosis"],
  ["advice", "Advice"],
  ["allergies", "Allergies"],
];

const ERA_NOTE_SECTION_ORDER = [
  ["complaints", "Chief complaints"],
  ["history", "Past medical history"],
  ["examination", "Systemic examination"],
  ["diagnosis", "Provisional diagnosis"],
  ["advice", "Advice"],
  ["allergies", "Allergies"],
];

const NOTE_SECTION_ALIASES = {
  complaints: "complaints",
  complaint: "complaints",
  chiefcomplaints: "complaints",
  history: "history",
  pasthistory: "history",
  pastmedicalhistory: "history",
  medicalhistory: "history",
  examination: "examination",
  physicalexamination: "examination",
  systemicexamination: "examination",
  diagnosis: "diagnosis",
  provisionaldiagnosis: "diagnosis",
  finaldiagnosis: "diagnosis",
  advice: "advice",
  doctorsadvice: "advice",
  plan: "advice",
  treatmentplan: "advice",
  assessment: "advice",
  assessmentandplan: "advice",
  allergies: "allergies",
  allergy: "allergies",
  chiefcomplaintshistoryofpresentillness: "complaints",
};

const NOTE_LABEL_TO_KEY = {
  ...Object.fromEntries(
    NOTE_SECTION_ORDER.map(([key, label]) => [label.toLowerCase(), key]),
  ),
  advice: "advice",
  "doctor's advice": "advice",
  "doctors advice": "advice",
  ...Object.fromEntries(
    ERA_NOTE_SECTION_ORDER.map(([key, label]) => [label.toLowerCase(), key]),
  ),
};

function parseComposedNoteSections(noteText) {
  const text = String(noteText || "").trim();
  if (!text) return {};
  const sections = {};
  let currentKey = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = String(rawLine || "").trim();
    if (!line) continue;
    const headerMatch = line.match(/^([A-Za-z][A-Za-z'& ]*):\s*(.*)$/);
    if (headerMatch) {
      const label = headerMatch[1].trim().toLowerCase();
      const key =
        NOTE_LABEL_TO_KEY[label] ||
        NOTE_SECTION_ALIASES[label.replace(/[^a-z]/g, "")];
      if (key) {
        currentKey = key;
        if (!sections[currentKey]) sections[currentKey] = [];
        if (label === "provisional diagnosis") sections._provisional = true;
        const inline = headerMatch[2]?.trim();
        if (inline) {
          sections[currentKey].push(inline.replace(/^[•\-*]\s*/, "").trim());
        }
        continue;
      }
    }
    if (!currentKey) {
      // Text above the first heading is still part of the note.
      (sections._preamble ||= []).push(line);
      continue;
    }
    const item = line.replace(/^[•\-*]\s*/, "").trim();
    if (item) sections[currentKey].push(item);
  }
  return sections;
}

function composeNoteFromSections(sections, sectionOrder = NOTE_SECTION_ORDER) {
  if (!sections || typeof sections !== "object") return "";
  const blocks = [];
  if (sections._preamble?.length) blocks.push(sections._preamble.join("\n"));
  for (const [key, sectionLabel] of sectionOrder) {
    const label =
      key === "diagnosis" && sections._provisional
        ? "Provisional diagnosis"
        : sectionLabel;
    const raw = sections[key];
    const items = Array.isArray(raw)
      ? raw
      : typeof raw === "string" && raw.trim()
        ? [raw.trim()]
        : [];
    const cleanItems = items.filter(Boolean);
    if (cleanItems.length > 0) {
      blocks.push(`${label}:\n${cleanItems.map((i) => `• ${i}`).join("\n")}`);
    }
  }
  return blocks.join("\n\n");
}

function peelHistoryOfFromComplaints(sections) {
  const next = { ...sections };
  const complaints = Array.isArray(next.complaints) ? [...next.complaints] : [];
  const history = Array.isArray(next.history) ? [...next.history] : [];
  const kept = [];
  const alreadyHas = (text) =>
    history.some((h) =>
      String(h)
        .toLowerCase()
        .includes(String(text).toLowerCase().slice(0, 24)),
    );
  const pushHistory = (raw) => {
    const peeled = String(raw || "")
      .replace(/\.+$/, "")
      .trim();
    if (!peeled || alreadyHas(peeled)) return;
    history.push(peeled.charAt(0).toUpperCase() + peeled.slice(1));
  };
  for (const bullet of complaints) {
    const s = String(bullet || "").trim();
    const mid = s.match(/^(.*?)\.\s*History of\s+(.+)$/i);
    const only = s.match(/^History of\s+(.+)$/i);
    if (mid && mid[1].trim()) {
      kept.push(mid[1].trim());
      pushHistory(mid[2]);
    } else if (only) {
      pushHistory(only[1]);
    } else {
      kept.push(bullet);
    }
  }
  next.complaints = kept;
  if (history.length) next.history = history;
  return next;
}

/**
 * Layout-only: turn single-line "Complaints: … Advice: …" into labeled bullets.
 * Does not invent clinical content.
 */
function formatDoctorNotesLayout(noteText, options = {}) {
  const sectionOrder = options.sectionOrder || NOTE_SECTION_ORDER;
  let text = String(noteText || "").trim();
  if (!text || /^\s*[SOAP]\s*:/m.test(text)) return text;

  text = text.replace(
    // "Family History:" and the like are not the patient's own history heading.
    /([^\n])\s*(?<!\b(?:family|personal|social|surgical|menstrual|obstetric|birth|drug|treatment)\s)\b(Chief complaints & history of present illness|Chief complaints|Past medical history|Past Medical History|Past history|Systemic examination|Provisional diagnosis|Complaints|Allergies|Examination|Diagnosis|Advice|Doctor'?s?\s*Advice|History)\s*:/gi,
    "$1\n$2:",
  );

  let sections = parseComposedNoteSections(text);
  if (Object.keys(sections).some((key) => !key.startsWith("_"))) {
    if (sectionOrder !== ERA_NOTE_SECTION_ORDER) {
      sections = peelHistoryOfFromComplaints(sections);
    }
    return composeNoteFromSections(sections, sectionOrder) || text;
  }
  return text;
}

function mergeNoteWithOps(currentNoteText, noteOps) {
  const ops = Array.isArray(noteOps) ? noteOps : [];
  if (!ops.length) return String(currentNoteText || "");

  const existingSections = parseComposedNoteSections(currentNoteText);
  const isStructured = Object.keys(existingSections).some(
    (key) => !key.startsWith("_"),
  );
  const sections = { ...existingSections };

  for (const op of ops) {
    const key =
      NOTE_SECTION_ALIASES[
        String(op?.section || "")
          .toLowerCase()
          .replace(/[^a-z]/g, "")
      ];
    if (!key) continue;
    const text = String(op?.text || op?.target || "").trim();
    if (!text) continue;
    const list = sections[key] ? [...sections[key]] : [];
    if (String(op.action).toLowerCase() === "remove") {
      const idx = list.findIndex((b) => b.toLowerCase() === text.toLowerCase());
      if (idx >= 0) list.splice(idx, 1);
    } else if (!list.some((b) => b.toLowerCase() === text.toLowerCase())) {
      list.push(text);
    }
    sections[key] = list;
  }

  if (isStructured) {
    return composeNoteFromSections(sections) || String(currentNoteText || "");
  }

  const appended = NOTE_SECTION_ORDER.filter(
    ([key]) => sections[key]?.length,
  ).map(
    ([key, label]) =>
      `${label}:\n${sections[key].map((item) => `• ${item}`).join("\n")}`,
  );
  if (!appended.length) return String(currentNoteText || "");
  const base = String(currentNoteText || "").trim();
  return base ? `${base}\n\n${appended.join("\n\n")}` : appended.join("\n\n");
}

module.exports = {
  NOTE_SECTION_ORDER,
  ERA_NOTE_SECTION_ORDER,
  parseComposedNoteSections,
  composeNoteFromSections,
  formatDoctorNotesLayout,
  mergeNoteWithOps,
};
