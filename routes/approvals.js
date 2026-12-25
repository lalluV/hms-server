/**
 * Papers waiting for a doctor's signature: discharge summaries, ERA forms, and
 * lab, X-ray and heart reports. A doctor sees their own from every branch.
 */
const express = require("express");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { acrossBranches, getTenantScope } = require("../utils/tenantContext");
const { handle, refuse } = require("../utils/routeHelpers");
const { safeHtml } = require("../utils/safeHtml");
const { findDoctor, isConsultantOf, isId, mark, samePerson, signedIn } = require("../utils/signers");
const { isWaiting: isEraWaiting } = require("../utils/eraSign");
const { approvalSettings, asSigner, isReady, isWaitingAnywhere, SECTIONS } = require("../utils/reportApproval");
const { chooseSigner, isAdmin, isSender, moveSummary, request, signRefusal, stayFor } = require("../utils/dischargeSign");
const { tellDoctor } = require("../utils/approvalMessage");
const { recordActivity } = require("../middleware/activityLogger");
const { hydrateReceipts } = require("../utils/hydrateDiagnosticParameters");

const router = express.Router();
applyTenantEntitlements(router, { moduleKey: "core" });

const SECTION_NAMES = { lab: "Lab report", radiology: "X-ray or scan report", cardiology: "Heart report" };
const LAB = ["LabTechnician", "RadiologyTechnician", "Phlebotomist"];
const CLINICAL = ["Doctor", "MO", "Nurse"];
const LIMIT = 100;
const NOW_CHANGED = "This paper was changed a moment ago. Open it again to see the latest.";

const branchName = (branchId) => {
  const branches = getTenantScope()?.branches || [];
  if (branches.length < 2) return "";
  return branches.find((b) => (branchId ? String(b._id) === String(branchId) : b.isDefault))?.name || "";
};
const refsOf = (person) => [person.staffId, person.id, person.userId].filter(Boolean);
const need = (person, roles) => {
  if (!isAdmin(person) && !roles.includes(person.type)) throw refuse(403, "Your role does not allow this.");
};

/* ------------------------------------------------------------- the box */

async function waitingSummaries(req, me) {
  const rows = await req.tenantDb.model("DischargeSummary").find({
    hospitalId: req.hospitalId, dischargeSummaryStatus: "pending_approval", "dischargeSummaryMeta.assignedTo.staffId": me.staffId,
  }).select("UMRNo admissionId ipNumber branchId dischargeSummaryMeta updatedAt").sort({ updatedAt: -1 }).limit(LIMIT).lean();
  if (!rows.length) return [];
  const stays = await req.tenantDb.model("IPAdmission").find({ hospitalId: req.hospitalId, _id: { $in: rows.map((r) => r.admissionId).filter(Boolean) } }).select("patientName branchId").lean();
  const byId = new Map(stays.map((s) => [String(s._id), s]));
  return rows.filter((r) => r.admissionId).map((r) => ({
    kind: "discharge", id: String(r.admissionId), title: "Discharge summary", patientName: byId.get(String(r.admissionId))?.patientName || "",
    UMRNo: r.UMRNo, from: r.dischargeSummaryMeta?.sentBy?.name || "", note: r.dischargeSummaryMeta?.assignedTo?.reason || "",
    at: r.dischargeSummaryMeta?.sentAt || r.updatedAt, branch: branchName(byId.get(String(r.admissionId))?.branchId),
  }));
}

async function waitingEra(req, me) {
  const refs = refsOf(me);
  const mine = me.type === "Doctor"
    ? [{ doctorId: { $in: refs } }, { medicalOfficerId: { $in: refs }, "eraSign.officer": null }]
    : [{ medicalOfficerId: { $in: refs }, "eraSign.officer": null }];
  const rows = await req.tenantDb.model("IPAdmission").find({ hospitalId: req.hospitalId, eraWaiting: true, $or: mine })
    .select("patientName UMRNo branchId eraSign admissionDate").sort({ createdAt: -1 }).limit(LIMIT).lean();
  return rows.map((r) => ({
    kind: "era", id: String(r._id), title: "ERA form", patientName: r.patientName || "", UMRNo: r.UMRNo,
    from: (r.eraSign?.updatedBy || r.eraSign?.officer || r.eraSign?.enteredBy)?.name || "", note: "", at: r.eraSign?.changedAt, branch: branchName(r.branchId),
  }));
}

async function waitingReports(req, me) {
  if (me.type !== "Doctor") return [];
  const { on } = await approvalSettings(req.hospitalId);
  const sections = SECTIONS.filter((s) => on[s]);
  if (!sections.length) return [];
  const rows = await req.tenantDb.model("DiagnosticsReceipt").find({ hospitalId: req.hospitalId, approvalWaiting: true, cancelledAt: null })
    .select("patientName patientId receiptId branchId approvals items.name items.deptname updatedAt").sort({ updatedAt: -1 }).limit(LIMIT).lean();
  return rows.flatMap((r) => sections.filter((s) => {
    const a = r.approvals?.[s];
    return a?.needed && a.ready && !a.at && (!a.doctor || samePerson(me, a.doctor));
  }).map((s) => ({
    kind: s, id: String(r._id), title: SECTION_NAMES[s], patientName: r.patientName || "", UMRNo: r.patientId || "",
    from: r.approvals[s].sentBy?.name || "", note: r.receiptId, at: r.approvals[s].sentAt, branch: branchName(r.branchId),
  })));
}

/** A paper that came back to the person who sent it. */
async function returnedToMe(req, me) {
  const rows = await req.tenantDb.model("DischargeSummary").find({
    hospitalId: req.hospitalId, dischargeSummaryStatus: "changes_requested", "dischargeSummaryMeta.sentBy.staffId": me.staffId,
  }).select("UMRNo admissionId dischargeSummaryMeta updatedAt").sort({ updatedAt: -1 }).limit(20).lean();
  const stays = rows.length ? await req.tenantDb.model("IPAdmission").find({ hospitalId: req.hospitalId, _id: { $in: rows.map((r) => r.admissionId).filter(Boolean) } }).select("patientName").lean() : [];
  return rows.map((r) => ({
    kind: "discharge", id: String(r.admissionId), title: "Discharge summary", UMRNo: r.UMRNo, patientName: stays.find((s) => String(s._id) === String(r.admissionId))?.patientName || "",
    from: r.dischargeSummaryMeta?.returnedBy?.name || "", note: r.dischargeSummaryMeta?.revisionNotes || "", at: r.updatedAt,
  }));
}

router.get("/", handle("The waiting papers could not be loaded.", async (req, res) => {
  const me = await signedIn(req);
  if (!["Doctor", "MO"].includes(me.type)) return res.json({ waiting: [], returned: [] });
  const [groups, returned] = await acrossBranches(() => Promise.all([
    Promise.all([waitingSummaries(req, me), waitingEra(req, me), waitingReports(req, me)]),
    returnedToMe(req, me),
  ]));
  const waiting = groups.flat().sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
  res.json({ waiting, returned });
}));

/* ------------------------------------------------------------ one paper */

const KINDS = {
  discharge: {
    async load(req, id) {
      const Model = req.tenantDb.model("DischargeSummary");
      const doc = isId(id) && (await Model.findOne({ admissionId: id, hospitalId: req.hospitalId }).sort({ updatedAt: -1 }).lean());
      if (!doc) throw refuse(404, "This paper was not found.");
      const stay = await stayFor(req.tenantDb, req.hospitalId, { admissionId: id, umrNo: doc.UMRNo });
      return { Model, doc, stay, status: doc.dischargeSummaryMeta?.status || doc.dischargeSummaryStatus, meta: doc.dischargeSummaryMeta || {} };
    },
    seen: (p) => new Date(p.doc.updatedAt).toISOString(),
    state(p, me, requestId) {
      if (p.status === "approved") return { state: "signed", message: `This discharge summary is already signed by ${p.meta.approvedBy?.name || "a doctor"}.` };
      if (p.status === "changes_requested") return { state: "returned", message: `${p.meta.returnedBy?.name || "The doctor"} sent it back for changes.` };
      if (p.status !== "pending_approval") return { state: "taken_back", message: "This discharge summary was taken back and is being changed. You will get it again." };
      const no = signRefusal(me, p.stay, p.meta, p.status);
      if (no) return { state: "elsewhere", message: `This discharge summary was sent to ${p.meta.assignedTo?.name || "another doctor"}.`, canTakeBack: isSender(me, p.meta) || isAdmin(me) };
      // An old link still opens the latest one when it is this doctor's to sign.
      return { state: "waiting", message: requestId && requestId !== p.meta.requestId ? "It was changed after the message was sent. This is the latest." : "", canApprove: true, canSendBack: true, canSendTo: true };
    },
    async paper(req, p) {
      const patient = await req.tenantDb.model("Patient").findOne({ UMRNo: p.doc.UMRNo, hospitalId: req.hospitalId }).select("name age gender UMRNo phone").lean();
      const { summary, ...rest } = p.doc;
      return {
        patient, branchId: p.stay.branchId || null, consultantDoctor: p.stay.consultantDoctor || "", doctorId: p.stay.doctorId || "", meta: p.meta, html: safeHtml(summary || ""),
        ...Object.fromEntries(["ipNumber", "admissionDate", "dischargeDate", "dischargeTime", "dischargeCondition"].map((k) => [k, rest[k] || ""])),
      };
    },
  },
  era: {
    async load(req, id) {
      const Model = req.tenantDb.model("IPAdmission");
      const doc = isId(id) && (await Model.findOne({ _id: id, hospitalId: req.hospitalId }).lean());
      if (!doc) throw refuse(404, "This paper was not found.");
      return { Model, doc, sign: doc.eraSign };
    },
    seen: (p) => p.sign?.changedAt || "",
    state(p, me) {
      const own = isConsultantOf(me, p.doc);
      const sign = p.sign || {};
      const mine = own ? !sign.consultant : ["Doctor", "MO"].includes(me.type) && !sign.officer && !sign.consultant;
      if (mine && (isEraWaiting(sign, p.doc) || !p.sign)) return { state: "waiting", message: "", canApprove: true };
      if (isEraWaiting(sign, p.doc) && sign.officer) return { state: "elsewhere", message: `This ERA form is waiting for ${p.doc.consultantDoctor || "the consultant"}.` };
      if (sign.consultant || sign.officer) return { state: "signed", message: `This ERA form is signed by ${(sign.consultant || sign.officer).name}.` };
      return { state: "elsewhere", message: "This ERA form is waiting for a doctor." };
    },
    async paper(req, p) {
      const patient = await req.tenantDb.model("Patient").findOne({ _id: p.doc.patientId, hospitalId: req.hospitalId }).lean();
      return { patient, admission: p.doc, branchId: p.doc.branchId || null };
    },
  },
};

const reportKind = (section) => ({
  async load(req, id) {
    const Model = req.tenantDb.model("DiagnosticsReceipt");
    const doc = isId(id) && (await Model.findOne({ _id: id, hospitalId: req.hospitalId }).lean());
    if (!doc) throw refuse(404, "This paper was not found.");
    const { on } = await approvalSettings(req.hospitalId);
    return { Model, doc, on: on[section], a: doc.approvals?.[section] || {} };
  },
  seen: (p) => (p.a.sentAt ? new Date(p.a.sentAt).toISOString() : ""),
  state(p, me) {
    if (p.doc.cancelledAt) return { state: "taken_back", message: "This bill was cancelled." };
    if (p.a.at) return { state: "signed", message: `This report is already approved by ${p.a.by?.name || "a doctor"}.` };
    if (!p.on || !p.a.needed) return { state: "signed", message: "This report does not need approval." };
    if (p.a.returned) return { state: "returned", message: `${p.a.returned.by} sent it back: ${p.a.returned.note}` };
    if (!isReady(p.doc.items, section)) return { state: "taken_back", message: "This report is not finished yet." };
    if (me.type !== "Doctor" || (p.a.doctor && !samePerson(me, p.a.doctor))) {
      return { state: "elsewhere", message: `This report is waiting for ${p.a.doctor?.name || "a doctor"}.` };
    }
    return { state: "waiting", message: "", canApprove: true, canSendBack: true, canSendTo: true };
  },
  async paper(req, p) {
    const [receipt] = await hydrateReceipts(req.tenantDb.model("Parameter"), req.hospitalId, [p.doc]);
    // Money is not part of a report.
    for (const key of ["totalAmount", "discount", "advanceAmount", "payments", "paymentSplit", "paymentType", "refundAmount"]) delete receipt[key];
    const patient = await req.tenantDb.model("Patient").findOne({ UMRNo: String(p.doc.patientId || ""), hospitalId: req.hospitalId }).select("name age gender UMRNo phone").lean();
    return { patient, receipt, section, branchId: p.doc.branchId || null };
  },
});
for (const section of SECTIONS) KINDS[section] = reportKind(section);

async function open(req) {
  const kind = Object.hasOwn(KINDS, req.params.kind) ? KINDS[req.params.kind] : null;
  if (!kind) throw refuse(404, "This paper was not found.");
  const me = await signedIn(req);
  need(me, SECTIONS.includes(req.params.kind) ? [...CLINICAL, ...LAB] : CLINICAL);
  return { kind, me, paper: await kind.load(req, req.params.id) };
}

router.get("/:kind/:id", handle("This paper could not be opened.", async (req, res) => {
  const body = await acrossBranches(async () => {
    const { kind, me, paper } = await open(req);
    const state = kind.state(paper, me, String(req.query.r || ""));
    return { kind: req.params.kind, ...state, seen: kind.seen(paper), me: { staffId: me.staffId, name: me.name }, paper: await kind.paper(req, paper) };
  });
  res.json(body);
}));

/* ------------------------------------------------------------- actions */

/** Saves only onto the version that was read, so two people cannot sign over each other. */
async function save(paper, set) {
  const done = await paper.Model.findOneAndUpdate({ _id: paper.doc._id, updatedAt: paper.doc.updatedAt }, { $set: set }, { new: true }).lean();
  if (!done) throw refuse(409, NOW_CHANGED, { code: "PAPER_CHANGED" });
  return done;
}
const checkSeen = (req, kind, paper) => {
  if (req.body?.seen !== undefined && String(req.body.seen) !== kind.seen(paper)) throw refuse(409, NOW_CHANGED, { code: "PAPER_CHANGED" });
};
const areaOf = (kind) => ({ discharge: "Discharge summary", era: "ERA form" })[kind] || "Lab report";
const action = (what, fn) => handle(what, async (req, res) => {
  const answer = await acrossBranches(async () => {
    const opened = await open(req);
    const { log, ...body } = await fn(req, opened);
    const { doc, stay } = opened.paper;
    await recordActivity(req, { area: areaOf(req.params.kind), doc: stay?.patientName ? { ...doc, patientName: stay.patientName } : doc, ...log });
    return body;
  });
  res.json({ success: true, ...answer });
});

async function moveTo(req, { me, paper }, to, more = {}) {
  const { meta, doctor } = await moveSummary({
    db: req.tenantDb, hospitalId: req.hospitalId, person: me, stay: paper.stay, existing: paper.doc, from: paper.status, to, ...more,
  });
  const doc = await save(paper, { dischargeSummaryStatus: to, dischargeSummaryMeta: meta });
  return { doc, doctor, body: { status: to, meta: doc.dischargeSummaryMeta, updatedAt: doc.updatedAt } };
}

router.post("/:kind/:id/approve", action("It was not signed.", async (req, opened) => {
  const { kind, me, paper } = opened;
  checkSeen(req, kind, paper);
  const state = kind.state(paper, me);
  if (!state.canApprove) throw refuse(state.state === "signed" ? 409 : 403, state.message || "You cannot sign this paper.");
  if (req.params.kind === "discharge") {
    const { body } = await moveTo(req, opened, "approved");
    return { ...body, log: { action: "Approved and signed" } };
  }
  if (req.params.kind === "era") {
    const own = isConsultantOf(me, paper.doc);
    const eraSign = { ...(paper.sign || {}), [own ? "consultant" : "officer"]: mark(me) };
    eraSign.changedAt ||= new Date().toISOString();
    const doc = await save(paper, { eraSign, eraWaiting: isEraWaiting(eraSign, paper.doc) || null });
    return { eraSign: doc.eraSign, log: { action: "Signed" } };
  }
  const at = new Date();
  const approvals = { ...paper.doc.approvals, [req.params.kind]: { ...paper.a, ready: true, returned: null, by: mark(me, at.toISOString()), at } };
  const doc = await save(paper, { approvals, approvalWaiting: isWaitingAnywhere(approvals) || null });
  return { approvals: doc.approvals, log: { action: "Report approved", detail: paper.doc.receiptId } };
}));

router.post("/:kind/:id/send-back", action("It was not sent back.", async (req, opened) => {
  const { kind, me, paper } = opened;
  const note = String(req.body?.note || "").trim().slice(0, 1000);
  if (!note) throw refuse(400, "Write what has to be changed.");
  const state = kind.state(paper, me);
  if (!state.canSendBack) throw refuse(403, state.message || "This paper cannot be sent back.");
  if (req.params.kind === "discharge") {
    const { body } = await moveTo(req, opened, "changes_requested", { sent: { revisionNotes: note } });
    return { ...body, log: { action: "Sent back for changes", detail: note } };
  }
  const approvals = { ...paper.doc.approvals, [req.params.kind]: { ...paper.a, ready: false, returned: { by: me.name, note, at: new Date() } } };
  const doc = await save(paper, { approvals, approvalWaiting: isWaitingAnywhere(approvals) || null });
  return { approvals: doc.approvals, log: { action: "Sent back for changes", detail: note } };
}));

/** To the doctor who signs. The earlier doctor no longer sees it. */
router.post("/:kind/:id/send-to", action("It was not sent.", async (req, opened) => {
  const { me, paper } = opened;
  const { doctorId, reason } = req.body || {};
  if (req.params.kind === "era") throw refuse(400, "An ERA form is signed by the patient's own doctor.");
  if (req.params.kind === "discharge") {
    need(me, ["Doctor", "MO"]);
    if (paper.status !== "pending_approval") throw refuse(409, "This summary is not waiting for a signature.");
    if (!isSender(me, paper.meta) && !isAdmin(me) && signRefusal(me, paper.stay, paper.meta, paper.status)) throw refuse(403, `Only ${paper.meta.sentBy?.name || "the sender"} or ${paper.meta.assignedTo?.name || "the doctor"} can send it to someone else.`);
    // Who prepared and sent it stays the same when the doctor passes it on.
    const { doctor, assignedTo } = await chooseSigner(req.tenantDb, req.hospitalId, paper.stay, { doctorId, reason });
    const meta = { ...paper.meta, ...request(assignedTo) };
    const doc = await save(paper, { dischargeSummaryMeta: meta });
    const told = await tellDoctor({ db: req.tenantDb, hospitalId: req.hospitalId, doctor, kind: "discharge", id: req.params.id, requestId: meta.requestId });
    return { status: "pending_approval", meta: doc.dischargeSummaryMeta, updatedAt: doc.updatedAt, told, log: { action: `Sent to ${assignedTo.name}`, detail: assignedTo.reason } };
  }
  need(me, ["Doctor", "MO", ...LAB]);
  if (!paper.on) throw refuse(400, "Approval is not switched on for this report.");
  if (paper.a.at) throw refuse(409, "This report is already approved.");
  const doctor = doctorId ? await findDoctor(req.tenantDb, req.hospitalId, { id: doctorId }) : null;
  if (doctorId && !doctor) throw refuse(400, "This doctor is not available. Choose another doctor.");
  const approvals = {
    ...paper.doc.approvals,
    [req.params.kind]: { ...paper.a, needed: true, ready: isReady(paper.doc.items, req.params.kind), returned: null, doctor: doctor ? asSigner(doctor) : paper.a.doctor || null, sentBy: paper.a.sentBy || mark(me), sentAt: paper.a.sentAt || new Date() },
  };
  const doc = await save(paper, { approvals, approvalWaiting: isWaitingAnywhere(approvals) || null });
  const to = doc.approvals[req.params.kind].doctor?.name;
  return { approvals: doc.approvals, log: { action: to ? `Sent to ${to}` : "Sent for approval", detail: paper.doc.receiptId } };
}));

router.post("/:kind/:id/take-back", action("It was not taken back.", async (req, opened) => {
  if (req.params.kind !== "discharge") throw refuse(400, "Change the report to take it back.");
  if (opened.paper.status !== "pending_approval") throw refuse(409, KINDS.discharge.state(opened.paper, opened.me).message || "This summary is not waiting for a signature.");
  const { body } = await moveTo(req, opened, "draft");
  return { ...body, log: { action: "Taken back" } };
}));

module.exports = router;
