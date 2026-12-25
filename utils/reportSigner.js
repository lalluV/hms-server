/**
 * Who a lab or radiology report is signed by: the person who approved it, else
 * the person who finished it. Nobody else's signature is ever used in its place.
 */
const { sectionOf } = require("./reportDepartments");

const LABELS = { LabTechnician: "Lab Incharge", RadiologyTechnician: "Radiology Technician", MO: "Medical Officer" };

/** The doctor who approved this section, when it was approved. */
const approver = (receipt, items = []) => {
  const a = receipt.approvals?.[sectionOf(items[0]?.deptname)];
  return a?.at && a.by?.name ? a.by : null;
};

function signerName(receipt, items = []) {
  const doctor = approver(receipt, items);
  if (doctor) return doctor.name;
  const done = items.filter((item) => item.completedBy && item.completedBy !== "Radiologist");
  const at = (item) => Date.parse(item.completedAt || item.reportGeneratedAt || 0) || 0;
  return done.sort((a, b) => at(b) - at(a))[0]?.completedBy || "";
}

async function reportSigner(db, hospitalId, receipt, items, fallbackLabel) {
  const name = signerName(receipt, items);
  // Two people with one name: print the name, but not a signature that may be the other's.
  const doctor = approver(receipt, items);
  const people = name
    ? await db.model("Staff").find({ hospitalId, ...(doctor?.staffId ? { _id: doctor.staffId } : { name }) }).select("name type signatureUrl").limit(2).lean().catch(() => [])
    : [];
  const person = people.length === 1 ? people[0] : null;
  return {
    signerName: name,
    signatureUrl: person?.signatureUrl || null,
    signatureLabel: doctor ? "Approved by" : person?.type ? LABELS[person.type] || person.type : fallbackLabel,
  };
}

module.exports = { reportSigner, signerName };
