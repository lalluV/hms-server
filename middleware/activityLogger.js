const { AsyncResource } = require("async_hooks");
const mongoose = require("mongoose");
const { getActor } = require("./rolePermissions");
const { TtlCache } = require("../utils/ttlCache");
const { diffRecords, compactChanges, mergeChanges } = require("../utils/activityDiff");
const { resolveAdmissionId } = require("../utils/summaryAdmission");

const MERGE_WINDOW_MS = 30 * 60 * 1000;
const nameCache = new TtlCache({ ttlMs: 5 * 60 * 1000, maxEntries: 5000 });
const isId = (value) => mongoose.Types.ObjectId.isValid(String(value || ""));

/** Find by Mongo id, else by the record's own number (UMR, IP no…). */
const byId = (altKey) => (m) => {
  const id = decodeURIComponent(m[1]);
  const or = [];
  if (isId(id)) or.push({ _id: id });
  if (altKey) or.push({ [altKey]: id });
  return or.length ? { $or: or } : null;
};
/** Same stay the summary route itself will pick. */
const byUmr = async (m, req) => {
  const umrNo = decodeURIComponent(m[1]);
  const admissionId = await resolveAdmissionId(req.tenantDb.model("IPAdmission"), {
    umrNo,
    hospitalId: req.hospitalId,
    admissionId: String(req.body?.admissionId || req.query?.admissionId || "").trim(),
  });
  return { UMRNo: umrNo, ...(admissionId ? { admissionId } : {}) };
};

const hasLabResult = (changes) =>
  changes.some((c) => /(Result|Text Report|Culture Report|Impression|file)/i.test(c.field));

const pickFields = (doc, only) =>
  !doc || !only ? doc : Object.fromEntries(only.map((key) => [key, doc[key]]));

/** A deleted record is named by its number and amount, not copied. */
const deletedDetail = (doc) =>
  [
    doc.receiptId || doc.certificateNumber || doc.prescriptionId || doc.ipNumber,
    doc.advanceAmount ?? doc.totalAmount ?? doc.totalClaimAmount
      ? `Amount ${doc.advanceAmount ?? doc.totalAmount ?? doc.totalClaimAmount}`
      : "",
  ]
    .filter(Boolean)
    .join(", ");

const SUMMARY_STATUS = {
  pending_approval: "Submitted for approval",
  approved: "Approved and signed",
  changes_requested: "Sent back for changes",
  draft: "Reopened for editing",
};
const statusOf = (doc) =>
  doc?.dischargeSummaryMeta?.status || doc?.dischargeSummaryStatus || "";

const created = (body, ...keys) => {
  for (const key of keys) if (body?.[key]?._id) return body[key];
  return body?._id ? body : null;
};

const BILL_FIELDS = ["totalAmount", "discount", "advanceAmount", "refundAmount"];
const LAB_AMOUNT = /^(Total Amount|Discount|Refund Amount)$/;
const LAB_REPORT =
  /( › (Result|Text Report|Impression|Scanned report file|Report file)$)|( › Culture Report)|^Items › [^›]+$/;
/** Lab bill: amounts, and results or tests that were changed or removed. */
const labChange = (c) =>
  LAB_AMOUNT.test(c.field) || (Boolean(c.from) && LAB_REPORT.test(c.field));

/**
 * Only important actions are logged. New records, first-time results,
 * printing, appointments and other routine saves are not.
 * op: create | edit | delete | send | event
 * plain: say that it was edited, without listing what.
 * only: the record fields that count; a save that changes none is not logged.
 */
const RULES = [
  // Emergency assessment and inpatient record. Ward medicines are left out:
  // each medicine already keeps its own history of who gave or changed it.
  { method: "PUT", path: /^\/api\/ip-admissions\/([^/]+)\/era\/?$/, op: "edit", area: "ERA form", model: "IPAdmission", find: byId("ipNumber"), plain: true },
  { method: "POST", path: /^\/api\/ip-admissions\/([^/]+)\/discharge\/?$/, op: "edit", area: "Inpatient record", model: "IPAdmission", find: byId("ipNumber"), action: "Patient discharged", only: ["dischargeCondition", "finalBillAmount", "discount"] },
  { method: "PUT", path: /^\/api\/ip-admissions\/([^/]+)\/?$/, op: "edit", area: "Inpatient record", model: "IPAdmission", find: byId("ipNumber"), only: ["finalDiagnosis", "finalBillAmount", "discount"] },
  // Discharge summary
  { method: "POST", path: /^\/api\/discharge-draft\/([^/]+)\/?$/, op: "edit", area: "Discharge summary", model: "DischargeSummary", find: byUmr, status: true },
  { method: "DELETE", path: /^\/api\/discharge-draft\/([^/]+)\/?$/, op: "delete", area: "Discharge summary", model: "DischargeSummary", find: byUmr, action: "Draft reset" },
  { method: "POST", path: /^\/api\/discharge-draft\/([^/]+)\/send-whatsapp\/?$/, op: "send", area: "Discharge summary", model: "DischargeSummary", find: byUmr },
  // Lab and radiology
  { method: "PUT", path: /^\/api\/diagnostics-receipts\/([^/]+)\/?$/, op: "edit", area: "Lab bill", model: "DiagnosticsReceipt", find: byId(), only: ["items", "totalAmount", "discount", "refundAmount"], keep: labChange, areaFor: (c) => (hasLabResult(c) ? "Lab report" : "Lab bill") },
  { method: "DELETE", path: /^\/api\/diagnostics-receipts\/([^/]+)\/?$/, op: "delete", area: "Lab bill", model: "DiagnosticsReceipt", find: byId() },
  { method: "POST", path: /^\/api\/diagnostics-receipts\/([^/]+)\/send-whatsapp\/?$/, op: "send", area: "Lab report", model: "DiagnosticsReceipt", find: byId() },
  // Prescriptions
  { method: "PUT", path: /^\/api\/prescriptions\/([^/]+)\/?$/, op: "edit", area: "Prescription", model: "Prescription", find: byId("prescriptionId"), only: ["medicineData", "provisionalDiagnosis"] },
  { method: "DELETE", path: /^\/api\/prescriptions\/([^/]+)\/?$/, op: "delete", area: "Prescription", model: "Prescription", find: byId("prescriptionId") },
  // Certificates
  { method: "POST", path: /^\/api\/certificates\/?$/, op: "create", area: "Certificate", model: "Certificate", action: "Issued", pick: (b) => created(b, "data") },
  { method: "PUT", path: /^\/api\/certificates\/([^/]+)\/?$/, op: "edit", area: "Certificate", model: "Certificate", find: byId() },
  { method: "DELETE", path: /^\/api\/certificates\/([^/]+)\/?$/, op: "delete", area: "Certificate", model: "Certificate", find: byId() },
  // Patient details
  { method: "PUT", path: /^\/api\/patients\/([^/]+)\/?$/, op: "edit", area: "Patient details", model: "Patient", find: byId("UMRNo"), only: ["UMRNo", "name", "phone"] },
  { method: "DELETE", path: /^\/api\/patients\/([^/]+)\/?$/, op: "delete", area: "Patient details", model: "Patient", find: byId("UMRNo") },
  { method: "DELETE", path: /^\/api\/patients\/([^/]+)\/outside-reports\/[^/]+\/?$/, op: "event", area: "Outside report", model: "Patient", find: byId("UMRNo"), action: "Deleted" },
  // Services price list
  { method: "PUT", path: /^\/api\/nurse-desc\/([^/]+)\/?$/, op: "edit", area: "Service price", model: "NurseDesc", find: byId(), only: ["name", "rate"] },
  { method: "DELETE", path: /^\/api\/nurse-desc\/([^/]+)\/?$/, op: "delete", area: "Service price", model: "NurseDesc", find: byId() },
  // Bills: changed amounts and deletions
  ...[
    ["pharmacy-receipts", "Pharmacy bill", "PharmacyReceipt"],
    ["advance-receipts", "Advance receipt", "AdvanceReceipt"],
    ["consultations", "Consultation bill", "Consultation"],
    ["actions", "Service / procedure bill", "Action"],
  ].flatMap(([route, area, model]) => [
    { method: "PUT", path: new RegExp(`^/api/${route}/([^/]+)/?$`), op: "edit", area, model, find: byId(), only: BILL_FIELDS },
    { method: "DELETE", path: new RegExp(`^/api/${route}/([^/]+)/?$`), op: "delete", area, model, find: byId() },
  ]),
  // Cancelled bills and expenses, with the reason and the money given back
  ...[
    ["consultations", "Consultation bill", "Consultation"],
    ["actions", "Service / procedure bill", "Action"],
  ].map(([route, area, model]) => ({
    method: "POST", path: new RegExp(`^/api/${route}/([^/]+)/cancel/?$`), op: "event", area, model, find: byId("receiptId"), action: "Bill cancelled",
    detail: (req, bill, body) => [bill?.receiptId, body?.refund ? `₹${body.refund} given back` : "", req.body?.reason],
  })),
  { method: "PUT", path: /^\/api\/expenses\/([^/]+)\/?$/, op: "edit", area: "Expense", model: "Expense", find: byId("id"), only: ["amount", "category", "expenseDate", "paymentStatus", "paymentMethod"] },
  ...["POST", "DELETE"].map((method) => ({
    method, path: method === "POST" ? /^\/api\/expenses\/([^/]+)\/cancel\/?$/ : /^\/api\/expenses\/([^/]+)\/?$/, op: "event", area: "Expense", model: "Expense", find: byId("id"), action: "Expense cancelled",
    detail: (req, expense) => [expense?.voucherNo, expense?.category, expense?.amount ? `₹${expense.amount}` : "", req.body?.reason],
  })),
  {
    method: "POST", path: /^\/api\/adjustments\/?$/, op: "create", area: "Stock correction", model: "Adjustment", action: "Stock corrected", pick: (b) => created(b),
    detail: (req, doc) => [
      doc.reference,
      ...(doc.items || []).slice(0, 5).map((i) => `${i.name || i.description || i.item_code} ${i.type === "Deduction" ? "-" : "+"}${Math.abs(Number(i.quantities)) || 0}`),
      doc.items?.length > 5 ? `${doc.items.length - 5} more` : "",
    ],
  },
  { method: "DELETE", path: /^\/api\/adjustments\/([^/]+)\/?$/, op: "event", area: "Stock correction", model: "Adjustment", find: byId("id"), action: "Deleted" },
];

function matchRule(method, path) {
  for (const rule of RULES) {
    if (rule.method !== method) continue;
    const match = path.match(rule.path);
    if (match) return { rule, match };
  }
  return null;
}

async function resolveActor(req) {
  const actor = getActor(req);
  const id = String(actor.id || "");
  const key = `${req.hospitalId}:${id}`;
  let name = nameCache.get(key);
  if (name === undefined) {
    const staff = isId(id)
      ? await req.tenantDb.model("Staff").findById(id).select("name").lean()
      : null;
    name = staff?.name || req.adminUser?.name || actor.userId || "Unknown";
    nameCache.set(key, name);
  }
  return { id, name, role: actor.type || "" };
}

const umrOf = (doc) =>
  String(doc?.UMRNo || doc?.umrNo || doc?.patientUmr || doc?.patientUMR || "") ||
  (/^UMR/i.test(String(doc?.patientId || "")) ? String(doc.patientId) : "");

async function resolvePatient(req, doc, hint = {}) {
  let umr = hint.umr || umrOf(doc);
  let name = hint.name || doc?.patientName || (doc?.UMRNo && doc?.phone ? doc?.name : "") || "";
  if (!umr || !name) {
    const query = umr
      ? { UMRNo: umr }
      : isId(doc?.patientId)
        ? { _id: doc.patientId }
        : null;
    const patient = query
      ? await req.tenantDb
          .model("Patient")
          .findOne({ ...query, hospitalId: req.hospitalId })
          .select("UMRNo name")
          .lean()
      : null;
    umr = umr || patient?.UMRNo || "";
    name = name || patient?.name || "";
  }
  return { umr, patientName: name };
}

/** Add one row. Never throws: a logging fault must not break clinical work. */
async function recordActivity(req, entry) {
  try {
    const ActivityLog = req.tenantDb.model("ActivityLog");
    const actor = await resolveActor(req);
    const patient = await resolvePatient(req, entry.doc, entry.patient);
    const row = {
      hospitalId: req.hospitalId,
      actor,
      area: entry.area,
      action: entry.action,
      recordId: entry.recordId || String(entry.doc?._id || ""),
      ...patient,
      detail: String(entry.detail || "").slice(0, 120) || undefined,
      ...compactChanges(entry.changes, entry.moreChanges),
    };
    if (entry.merge && row.recordId) {
      const last = await ActivityLog.findOne({
        hospitalId: req.hospitalId,
        recordId: row.recordId,
      })
        .sort({ at: -1 })
        .lean();
      if (
        last &&
        last.area === row.area &&
        last.action === row.action &&
        last.actor?.id === actor.id &&
        Date.now() - new Date(last.at).getTime() < MERGE_WINDOW_MS
      ) {
        await ActivityLog.updateOne(
          { _id: last._id, hospitalId: req.hospitalId },
          {
            $set: {
              at: new Date(),
              changes: mergeChanges(last.changes, row.changes).slice(0, 20),
              moreChanges: Math.max(last.moreChanges || 0, row.moreChanges),
            },
            $inc: { saves: 1 },
          },
        );
        return;
      }
    }
    await ActivityLog.create(row);
  } catch (error) {
    console.error("activity log write failed:", error.message);
  }
}

const sentTo = (body, doc) => {
  const number = body?.destination || body?.data?.destination || doc?.phone;
  return number ? `Sent to ${number}` : "";
};

async function loadRecord(req, rule, match) {
  const query = await rule.find?.(match, req);
  if (!query) return null;
  return req.tenantDb
    .model(rule.model)
    .findOne({ ...query, hospitalId: req.hospitalId })
    .sort({ _id: -1 })
    .lean();
}

async function finishRule(req, { rule, match, before, body }) {
  if (rule.op === "create") {
    const doc = rule.pick?.(body);
    if (!doc) return;
    await recordActivity(req, { area: rule.area, action: rule.action || "Created", doc, ...(rule.detail ? { detail: rule.detail(req, doc).filter(Boolean).join(", ") } : {}) });
    return;
  }
  if (rule.op === "send") {
    await recordActivity(req, {
      area: rule.area,
      action: "Sent on WhatsApp",
      doc: before,
      patient: rule.area === "Discharge summary" ? { umr: decodeURIComponent(match[1]) } : {},
      detail: sentTo(body, before),
    });
    return;
  }
  if (rule.op === "event") {
    await recordActivity(req, {
      area: rule.area,
      action: rule.action,
      doc: before,
      detail: rule.detail
        ? rule.detail(req, before, body).filter(Boolean).join(", ")
        : String(req.body?.name || req.body?.title || req.body?.fileName || ""),
    });
    return;
  }
  if (rule.op === "delete") {
    if (!before) return;
    await recordActivity(req, {
      area: rule.area,
      action: rule.action || "Deleted",
      doc: before,
      detail: deletedDetail(before),
    });
    return;
  }

  const after = before?._id
    ? await req.tenantDb
        .model(rule.model)
        .findOne({ _id: before._id, hospitalId: req.hospitalId })
        .lean()
    : await loadRecord(req, rule, match);
  if (!after) return;
  const diff = diffRecords(pickFields(before, rule.only), pickFields(after, rule.only), {
    limit: 500,
  });
  const changes = rule.keep ? diff.changes.filter(rule.keep) : diff.changes;
  const from = statusOf(before);
  const to = statusOf(after);
  if (rule.status && from !== to && SUMMARY_STATUS[to] && !(to === "draft" && !from)) {
    await recordActivity(req, {
      area: rule.area,
      action: SUMMARY_STATUS[to],
      doc: after,
      changes,
    });
    return;
  }
  if (!changes.length && !rule.action) return;
  await recordActivity(req, {
    area: rule.areaFor ? rule.areaFor(changes) : rule.area,
    action: rule.action || (before ? "Edited" : "Created"),
    doc: after,
    changes: rule.plain ? [] : changes,
    merge: !rule.action && Boolean(before),
  });
}

/** Mounted after the tenant connection; only acts on the writes in RULES. */
async function activityLogger(req, res, next) {
  const found =
    req.method !== "GET" && req.tenantDb && req.hospitalId
      ? matchRule(req.method, `${req.baseUrl}${req.path}`)
      : null;
  if (!found) return next();

  const { rule, match } = found;
  let before = null;
  try {
    if (rule.find) before = await loadRecord(req, rule, match);
  } catch (error) {
    console.error("activity log read failed:", error.message);
  }
  let body;
  const json = res.json.bind(res);
  res.json = (payload) => {
    body = payload;
    return json(payload);
  };
  // Keep the tenant scope of this request for the queries after the response.
  res.on(
    "finish",
    AsyncResource.bind(() => {
      if (res.statusCode >= 400 || body?.alreadyDischarged) return;
      finishRule(req, { rule, match, before, body }).catch((error) =>
        console.error("activity log failed:", error.message),
      );
    }),
  );
  return next();
}

module.exports = { activityLogger, matchRule, recordActivity };
