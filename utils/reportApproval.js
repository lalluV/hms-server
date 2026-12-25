/**
 * Approval of lab, X-ray and heart reports. Each has its own switch in Settings,
 * all off at first: then the technician signs and nothing waits.
 * When on, a doctor approves. Kept on the bill as `approvals[section]`.
 */
const { sectionOf } = require("./reportDepartments");
const { isFullyReported } = require("./labResults");
const { findDoctor, mark, personOf } = require("./signers");

const SECTIONS = ["lab", "radiology", "cardiology"];
const SWITCH = { lab: "labApproval", radiology: "radiologyApproval", cardiology: "cardiologyApproval" };

const switchesOf = (hospital) => Object.fromEntries(SECTIONS.map((s) => [s, Boolean(hospital?.settings?.[SWITCH[s]])]));
async function approvalSettings(hospitalId) {
  const hospital = await require("../models/Hospital").findById(hospitalId)
    .select("settings.labApproval settings.radiologyApproval settings.cardiologyApproval settings.reportApprovers").lean();
  return { on: switchesOf(hospital), usual: hospital?.settings?.reportApprovers || {} };
}

/** The tests of one section; a package is split into its own tests. */
const itemsOf = (items, section) =>
  (items || []).flatMap((item) => {
    if (!item.includedTests?.length) return sectionOf(item.deptname) === section ? [item] : [];
    const tests = item.includedTests.filter((t) => sectionOf(t.deptname || item.deptname) === section);
    return tests.length ? [{ ...item, includedTests: tests, resultStatus: tests.every((t) => t.resultStatus === "completed") ? "completed" : "pending" }] : [];
  });
const isReady = (items, section) => isFullyReported(itemsOf(items, section));

const isAwaiting = (receipt, section, on) => {
  const a = receipt?.approvals?.[section];
  return Boolean(on[section] && a?.needed && !a.at);
};
const awaitingSections = (receipt, on) => SECTIONS.filter((s) => isAwaiting(receipt, s, on));
const isWaitingAnywhere = (approvals) => SECTIONS.some((s) => { const a = approvals?.[s]; return Boolean(a?.needed && a.ready && !a.at); });

/** After a test was returned: the rest of the report may now be finished. */
function readyAgain(stored, items) {
  if (!stored) return {};
  const approvals = Object.fromEntries(
    Object.entries(stored).map(([s, a]) => [s, a?.needed && !a.at && !a.returned ? { ...a, ready: isReady(items, s) } : a]),
  );
  return { approvals, approvalWaiting: isWaitingAnywhere(approvals) || null };
}

/** A doctor to sign, as kept on the bill. */
const asSigner = (staff) => { const { staffId, id, name } = personOf(staff); return { staffId, id, name }; };

/** Approvals after results were saved. A changed report needs approving again; a doctor's own report is signed by saving it. */
async function approvalsAfterSave({ db, hospitalId, stored, items, sections, me, at }) {
  const { on, usual } = await approvalSettings(hospitalId);
  const next = { ...(stored.approvals || {}) };
  for (const s of SECTIONS) {
    const ready = isReady(items, s);
    if (sections.has(s)) {
      const before = next[s] || {};
      if (!on[s]) { next[s] = { needed: false, ready }; continue; }
      const usualDoctor = before.doctor || !usual[s] ? null : await findDoctor(db, hospitalId, { id: usual[s] });
      next[s] = { needed: true, ready, doctor: before.doctor || (usualDoctor && asSigner(usualDoctor)) || null, sentBy: mark(me, at), sentAt: at };
      if (ready && me.type === "Doctor") Object.assign(next[s], { by: mark(me, at), at });
    } else if (next[s]?.needed && !next[s].at && !next[s].returned) {
      next[s] = { ...next[s], ready };
    }
  }
  return { approvals: next, approvalWaiting: isWaitingAnywhere(next) || null };
}

module.exports = { SECTIONS, approvalSettings, approvalsAfterSave, asSigner, awaitingSections, isAwaiting, isReady, isWaitingAnywhere, itemsOf, readyAgain };
