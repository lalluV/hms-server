/** Preparing, sending, signing and revising a discharge summary. */
const crypto = require("crypto");
const { DUTY, findDoctor, isConsultantOf, mark, personOf, samePerson, bare } = require("./signers");
const { refuse } = require("./routeHelpers");

/** Set here only; whatever a screen sends for these is dropped. */
const OWN = ["preparedBy", "approvedBy", "assignedTo", "assignedConsultant", "sentBy", "sentAt", "requestId", "returnedBy", "revisionNotes"];

/** The patient's stay, or the patient for records from before stays. */
async function stayFor(db, hospitalId, { admissionId, umrNo }) {
  const fields = "doctorId consultantDoctor patientName name UMRNo ipNumber branchId";
  return (
    (admissionId && (await db.model("IPAdmission").findOne({ _id: admissionId, hospitalId }).select(fields).lean())) ||
    (await db.model("Patient").findOne({ UMRNo: umrNo, hospitalId }).select(fields).lean()) ||
    {}
  );
}

const isAdmin = (person) => ["SuperAdmin", "Admin"].includes(person.type);
const isSender = (person, meta) => samePerson(person, meta?.sentBy);
/** Why this person cannot sign, or "". */
function signRefusal(person, stay, meta, status) {
  if (person.type !== "Doctor") return "Only a doctor can sign a discharge summary.";
  if (isConsultantOf(person, stay)) return "";
  if (status === "pending_approval" && meta?.assignedTo) {
    return samePerson(person, meta.assignedTo) ? "" : `This summary was sent to ${meta.assignedTo.name}. Only they can sign it.`;
  }
  return DUTY.test(person.position) ? "Send this summary to the consultant, who signs it." : "";
}

/** The doctor it goes to: the one chosen, else the patient's own consultant. Another doctor needs a reason. */
async function chooseSigner(db, hospitalId, stay, { doctorId, reason }) {
  const own = await findDoctor(db, hospitalId, { id: stay.doctorId, name: stay.consultantDoctor });
  const doctor = doctorId ? await findDoctor(db, hospitalId, { id: doctorId }) : own;
  if (!doctor) throw refuse(400, doctorId ? "This doctor is not available. Choose another doctor." : "Choose the doctor who will sign.", { code: "CHOOSE_DOCTOR" });
  const why = String(reason || "").trim().slice(0, 120);
  const { staffId, id, name } = personOf(doctor);
  const other = Boolean(own ? String(own._id) !== staffId : bare(stay.consultantDoctor) && bare(stay.consultantDoctor) !== bare(name));
  if (other && !why) throw refuse(400, "Say why another doctor signs, for example: on leave.", { code: "REASON_NEEDED" });
  return { doctor, assignedTo: { staffId, id, name, ...(other ? { reason: why } : {}) } };
}

const request = (assignedTo) => ({ assignedTo, requestId: crypto.randomBytes(6).toString("hex"), sentAt: new Date().toISOString() });

function signedMeta(meta, person, stay) {
  const own = isConsultantOf(person, stay);
  const at = new Date().toISOString();
  return {
    ...meta, status: "approved", revisionNotes: null,
    approvedBy: {
      ...mark(person, at), userId: person.staffId, timestamp: at,
      qualification: person.staff?.qualification || "", regNo: person.staff?.licenseNumber || "",
      isCoveringDoctor: !own, forDoctor: own ? "" : stay.consultantDoctor || "",
    },
  };
}

/** The approval details after a move from one status to another; throws when it is not allowed. */
async function moveSummary({ db, hospitalId, person, stay, existing, sent = {}, from, to, choice = {} }) {
  const was = existing?.dischargeSummaryMeta || {};
  const meta = { ...sent };
  for (const key of OWN) delete meta[key];
  for (const key of OWN) if (was[key] !== undefined) meta[key] = was[key];
  meta.status = to;
  meta.assignedConsultant = stay.consultantDoctor || meta.assignedConsultant || "";
  if (to === "approved") {
    const no = signRefusal(person, stay, was, from);
    if (no) throw refuse(403, no);
    return { meta: signedMeta(meta, person, stay) };
  }
  if (to === "pending_approval") {
    const { doctor, assignedTo } = await chooseSigner(db, hospitalId, stay, choice);
    Object.assign(meta, request(assignedTo), { preparedBy: { ...mark(person), role: person.position || "", timestamp: new Date().toISOString() }, sentBy: mark(person), approvedBy: null, revisionNotes: null, returnedBy: null });
    return { meta, doctor };
  }
  if (to === "changes_requested") {
    const no = signRefusal(person, stay, was, from);
    if (no) throw refuse(403, no);
    const note = String(sent.revisionNotes || "").trim();
    if (!note) throw refuse(400, "Write what has to be changed.");
    return { meta: { ...meta, revisionNotes: note.slice(0, 1000), returnedBy: mark(person) } };
  }
  // Back to a draft: taken back by the sender, or revised after signing.
  if (from === "pending_approval" && !isSender(person, was) && !isAdmin(person) && signRefusal(person, stay, was, from)) {
    throw refuse(403, `Only ${was.sentBy?.name || "the person who sent it"} can take this back.`);
  }
  if (from === "approved" && !["Doctor", "MO"].includes(person.type) && !isAdmin(person)) {
    throw refuse(403, "Only a doctor can revise a signed summary.");
  }
  return { meta: { ...meta, approvedBy: null, assignedTo: null, requestId: null } };
}

module.exports = { chooseSigner, isAdmin, isSender, moveSummary, request, signRefusal, signedMeta, stayFor };
