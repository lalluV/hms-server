/**
 * Discharge AI Write Engine & Route
 * Single self-contained module for Inpatient Discharge Summary AI Write copilot.
 *
 * Rules:
 * - Discharge care: Take-home medications WITH explicit duration (e.g. 5 days, like OPD).
 * - SOS / PRN medicines: duration "as needed" (no day count), same as OPD.
 * - Extracts discharge fields: finalDiagnosis, dischargeInstructions, followUpPlan.
 * - Manages take-home dischargeMedications list directly.
 */

const express = require("express");
const { findMedicine, editMedicine, missingMessage } = require("../utils/aiMerge");
const router = express.Router();
const {
  applyEntitlementsNoTenantDb,
} = require("../utils/applyTenantEntitlements");

applyEntitlementsNoTenantDb(router, { moduleKey: "core" });
const axios = require("axios");
const {
  aiCompletionWithFallback,
  callOpenAiFallback,
} = require("../utils/aiCompletionWithFallback");
const {
  eventScopeFromRecord,
  receiptBelongsToEvent,
} = require("../utils/visitReceiptScope");

const OPENAI_API_BASE_URL = "https://api.openai.com/v1";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL =
  process.env.OPENAI_FALLBACK_MODEL || process.env.OPENAI_MODEL || "gpt-6-luna";
const PARSE_NOTE_MODEL =
  process.env.GEMINI_PARSE_MODEL ||
  process.env.GEMINI_TRANSCRIBE_MODEL ||
  "gemini-3.5-flash-lite";
const PARSE_NOTE_TIMEOUT_MS =
  Number(process.env.GEMINI_PARSE_TIMEOUT_MS) ||
  Number(process.env.OPENAI_PARSE_TIMEOUT_MS) ||
  30000;
const REVIEW_FOLLOWUP_DELTA_MAX_TOKENS =
  Number(process.env.OPENAI_FOLLOWUP_MAX_TOKENS) || 4096;
const REVIEW_FOLLOWUP_DELTA_RETRY_MAX_TOKENS =
  Number(process.env.OPENAI_FOLLOWUP_RETRY_MAX_TOKENS) || 8192;
const REVIEW_FOLLOWUP_REPLY_MAX_TOKENS = 60;

const openaiApi = axios.create({
  baseURL: OPENAI_API_BASE_URL,
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${OPENAI_API_KEY}`,
  },
});

/* ========================================================================== */
/* Prompts                                                                    */
/* ========================================================================== */

const DISCHARGE_AI_SYSTEM_PROMPT = `You are a senior hospital discharge scribe for an Indian hospital EMR. Your job is to extract take-home discharge medications, repeat lab investigations, and discharge instructions from the doctor's dictation or chat updates. Return valid JSON only.`;

const DISCHARGE_REVIEW_FOLLOWUP_SYSTEM_ADDENDUM = `

DISCHARGE SUMMARY FOLLOW-UP MODE — PATCH ONLY
1. DISCHARGE TAKE-HOME PRESCRIPTIONS (WITH DURATION):
- Medicines are take-home discharge prescriptions dispensed by pharmacy for outpatient consumption.
- Copy the duration exactly as stated (e.g. "5 days", "1 month", "Continue", "Lifelong"). If none was stated, leave duration "". Never invent one.
- SOS / PRN / as-needed medicines (same as OPD): set duration to exactly "as needed" — do NOT invent a day count (never "5 days" for SOS). Put SOS in directions; quantity may still be set (e.g. 10) when useful.
- If the doctor states both SOS and an explicit course (e.g. "pcm sos 5 days"), keep that day count as duration.
- Include accurate dosage, frequency, route, and plain English instructions.
- Every added or edited medicine MUST include "instructions": one short how-to-take sentence (dose, time of day, before or after food, and any caution the doctor stated). Copy that same sentence into "directions". Do not leave instructions empty when a schedule is known.
- Only "add" actions apply for take-home medicines (or "remove" to drop a drug).

2. DISCHARGE LAB INVESTIGATIONS / REPEAT TESTS:
- Under "labOps", extract repeat or recommended lab tests (e.g. "Repeat CBC in 3 days", "LFT after 1 week", "Serum Creatinine", "Ultrasound Abdomen").
- Use clean test names (e.g. "Complete Blood Count (CBC)", "Liver Function Test (LFT)").

3. DISCHARGE FIELDS:
- "finalDiagnosis": Confirmed medical diagnosis at discharge (e.g. "Acute Gastroenteritis with moderate dehydration resolved").
- "dischargeCondition": Patient condition at discharge: "Stable" | "Improved" | "Recovering" | "Critical" | "Palliative" | "Discharge at Request" | "Referred to Higher Center" | "LAMA" | "Death"
- "dischargeDestination": Destination: "Home" | "Outpatient Care" | "Another Hospital" | "Rehabilitation Center"
- "dischargeInstructions": Patient counselling, diet advice, precautions, activity, wound care, red-flag warning signs.
- "followUpPlan": Review timeline (e.g. "Review in OPD after 7 days with repeat CBC") and appointments.
- "counselling": Remarks when condition is LAMA or Death (reason, counselling to relatives, against-advice notes). Omit unless LAMA/Death.
- "summarySections": Dynamic array of { "id": "string", "title": "string", "content": "string" }.
  If the doctor dictates or requests to add, update, or remove a clinical section (e.g. "Add a section for Biopsy", "Update hospital course", "Remove operative notes"), update summarySections accordingly. Preserve existing sections unless modified.

4. READABLE CONTENT FORMAT (required for all narrative strings):
- Prefer short lines and bullet points over long paragraphs.
- Put each distinct clinical point on its own line.
- Start bullet lines with "- " (dash + space).
- Keep each line concise (ideally under ~20 words).
- Use \\n between lines. Do NOT write walls of continuous prose.
- Applies to: summarySections[].content, dischargeInstructions, followUpPlan, counselling, finalDiagnosis when multi-point.

5. ASSISTANT REPLY:
- assistantReply is required: ONE short, natural spoken sentence confirming the discharge updates.

6. PATCH RULES:
- If the instruction only changes take-home medicines or repeat labs, OMIT dischargeFields entirely (do not send empty strings or empty summarySections).
- Only include dischargeFields keys you are actually updating with non-empty values.

Return exactly this JSON shape:
{
  "assistantReply": "one short natural spoken sentence",
  "clearReviewMedicines": false,
  "clearReviewLabs": false,
  "dischargeFields": {
    "finalDiagnosis": "",
    "dischargeCondition": "",
    "dischargeDestination": "",
    "dischargeInstructions": "",
    "followUpPlan": "",
    "counselling": "",
    "summarySections": [
      { "id": "unique_id", "title": "Section Title", "content": "- Point one\\n- Point two" }
    ]
  },
  "medicineOps": [
    {
      "op": "add" | "edit" | "remove",
      "match": "existing medicine name when editing or removing",
      "medicine": {
        "name": "Exact Brand or Generic Name (strip Tab/Inj/Cap)",
        "type": "Tablet" | "Capsules" | "Syrup" | "Ointment" | "Drops" | "Inhaler" | "Sachet",
        "duration": "5 days | as needed",
        "directions": "1 tablet in the morning and night after food for 5 days",
        "instructions": "1 tablet in the morning and night after food for 5 days",
        "dosages": [ { "time": "Morning" | "Afternoon" | "Evening" | "Night", "amount": 1, "beforeFood": false } ]
      }
    }
  ],
  "labOps": [
    {
      "op": "add" | "remove",
      "name": "Exact test name"
    }
  ]
}`;

function isSosOrPrnMedicine(med = {}) {
  const blob = [
    med?.duration,
    med?.durationText,
    med?.directions,
    med?.instructions,
    med?.patientDirections,
    med?.frequencyCode,
    med?.frequency?.code,
  ]
    .map((v) =>
      v && typeof v === "object" ? JSON.stringify(v) : String(v || ""),
    )
    .join(" ");
  return /\b(sos|prn|as\s+needed)\b/i.test(blob);
}

function hasExplicitCourseDuration(duration) {
  if (duration && typeof duration === "object" && Number(duration.value) > 0) {
    const unit = String(duration.unit || "").toLowerCase();
    if (unit.startsWith("once") || unit === "stat") return true;
    return true;
  }
  const text = String(duration || "").trim();
  if (!text) return false;
  if (/^as\s+needed\b|^sos\b|^prn\b/i.test(text)) return false;
  return true;
}

/** SOS/PRN → "as needed". A duration nobody gave is left blank, never invented. */
function resolveDischargeMedicineDuration(med = {}, fallback = "") {
  const raw = med?.duration ?? med?.durationText ?? "";
  if (isSosOrPrnMedicine(med)) {
    // Keep a day/week course only when the doctor also spoke one (e.g. "sos 5d").
    // Ignore a bare default "5 days" stamped onto SOS-only orders.
    const spoken = [
      med?.directions,
      med?.instructions,
      med?.patientDirections,
    ].join(" ");
    if (
      /\b\d+\s*(?:d|days?|weeks?|months?)\b/i.test(spoken) &&
      hasExplicitCourseDuration(raw)
    ) {
      return typeof raw === "object"
        ? `${raw.value} ${raw.unit || "days"}`.trim()
        : String(raw).trim();
    }
    return "as needed";
  }
  if (hasExplicitCourseDuration(raw)) {
    return typeof raw === "object"
      ? `${raw.value} ${raw.unit || "days"}`.trim()
      : String(raw).trim();
  }
  const fallbackText = String(fallback || "").trim();
  return fallbackText;
}

function buildDischargeReviewFollowUpUserPrompt(instruction, currentChart) {
  const chart =
    currentChart && typeof currentChart === "object" ? currentChart : {};
  return `SETTING: DISCHARGE SUMMARY (Take-home discharge plan).
DURATION: Copy what was stated; leave "" if none was stated. SOS/PRN → duration "as needed" (no day count).
LABS: Repeat or recommended investigations.
DISCHARGE FIELDS: finalDiagnosis, dischargeCondition, dischargeDestination, dischargeInstructions, followUpPlan, counselling, summarySections.
FORMAT: Use short bullet lines ("- …") with newlines for readable clinical text — not long paragraphs.

CURRENT CHART:
${JSON.stringify(chart)}

INSTRUCTION:
${instruction}

REMINDER: Output minimal JSON patch. Omit dischargeFields when unchanged; never use empty strings to clear existing chart text.`;
}

/** Apply AI dischargeFields delta without wiping existing text with empty placeholders. */
function mergeDischargeFieldsPatch(existing = {}, incoming = {}) {
  const prev = existing && typeof existing === "object" ? { ...existing } : {};
  const inc = incoming && typeof incoming === "object" ? incoming : {};

  const pickText = (key, fallback = "") => {
    const previous = prev[key] ?? fallback;
    if (inc[key] === undefined) return previous;
    const trimmed = String(inc[key]).trim();
    return trimmed || previous;
  };

  const next = {
    ...prev,
    finalDiagnosis: pickText("finalDiagnosis"),
    dischargeInstructions: pickText("dischargeInstructions"),
    followUpPlan: pickText("followUpPlan"),
    counselling: pickText("counselling"),
    dischargeCondition: pickText("dischargeCondition", "Stable") || "Stable",
    dischargeDestination: pickText("dischargeDestination", "Home") || "Home",
  };

  if (inc.dischargeDate !== undefined) {
    const d = String(inc.dischargeDate).trim();
    if (d) next.dischargeDate = d;
  }
  if (
    inc.lengthOfStay !== undefined &&
    !Number.isNaN(Number(inc.lengthOfStay))
  ) {
    next.lengthOfStay = Number(inc.lengthOfStay);
  }
  const sections = Array.isArray(prev.summarySections)
    ? [...prev.summarySections]
    : [];
  const key = (section) =>
    String(section?.title || section?.id || "").trim().toLowerCase();
  for (const section of Array.isArray(inc.summarySections) ? inc.summarySections : []) {
    const at = sections.findIndex(
      (old) => (section?.id && old?.id === section.id) || key(old) === key(section),
    );
    if (at >= 0) sections[at] = { ...sections[at], ...section };
    else sections.push(section);
  }
  next.summarySections = sections;

  return next;
}

function parseFollowUpDeltaJson(content) {
  let raw = String(content || "").trim();
  const jsonMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (jsonMatch) raw = jsonMatch[1].trim();

  const startIdx = raw.indexOf("{");
  const endIdx = raw.lastIndexOf("}");
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    raw = raw.substring(startIdx, endIdx + 1);
  }

  if (!raw || !raw.includes("{")) {
    throw new Error(
      `No JSON object detected in model response: "${raw.slice(0, 80)}"`,
    );
  }

  return JSON.parse(raw);
}

function medicineInstructionSentence(...sources) {
  for (const source of sources) {
    const sentence = String(
      source?.instructions ||
        source?.directions ||
        source?.patientDirections ||
        "",
    ).trim();
    if (sentence) return sentence;
  }
  return "";
}

function withMedicineInstructions(med = {}, ...fallbacks) {
  const sentence = medicineInstructionSentence(med, ...fallbacks);
  if (!sentence) return med;
  return {
    ...med,
    instructions: sentence,
    directions: sentence,
    patientDirections: sentence,
  };
}

const scheduleSentence = (dosages) =>
  (Array.isArray(dosages) ? dosages : [])
    .filter((d) => d?.time)
    .map((d) => `${d.amount ?? 1} in the ${String(d.time).toLowerCase()}`)
    .join(", ");

function applyMedicineOps(current, ops, clear = false, notFound = []) {
  let medicines = !clear && Array.isArray(current) ? [...current] : [];
  for (const op of Array.isArray(ops) ? ops : []) {
    const target = String(op?.match || op?.medicine?.name || "").trim();
    const kind = String(op?.op || "").toLowerCase();
    const idx = target ? findMedicine(medicines, target) : -1;

    if (kind === "remove") {
      if (idx >= 0) medicines.splice(idx, 1);
      else if (target) notFound.push(target);
    } else if (kind === "edit" && op.medicine && idx >= 0) {
      const previous = medicines[idx];
      const next = editMedicine(previous, op.medicine);
      const rescheduled =
        !next.instructions && !next.directions && !next.patientDirections;
      // A new schedule gets a new sentence, never the old one.
      const sentence =
        medicineInstructionSentence(
          op.medicine,
          rescheduled ? {} : previous,
        ) || (rescheduled ? scheduleSentence(next.dosages) : "");
      if (sentence) {
        next.instructions = sentence;
        next.directions = sentence;
        next.patientDirections = sentence;
      }
      medicines[idx] = {
        ...next,
        duration: resolveDischargeMedicineDuration(next, previous.duration),
      };
    } else if ((kind === "add" || kind === "edit") && op.medicine) {
      const medicine = withMedicineInstructions(op.medicine);
      medicines.push({
        ...medicine,
        duration: resolveDischargeMedicineDuration(medicine),
        action: "add",
      });
    }
  }
  return medicines;
}

/** Repeat / recommended post-discharge investigations. */
function applyLabOps(current, ops, clear = false) {
  let labTests = !clear && Array.isArray(current) ? [...current] : [];
  for (const op of Array.isArray(ops) ? ops : []) {
    const matchName = String(op?.match || op?.name || "")
      .trim()
      .toLowerCase();
    const kind = String(op?.op || "").toLowerCase();

    if (kind === "add" && op.name) {
      if (
        !labTests.some(
          (t) =>
            String(t?.name || t || "")
              .trim()
              .toLowerCase() === String(op.name).trim().toLowerCase(),
        )
      ) {
        labTests.push({ name: op.name, action: "add", origin: "review" });
      }
    } else if (
      (kind === "remove" || kind === "stop" || kind === "delete") &&
      matchName
    ) {
      labTests = labTests.filter(
        (t) =>
          String(t?.name || t || "")
            .trim()
            .toLowerCase() !== matchName,
      );
    }
  }
  return labTests;
}

const DOCUMENT_SECTION_OPS = new Set([
  "update",
  "rename",
  "add",
  "remove",
  "move",
  "hide",
  "show",
]);

const OP_ALIASES = {
  edit: "update",
  replace: "update",
  rewrite: "update",
  set: "update",
  append: "update",
  delete: "remove",
  insert: "add",
  create: "add",
  retitle: "rename",
  reorder: "move",
};

function normalizeKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function opContentText(value) {
  if (Array.isArray(value)) {
    return value
      .map((line) => String(line ?? "").trim())
      .filter(Boolean)
      .map((line) => (/^[-•*]\s/.test(line) ? line : `- ${line}`))
      .join("\n");
  }
  if (value === undefined || value === null) return null;
  return String(value);
}

/**
 * Drop ops that reference unknown sections or try to rewrite structured ones.
 * Models sometimes reference a heading by its title instead of its id, so both resolve.
 */
function sanitizeSectionOps(ops, sections) {
  const list = (Array.isArray(sections) ? sections : []).filter(
    (s) => s && s.id,
  );
  const byId = new Map(list.map((s) => [String(s.id), s]));
  const byTitle = new Map(list.map((s) => [normalizeKey(s.title), s]));
  const resolve = (ref) => {
    if (ref === undefined || ref === null || ref === "") return null;
    return (
      byId.get(String(ref)) ||
      byTitle.get(normalizeKey(ref)) ||
      list.find((s) => normalizeKey(s.id) === normalizeKey(ref)) ||
      null
    );
  };

  const out = [];
  for (const raw of Array.isArray(ops) ? ops : []) {
    if (!raw || typeof raw !== "object") continue;
    let op = String(raw.op || raw.action || raw.type || "").toLowerCase();
    op = OP_ALIASES[op] || op;
    if (!DOCUMENT_SECTION_OPS.has(op)) continue;
    const afterRef =
      raw.afterId ?? raw.after ?? raw.afterSectionId ?? raw.afterTitle;
    const afterTarget = resolve(afterRef);

    if (op === "add") {
      const title = String(raw.title || raw.heading || "").trim();
      if (!title) continue;
      // An "add" that names an existing heading is really an update.
      const existing = byTitle.get(normalizeKey(title));
      const content = opContentText(raw.content ?? raw.text) || "";
      if (existing && existing.editable && content) {
        out.push({ op: "update", id: existing.id, content });
        continue;
      }
      out.push({
        op,
        title,
        content,
        afterId: afterTarget ? afterTarget.id : null,
      });
      continue;
    }

    const target = resolve(
      raw.id ?? raw.sectionId ?? raw.section ?? raw.target ?? raw.title,
    );
    if (!target) continue;
    const id = target.id;
    if (op === "update") {
      if (!target.editable) continue;
      const content =
        target.format === "html"
          ? (raw.content ?? raw.text ?? raw.value)
          : opContentText(raw.content ?? raw.text ?? raw.value);
      if (content === undefined || content === null) continue;
      const html = String(content);
      // HTML sections must come back as HTML. A plain rewrite is dropped so
      // chips, tables and labels on the document are not flattened.
      if (target.format === "html" && !/<[a-z][\s\S]*>/i.test(html)) continue;
      if (target.format === "html") {
        const styled = [
          "discharge-er-block",
          "prescription-vitals",
          "prescription-vital",
        ];
        const dropped = styled.some(
          (cls) =>
            String(target.content || "").includes(cls) && !html.includes(cls),
        );
        if (dropped) continue;
      }
      out.push({
        op,
        id,
        content: target.format === "html" ? html : String(content),
      });
    } else if (op === "rename") {
      if (target.kind !== "custom") continue;
      const title = String(raw.newTitle || raw.title || "").trim();
      if (title && normalizeKey(title) !== normalizeKey(target.title)) {
        out.push({ op, id, title });
      }
    } else if (op === "remove") {
      // Standard headings are hidden instead of deleted.
      out.push({ op: target.kind === "custom" ? "remove" : "hide", id });
    } else if (op === "move") {
      const afterId = afterTarget ? afterTarget.id : null;
      if (afterId === id) continue;
      out.push({ op, id, afterId });
    } else {
      out.push({ op, id });
    }
  }
  return out;
}

const DISCHARGE_DOCUMENT_EDIT_ADDENDUM = `

DISCHARGE SUMMARY DOCUMENT EDIT MODE
You edit the discharge summary DOCUMENT the doctor is looking at. It is an ordered list of headings (sections).
Each section has: id, title, kind ("system" | "custom"), visible, editable, format ("text" | "html"), content.
- editable=true and format="text": rewrite it with an "update" op (send the FULL new content of that section).
  "Emergency evaluation", when present, is one of these text sections. Edit it like any other heading. Arrival vitals belong in that section, not in a "Condition on admission" heading.
- editable=false (medicines, repeat labs, investigations, consultants, condition on discharge): never "update" these.
  Change medicines via medicineOps, repeat labs via labOps, condition/destination via fieldOps.

SECTION OPS (return only what the instruction asks for):
- { "op": "update", "id": "...", "content": "- point\\n- point" }
- { "op": "rename", "id": "...", "title": "New title" }            (custom sections only)
- { "op": "add", "title": "Biopsy findings", "content": "- ...", "afterId": "<id of section it should follow, or null for top>" }
- { "op": "remove", "id": "..." }                                   (custom deleted; standard ones get hidden)
- { "op": "move", "id": "...", "afterId": "<id or null for top>" }
- { "op": "hide", "id": "..." } / { "op": "show", "id": "..." }

RULES:
- Every change the doctor asks for MUST appear as an op. Never only describe a change in assistantReply.
- "id" must be copied exactly from DOCUMENT SECTIONS (not the title).
- To add points to an existing section, "update" it with its old content plus the new lines.
- If new information contradicts a line (e.g. "No known drug allergies" vs a new allergy), replace that line instead of keeping both.
- If FOCUSED SECTION is given, change only that section unless the instruction clearly names others.
- Keep wording the doctor did not ask to change. Do not invent clinical facts not present in the document or instruction.
- Narrative content: short bullet lines starting with "- ", separated by \\n. No long paragraphs.
- Use existing ids exactly. Never invent ids except for "add".
- assistantReply: ONE short sentence naming what changed (e.g. "Updated follow-up and added a biopsy section.").

MEDICINE & LAB RULES:
- Take-home medicines keep the stated duration; leave "" if none was stated. SOS/PRN use "as needed".
- Every added or edited medicine MUST include instructions: one short how-to-take sentence (dose, time of day, before or after food, and any caution the doctor stated). Put that same sentence in directions. Do not leave instructions empty when a schedule is known.
- medicineOps: { "op": "add" | "edit" | "remove", "match": "existing name", "medicine": { name, type, duration, directions, instructions, dosages: [{ time, amount, beforeFood }] } }
- labOps: { "op": "add" | "remove", "name": "Test name" }

Return exactly this JSON shape:
{
  "assistantReply": "",
  "sectionOps": [],
  "fieldOps": { "dischargeCondition": "", "dischargeDestination": "" },
  "medicineOps": [],
  "labOps": []
}`;

function isGreetingOnly(text) {
  const t = String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[!.,?…]+$/g, "")
    .trim();
  if (!t || t.length > 48) return false;
  if (
    /\b(diagnosis|discharge|medicine|tab|syrup|advice|review|follow|days|dolo|pantop)\b/i.test(
      t,
    )
  ) {
    return false;
  }
  return /^(hi|hello|hey|good\s*(morning|afternoon|evening)|thanks)(\s+(there|doc|doctor))?$/.test(
    t,
  );
}

/* ========================================================================== */
/* Routes                                                                     */
/* ========================================================================== */

/**
 * POST /api/discharge-ai/review-followup
 * Handles Discharge Summary AI Write take-home medications & discharge fields.
 */
router.post("/review-followup", async (req, res) => {
  try {
    const { instruction, currentChart } = req.body || {};

    if (
      !instruction ||
      typeof instruction !== "string" ||
      !instruction.trim()
    ) {
      return res.status(400).json({
        error: "instruction is required and must be a non-empty string",
      });
    }

    const chart =
      currentChart && typeof currentChart === "object" ? currentChart : {};

    if (isGreetingOnly(instruction)) {
      return res.json({
        medicines: chart.medicines || [],
        dischargeFields: chart.dischargeFields || {
          finalDiagnosis: "",
          dischargeInstructions: "",
          followUpPlan: "",
        },
        assistantReply:
          "Hello Doctor. What are the discharge medications or instructions?",
      });
    }

    const userPrompt = buildDischargeReviewFollowUpUserPrompt(
      instruction,
      chart,
    );
    const systemContent = `${DISCHARGE_AI_SYSTEM_PROMPT}\n${DISCHARGE_REVIEW_FOLLOWUP_SYSTEM_ADDENDUM}`;

    const followUpMessages = [
      { role: "system", content: systemContent },
      { role: "user", content: userPrompt },
    ];

    let response;
    try {
      response = await aiCompletionWithFallback(followUpMessages, {
        geminiModel: PARSE_NOTE_MODEL,
        openAiModel: OPENAI_MODEL,
        timeoutMs: Math.min(PARSE_NOTE_TIMEOUT_MS, 30000),
        maxTokens: REVIEW_FOLLOWUP_DELTA_MAX_TOKENS,
        responseJson: true,
      });
    } catch (apiError) {
      console.error(
        "Discharge AI Follow-up error:",
        apiError?.response?.data || apiError.message,
      );
      return res.status(apiError?.status === 503 ? 503 : 502).json({
        error:
          apiError?.message ||
          "AI assistant is temporarily experiencing high demand. Please try again.",
        details:
          apiError?.response?.data || apiError.details || apiError.message,
      });
    }

    if (
      !response?.data?.choices ||
      !response.data.choices[0]?.message?.content
    ) {
      return res
        .status(500)
        .json({ error: "Invalid response from Discharge AI" });
    }

    let content = response.data.choices[0].message.content.trim();
    let delta;
    try {
      delta = parseFollowUpDeltaJson(content);
    } catch (parseErr) {
      console.warn(
        "Failed to parse Discharge AI delta JSON, retrying:",
        parseErr.message,
      );
      try {
        const retry = await aiCompletionWithFallback(
          [
            ...followUpMessages,
            { role: "assistant", content },
            {
              role: "user",
              content: `Your previous JSON was invalid or truncated. Return a MINIMAL valid JSON patch only for discharge fields and medications.`,
            },
          ],
          {
            geminiModel: PARSE_NOTE_MODEL,
            openAiModel: OPENAI_MODEL,
            timeoutMs: Math.min(PARSE_NOTE_TIMEOUT_MS, 30000),
            maxTokens: REVIEW_FOLLOWUP_DELTA_RETRY_MAX_TOKENS,
            responseJson: true,
          },
        );
        content = retry?.data?.choices?.[0]?.message?.content?.trim() || "{}";
        delta = parseFollowUpDeltaJson(content);
      } catch (retryErr) {
        console.error("Discharge AI retry failed:", retryErr.message);
        return res.status(500).json({ error: "Failed to parse AI response" });
      }
    }

    const notFound = [];
    const medicines = applyMedicineOps(
      chart.medicines,
      delta.medicineOps,
      delta.clearReviewMedicines,
      notFound,
    );
    const labTests = applyLabOps(
      chart.labTests,
      delta.labOps,
      delta.clearReviewLabs,
    );

    const dischargeFields = mergeDischargeFieldsPatch(
      chart.dischargeFields || {},
      delta.dischargeFields || {},
    );

    const result = {
      medicines,
      medicinesToApply: medicines,
      labTests,
      labTestsToApply: labTests,
      dischargeFields,
      assistantReply: notFound.length
        ? missingMessage(notFound)
        : String(delta.assistantReply || "").trim() ||
          "Updated discharge medications, labs, and instructions.",
    };

    return res.json(result);
  } catch (error) {
    console.error("Unexpected error in Discharge AI:", error);
    return res.status(500).json({
      error: error?.message || "Internal server error in Discharge AI",
    });
  }
});

/**
 * POST /api/discharge-ai/document-edit
 * Document-aware AI write: returns small section ops applied directly to the
 * on-screen discharge document, plus medicine / repeat-lab changes.
 */
router.post("/document-edit", async (req, res) => {
  try {
    const {
      instruction,
      sections = [],
      focusSectionId = null,
      medicines = [],
      labTests = [],
      dischargeCondition = "",
      dischargeDestination = "",
    } = req.body || {};

    if (
      !instruction ||
      typeof instruction !== "string" ||
      !instruction.trim()
    ) {
      return res.status(400).json({ error: "instruction is required" });
    }
    const safeSections = (Array.isArray(sections) ? sections : [])
      .filter((s) => s && s.id)
      .map((s) => ({
        id: String(s.id),
        title: String(s.title || ""),
        kind: s.kind === "custom" ? "custom" : "system",
        visible: s.visible !== false,
        editable: Boolean(s.editable),
        format: s.format === "html" ? "html" : "text",
        content: String(s.content || "").slice(
          0,
          60000,
        ),
      }));
    const focus =
      focusSectionId &&
      safeSections.some((s) => s.id === String(focusSectionId))
        ? String(focusSectionId)
        : null;

    const userPrompt = `DOCUMENT SECTIONS (in printed order):
${JSON.stringify(safeSections)}

TAKE-HOME MEDICINES:
${JSON.stringify(Array.isArray(medicines) ? medicines : [])}

REPEAT LABS:
${JSON.stringify(Array.isArray(labTests) ? labTests : [])}

CONDITION: ${dischargeCondition || "—"} | DESTINATION: ${dischargeDestination || "—"}
${focus ? `FOCUSED SECTION: ${focus}` : "FOCUSED SECTION: none"}

INSTRUCTION:
${instruction.trim()}

Section text may contain formatting marks: **bold**, ~~italic~~, __underline__, ^^ALL CAPS^^, ⟦+2⟧larger⟦/⟧, ⟦-1⟧smaller⟦/⟧. Keep existing marks around text you do not change. To format text as asked (for example "make this all caps"), use these marks one line at a time.

Return the minimal JSON patch.`;

    const messages = [
      {
        role: "system",
        content: `${DISCHARGE_AI_SYSTEM_PROMPT}\n${DISCHARGE_DOCUMENT_EDIT_ADDENDUM}`,
      },
      { role: "user", content: userPrompt },
    ];

    const aiOptions = (maxTokens) => ({
      geminiModel: PARSE_NOTE_MODEL,
      openAiModel: OPENAI_MODEL,
      timeoutMs: Math.min(PARSE_NOTE_TIMEOUT_MS, 30000),
      maxTokens,
      responseJson: true,
    });

    let response;
    try {
      response = await aiCompletionWithFallback(
        messages,
        aiOptions(REVIEW_FOLLOWUP_DELTA_RETRY_MAX_TOKENS),
      );
    } catch (apiError) {
      console.error(
        "Discharge document-edit AI error:",
        apiError?.response?.data || apiError.message,
      );
      return res.status(apiError?.status === 503 ? 503 : 502).json({
        error:
          apiError?.message ||
          "AI assistant is temporarily busy. Please try again.",
      });
    }

    let content = response?.data?.choices?.[0]?.message?.content || "";
    let delta;
    try {
      delta = parseFollowUpDeltaJson(content);
    } catch (parseErr) {
      console.warn(
        "document-edit JSON parse failed, retrying:",
        parseErr.message,
      );
      try {
        const retry = await aiCompletionWithFallback(
          [
            ...messages,
            { role: "assistant", content: String(content).slice(0, 4000) },
            {
              role: "user",
              content:
                "Your previous JSON was invalid or truncated. Return the same edit again as ONE valid, minimal JSON object only.",
            },
          ],
          aiOptions(REVIEW_FOLLOWUP_DELTA_RETRY_MAX_TOKENS),
        );
        content = retry?.data?.choices?.[0]?.message?.content || "";
        delta = parseFollowUpDeltaJson(content);
      } catch (retryErr) {
        console.error("document-edit retry failed:", retryErr.message);
        return res.status(500).json({
          error: "AI reply was unreadable. Please try again.",
        });
      }
    }

    const rawSectionOps =
      delta.sectionOps || delta.ops || delta.operations || delta.sections || [];
    const sectionOps = sanitizeSectionOps(rawSectionOps, safeSections);
    const medicineOps = Array.isArray(delta.medicineOps)
      ? delta.medicineOps
      : [];
    const labOps = Array.isArray(delta.labOps) ? delta.labOps : [];
    const fieldOps = {};
    for (const key of ["dischargeCondition", "dischargeDestination"]) {
      const value = String(delta?.fieldOps?.[key] || delta?.[key] || "").trim();
      if (value) fieldOps[key] = value;
    }

    console.log(
      `[discharge document-edit] focus=${
        focus || "-"
      } sectionOps ${Array.isArray(rawSectionOps) ? rawSectionOps.length : 0}→${
        sectionOps.length
      } meds ${medicineOps.length} labs ${labOps.length}`,
    );

    const notFound = [];
    const nextMedicines = applyMedicineOps(medicines, medicineOps, false, notFound);
    const nextLabs = applyLabOps(labTests, labOps);
    const changed = (before, after) =>
      JSON.stringify(Array.isArray(before) ? before : []) !== JSON.stringify(after);

    return res.json({
      assistantReply: notFound.length
        ? missingMessage(notFound)
        : String(delta.assistantReply || "").trim() || "Updated the document.",
      sectionOps,
      fieldOps,
      medicinesChanged: changed(medicines, nextMedicines),
      labsChanged: changed(labTests, nextLabs),
      medicines: nextMedicines,
      labTests: nextLabs,
    });
  } catch (error) {
    console.error("Unexpected error in discharge document-edit:", error);
    return res
      .status(500)
      .json({ error: error?.message || "Internal server error" });
  }
});

/** Every abnormal value, then a few normal ones for context. */
function keyLabLines(lines) {
  const abnormal = lines.filter((line) => line.endsWith("[ABNORMAL]"));
  const others = lines.filter((line) => !line.endsWith("[ABNORMAL]"));
  return [...abnormal, ...others.slice(0, 30)].join("\n");
}

function isEmptyGeneratedSection(content) {
  const text = String(content || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .trim();
  if (!text) return true;
  const lines = text
    .split(/\n+/)
    .map((line) => line.replace(/^[-•*\d.)\s]+/, "").trim())
    .filter(Boolean);
  if (!lines.length) return true;
  return lines.every((line) => {
    if (
      /^(none|n\/a|na|nil|not documented|not recorded|no data|—|-|\.{2,}|…)$/i.test(
        line,
      )
    ) {
      return true;
    }
    return /^[^:]{0,48}:\s*(?:…|\.{2,}|—|-|none|n\/a|na|nil|not documented|not recorded)?$/i.test(
      line,
    );
  });
}

/**
 * POST /api/discharge-ai/synthesize-case
 * Analyzes multi-day inpatient stay (admission, progress notes, nurse notes,
 * operative notes, vitals, labs, radiology) and dynamically crafts case-tailored
 * clinical sections (e.g. Surgical, Medical, Trauma, Pediatric, Obstetric).
 */
router.post("/synthesize-case", async (req, res) => {
  try {
    const {
      patient = {},
      diagnosticsReceipts = [],
      outsideReports = [],
      currentSummary = null,
    } = req.body || {};
    const umr = patient?.UMRNo || patient?.id;

    // 1. Gather inpatient stay notes
    const doctorNotes = (patient.doctorNotes || [])
      .map(
        (n) =>
          `[${n.timestamp ? new Date(n.timestamp).toLocaleDateString() : ""}] Dr. ${n.doctor || ""}: ${n.content || ""}`,
      )
      .join("\n");
    const nurseNotes = (patient.nurseNotes || [])
      .map(
        (n) =>
          `[${n.timestamp ? new Date(n.timestamp).toLocaleDateString() : ""}] Nurse: ${n.content || ""}`,
      )
      .join("\n");
    const otNotes =
      patient.surgeryNotes ||
      patient.otNotes ||
      patient.operativeNotes ||
      patient.operationNotes ||
      "";
    const emergencyNotes =
      patient.ernote || patient.emergencyAssessment?.ernote || "";
    const provisionalDiagnosis =
      patient.provisionalDiagnosis ||
      patient.emergencyAssessment?.provisionalDiagnosis ||
      "";

    const pastMedicalHistory =
      patient.pastMedicalHistory ||
      patient.emergencyAssessment?.pastMedicalHistory ||
      "";
    const writtenSections = (
      Array.isArray(currentSummary?.sections) ? currentSummary.sections : []
    )
      .map((sec) => ({
        id: String(sec?.id || ""),
        title: String(sec?.title || "").slice(0, 120),
        content: String(sec?.content || "").slice(0, 4000),
      }))
      .filter((sec) => sec.content.trim())
      .slice(0, 40);
    const removedLines = (
      Array.isArray(currentSummary?.removed) ? currentSummary.removed : []
    )
      .map((line) => String(line || "").slice(0, 240))
      .filter((line) => line && !line.startsWith("heading:"))
      .slice(-150);
    const additionsOnly = writtenSections.length
      ? `
THE DOCTOR HAS ALREADY WRITTEN THIS SUMMARY. ADDITIONS ONLY:
Already written:
${JSON.stringify(writtenSections)}
Already offered or removed by the doctor:
${JSON.stringify(removedLines)}
- In summarySections and pastMedicalHistory return ONLY facts from the stay data that are missing from both lists above, such as a newly entered outside report.
- Use the id and title of the matching written section. Return only the new lines, never the existing lines, and never a reworded copy.
- Do not return a fact that the doctor wrote differently: the doctor's version is correct.
- Return an empty summarySections array when nothing is new.
`
      : "";

    // Emergency / Casualty assessment & ER treatment details
    const emergencyAssessment = patient.emergencyAssessment || {};
    const casualtyTreatmentList =
      patient.casualtyTreatment || emergencyAssessment.casualtyTreatment || [];
    const casualtyTreatmentStr = Array.isArray(casualtyTreatmentList)
      ? casualtyTreatmentList
          .map((m) =>
            typeof m === "string"
              ? m
              : `${m.name || m.medicineName || "Medication"} ${m.dosages ? (typeof m.dosages === "object" ? JSON.stringify(m.dosages) : m.dosages) : m.frequency?.value ? `${m.frequency.value} ${m.frequency.unit || "/Day"}` : m.frequency || ""} - ${m.instructions || m.route || "Administered in ER"}`,
          )
          .join("; ")
      : String(casualtyTreatmentList || "");

    const mlcNo = patient.mlcNo || emergencyAssessment.mlcNo || "";
    const consciousness =
      patient.consciousness || emergencyAssessment.consciousness || "";
    const gcs = patient.gcs || emergencyAssessment.gcs || "";
    const pupils = patient.pupils || emergencyAssessment.pupils || "";
    const emergencyVitals =
      emergencyAssessment.vitals ||
      (Array.isArray(patient.vitals) && patient.vitals[0]) ||
      null;
    const emergencyVitalsStr = emergencyVitals
      ? typeof emergencyVitals === "object"
        ? Object.entries(emergencyVitals)
            .filter(
              ([k, v]) =>
                v && k !== "_id" && k !== "modifiedBy" && k !== "time",
            )
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")
        : String(emergencyVitals)
      : "";

    const medicalOfficer = patient.medicalOfficerName || "";
    const erInvestigations = (
      Array.isArray(patient.casualtyInvestigations)
        ? patient.casualtyInvestigations
        : []
    )
      .map((test) =>
        typeof test === "string"
          ? test
          : test?.name || test?.test_name || test?.description || "",
      )
      .map((name) => String(name || "").trim())
      .filter(Boolean)
      .join(", ");

    const erTriageDetails = [
      mlcNo ? `MLC No: ${mlcNo}` : null,
      medicalOfficer ? `Medical officer: ${medicalOfficer}` : null,
      consciousness ? `Consciousness: ${consciousness}` : null,
      gcs ? `GCS: ${gcs}` : null,
      pupils ? `Pupils: ${pupils}` : null,
      emergencyVitalsStr ? `Vitals on arrival: ${emergencyVitalsStr}` : null,
      erInvestigations ? `Investigations in ER: ${erInvestigations}` : null,
    ]
      .filter(Boolean)
      .join(" | ");

    function isRadiologyItem(item) {
      if (!item) return false;
      const dept = String(item.deptname || item.department || "")
        .trim()
        .toLowerCase();
      const subdept = String(item.subdeptname || "")
        .trim()
        .toLowerCase();
      const category = String(item.category || "")
        .trim()
        .toLowerCase();
      const name = String(item.name || item.testName || "")
        .trim()
        .toLowerCase();
      const code = String(item.code || item.testCode || "")
        .trim()
        .toUpperCase();

      if (code.startsWith("SCDR")) return true;

      const labDepts = [
        "pathology",
        "biochemistry",
        "hematology",
        "microbiology",
        "clinical pathology",
        "serology",
        "lab",
        "laboratory",
        "blood bank",
        "histopathology",
        "cytology",
        "immunology",
      ];
      if (
        labDepts.some(
          (d) =>
            dept === d ||
            dept.startsWith(d) ||
            subdept === d ||
            subdept.startsWith(d) ||
            category === d ||
            category.startsWith(d),
        )
      ) {
        return false;
      }

      if (
        dept === "radiology" ||
        dept.includes("radiology") ||
        dept.includes("imaging")
      )
        return true;
      if (
        subdept === "radiology" ||
        subdept.includes("radiology") ||
        subdept.includes("imaging")
      )
        return true;
      if (
        category === "radiology" ||
        category.includes("radiology") ||
        category.includes("imaging")
      )
        return true;

      const radiologyPattern =
        /\b(x-ray|xray|ultrasound|usg|ct scan|ct-scan|\bct\b|mri|mri scan|echo|echocardiogram|2d echo|colour doppler|color doppler|doppler|mammography|radiography|radiology|fluoroscopy|dexa|pet-ct|pet ct|sonography|hrct|cect|ncct)\b/i;

      return radiologyPattern.test(name) || radiologyPattern.test(category);
    }

    // 2. Gather lab & radiology highlights
    const stayScope = eventScopeFromRecord(patient);
    const patientReceipts = (diagnosticsReceipts || []).filter(
      (r) =>
        (r.patientId === umr || r.patientUmr === umr || r.umrNo === umr) &&
        (!stayScope || receiptBelongsToEvent(r, stayScope)),
    );
    const labHighlights = [];
    const radiologyHighlights = [];

    patientReceipts.forEach((r) => {
      (r.items || []).forEach((item) => {
        if (isRadiologyItem(item)) {
          // Discharge AI gets IMPRESSION only — never full technique/findings dump.
          const impression = String(item.impression || "").trim();
          if (impression) {
            radiologyHighlights.push(
              `${item.name || "Imaging"}: ${impression}`,
            );
          }
        } else {
          const params = Array.isArray(item.parameters) ? item.parameters : [];
          if (params.length > 0) {
            params.forEach((p) => {
              if (p.isAbnormal || p.result) {
                labHighlights.push(
                  `${p.name}: ${p.result} ${p.units || ""} (Ref: ${typeof p.normal_range === "string" ? p.normal_range : "—"})${p.isAbnormal ? " [ABNORMAL]" : ""}`,
                );
              }
            });
          } else if (item.impression || item.textReport) {
            labHighlights.push(
              `${item.name || "Lab Investigation"}: ${item.impression || item.textReport}`,
            );
          }
        }
      });
    });

    const outsideReportLines = (Array.isArray(outsideReports) ? outsideReports : [])
      .map((row) => String(row || "").trim())
      .filter(Boolean)
      .slice(0, 40);

    const prompt = `You are a chief clinical scribe at an Indian hospital.
Analyze the following inpatient hospitalization record for the patient, ${patient.age || ""} y/o ${patient.gender || ""}.
Admitted on: ${patient.admissionDate || "N/A"}.

CLINICAL STAY DATA:
- Reason for Admission / Provisional Diagnosis: ${provisionalDiagnosis || "Not recorded"}
- Past medical history (recorded): ${pastMedicalHistory || "Not recorded"}
- Emergency / Casualty note: ${emergencyNotes || "None documented"}
- Emergency evaluation facts (MLC, medical officer, examination, vitals on arrival, ER investigations): ${erTriageDetails || "None recorded"}
- Medicines given in ER: ${casualtyTreatmentStr || "None recorded"}
- Operative / Surgical / OT Notes: ${typeof otNotes === "string" ? otNotes : JSON.stringify(otNotes) || "None"}
- Doctor Daily Progress Notes:
${doctorNotes || "No notes"}
- Nurse Care Notes:
${nurseNotes || "No notes"}
- Key Lab Findings:
${keyLabLines(labHighlights) || "No lab results available here (do not state that results were normal)"}
- Radiology & Imaging Studies:
${radiologyHighlights.join("\n") || "No imaging studies"}
- Outside reports the patient brought (already read from the PDFs; not billed here):
${outsideReportLines.join("\n") || "None"}

Use a recorded outside-report fact in Course in hospital when it changes the clinical picture. Do not invent a result that is not listed. Do not add an "Outside reports" heading; the document prints those tables separately.

TASK:
Generate an intelligent discharge summary payload in valid JSON.
Use this section order when the record contains the facts. Omit a section when there is nothing to say. Extra case-specific narrative may be added only between "Course in hospital" and "OT findings".
Required titles, in order:
- History of presenting complaints
- Emergency evaluation
- General / Physical examination
- Systemic examination
- Course in hospital
- OT findings
Do not repeat diagnosis, allergies, discharge medicines, diet, follow-up, or urgent-care warning signs inside summarySections; those are stored in the other JSON fields.
Never return a section whose content is empty, "None", "Not documented", or only a label with no fact. Omit that heading. The doctor adds an empty heading only when they want one.

EMERGENCY EVALUATION SECTION:
- There is no separate formatted Emergency evaluation block. The only place for ER care is one summarySections item titled exactly "Emergency evaluation".
- Include that section whenever any ER fact above is not "None". Omit it only when every ER fact is none.
- Its content must carry every recorded ER fact, each on its own "- " line, and nothing that belongs in another section. Use these labels when that fact exists:
  - ER note: …
  - MLC No: …
  - Medical officer: …
  - Consciousness: …
  - GCS: …
  - Pupils: …
  - Vitals on arrival: …
  - Investigations in ER: …
  - Medicines given in ER: …
- Do not drop a recorded fact. Do not invent a value that is not in the stay data. Do not put these lines under History or Course in hospital.
- Do not create a "Condition on admission" section. Arrival vitals are the "Vitals on arrival" line inside Emergency evaluation.

READABLE CONTENT FORMAT (required):
- Prefer short lines and bullet points over long paragraphs.
- Put each distinct clinical point on its own line starting with "- ".
- Keep each line concise. Separate lines with \\n.
- Do NOT write walls of continuous prose in summarySections.content, dischargeInstructions, or followUpPlan.
- dischargeCondition is one of: Stable, Improved, Recovering, Critical, Palliative, Discharge at Request, Referred to Higher Center, LAMA, Death. Use Discharge at Request, Referred to Higher Center or LAMA only when the record says so.
- If condition is LAMA or Death, set dischargeCondition accordingly and include "counselling" remarks as short bullets.

PAST MEDICAL HISTORY:
- Put earlier illnesses, long-term conditions, previous surgery and regular medicines in "pastMedicalHistory" only, one per "- " line. Use "" when none is recorded.
- Never put them under History of presenting complaints.
${additionsOnly}
Return strictly valid JSON:
{
  "finalDiagnosis": "Confirmed clinical diagnosis at discharge",
  "pastMedicalHistory": "- Type 2 diabetes mellitus, 5 years",
  "dischargeCondition": "Stable",
  "dischargeDestination": "Home",
  "summarySections": [
    {
      "id": "history",
      "title": "History of presenting complaints",
      "content": "- Onset and duration\\n- Progression\\n- Reason for admission"
    },
    {
      "id": "emergency",
      "title": "Emergency evaluation",
      "content": "- ER note: …\\n- MLC No: …\\n- Consciousness: …\\n- GCS: …\\n- Pupils: …\\n- Vitals on arrival: …\\n- Investigations in ER: …\\n- Medicines given in ER: …"
    },
    {
      "id": "course",
      "title": "Course in hospital",
      "content": "- Day 1: …\\n- Treatment response\\n- Recovery milestones"
    },
    {
      "id": "ot",
      "title": "OT findings",
      "content": "- Operative findings (only when a procedure was done)"
    }
  ],
  "dischargeInstructions": "- Diet\\n- Activity\\n- Wound care\\n- Medication advice",
  "followUpPlan": "- Review in OPD after X days\\n- Bring reports",
  "counselling": ""
}`;

    const messages = [{ role: "user", content: prompt }];
    const aiOptions = {
      geminiModel: PARSE_NOTE_MODEL,
      openAiModel: OPENAI_MODEL,
      timeoutMs: Math.min(PARSE_NOTE_TIMEOUT_MS, 45000),
      maxTokens: 4096,
      responseJson: true,
    };
    const completionText = (completion) =>
      completion?.data?.choices?.[0]?.message?.content ||
      completion?.choices?.[0]?.message?.content ||
      completion?.content ||
      "";
    const parseCompletion = (completion) => {
      const rawContent = completionText(completion);
      if (!rawContent) {
        throw new Error("Empty response received from AI model");
      }
      return parseFollowUpDeltaJson(rawContent);
    };

    let parsed;
    try {
      parsed = parseCompletion(
        await aiCompletionWithFallback(messages, aiOptions),
      );
    } catch (firstError) {
      // Gemini can answer with unusable JSON without throwing. The shared
      // helper already switches when Gemini itself errors. This second call
      // runs only when that result still cannot be used, and only then is an
      // error returned to the doctor.
      const bothProvidersFailed = Boolean(
        firstError?.details?.gemini && firstError?.details?.openai,
      );
      if (bothProvidersFailed) throw firstError;
      console.warn(
        "[synthesize-case] first model output unusable, trying backup model:",
        firstError?.message || firstError,
      );
      try {
        parsed = parseCompletion(
          await callOpenAiFallback(messages, {
            model: OPENAI_MODEL,
            timeoutMs: aiOptions.timeoutMs,
            maxTokens: aiOptions.maxTokens,
            responseJson: true,
          }),
        );
      } catch (backupError) {
        console.error(
          "[synthesize-case] backup model also failed:",
          backupError?.message || backupError,
        );
        throw backupError;
      }
    }
    if (Array.isArray(parsed?.summarySections)) {
      parsed.summarySections = parsed.summarySections.filter(
        (section) => !isEmptyGeneratedSection(section?.content),
      );
    }
    return res.json(parsed);
  } catch (err) {
    console.error("Error in /synthesize-case:", err);
    return res
      .status(500)
      .json({ error: "Failed to synthesize case", details: err.message });
  }
});

/**
 * POST /api/discharge-ai/review-followup/reply-stream
 * Live plain-text token stream for discharge confirmation.
 */
router.post("/review-followup/reply-stream", async (req, res) => {
  const { instruction } = req.body || {};

  if (!instruction || typeof instruction !== "string" || !instruction.trim()) {
    res.status(400).end("instruction is required");
    return;
  }

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");

  if (isGreetingOnly(instruction)) {
    res.write("Hello Doctor. Ready for discharge instructions.");
    res.end();
    return;
  }

  try {
    const upstream = await openaiApi.post(
      "/chat/completions",
      {
        model: OPENAI_MODEL,
        stream: true,
        reasoning_effort: "none",
        temperature: 0.2,
        max_completion_tokens: REVIEW_FOLLOWUP_REPLY_MAX_TOKENS,
        messages: [
          {
            role: "system",
            content:
              "You are a concise medical voice assistant for an Indian hospital discharge desk. Reply in ONE short, natural spoken sentence confirming the discharge order or instruction.",
          },
          {
            role: "user",
            content: `INSTRUCTION:\n${instruction}\n\nReply with ONE short spoken sentence confirming the discharge action.`,
          },
        ],
      },
      { responseType: "stream", timeout: 20000 },
    );

    let ended = false;
    const safeEnd = () => {
      if (!ended) {
        ended = true;
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    };

    upstream.data.on("data", (chunk) => {
      const lines = chunk
        .toString("utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        if (line === "data: [DONE]") {
          safeEnd();
          return;
        }
        if (!line.startsWith("data: ")) continue;
        try {
          const payload = JSON.parse(line.slice(6));
          const deltaText = payload.choices?.[0]?.delta?.content;
          if (deltaText) res.write(deltaText);
        } catch {
          /* ignore */
        }
      }
    });

    upstream.data.on("end", safeEnd);
    upstream.data.on("error", () => safeEnd());
    req.on("close", () => {
      try {
        upstream.data.destroy();
      } catch {
        /* ignore */
      }
      safeEnd();
    });
  } catch (err) {
    console.warn(
      "Discharge AI reply stream upstream error:",
      err?.message || err,
    );
    res.write("Got it — updating discharge plan.");
    res.end();
  }
});

module.exports = router;
