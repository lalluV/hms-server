/** Work that keeps a staff member on record, with the words the screen shows. */
const { escapeRegex } = require("./text");
const { acrossBranches } = require("./tenantContext");

const AS_DOCTOR = [
  ["Prescription", "doctorId", "patient visits"],
  ["IPAdmission", "doctorId", "admissions"],
  ["Appointment", "doctorId", "appointments"],
  ["Certificate", "doctorId", "certificates"],
  ["Consultation", "doctorData.id", "consultation bills"],
  ["Action", "doctorData.id", "service bills"],
  ["DiagnosticsReceipt", "doctorData.id", "lab bills"],
  ["PharmacyReceipt", "doctorData.id", "pharmacy bills"],
];
const RAISED_BY = ["Patient", "Consultation", "Action", "DiagnosticsReceipt", "PharmacyReceipt", "AdvanceReceipt"];

/** What this person has done here. Anyone with work on record is kept, and made inactive instead. */
async function staffWork(tenantDb, hospitalId, staff) {
  const ids = [staff.id, String(staff._id)].filter(Boolean);
  const [asDoctor, raised, leaves] = await acrossBranches(() => Promise.all([
    Promise.all(AS_DOCTOR.map(([model, field]) => tenantDb.model(model).exists({ hospitalId, [field]: { $in: ids } }))),
    Promise.all(RAISED_BY.map((model) => tenantDb.model(model).exists({ hospitalId, "modifiedBy.user": staff.name }))),
    tenantDb.model("Leave").exists({ hospitalId, employeeId: staff.id }),
  ]));
  return [
    ...AS_DOCTOR.filter((_, i) => asDoctor[i]).map(([, , words]) => words),
    ...(raised.some(Boolean) ? ["bills or patients they entered"] : []),
    ...(leaves ? ["leave requests"] : []),
  ];
}

/** Shifts, leaves and department heads keep a copy of the person's name; keep it right. */
async function updateStaffCopies(tenantDb, hospitalId, before, after) {
  const Shift = tenantDb.model("Shift");
  if (after.active === false) {
    await Shift.updateMany({ hospitalId, "employees.id": after.id }, { $pull: { employees: { id: after.id } } });
  } else {
    await Shift.updateMany(
      { hospitalId, "employees.id": after.id },
      { $set: Object.fromEntries(Object.entries(shiftMember(after)).map(([k, v]) => [`employees.$[one].${k}`, v])) },
      { arrayFilters: [{ "one.id": after.id }] },
    );
  }
  if (before.name === after.name) return;
  await tenantDb.model("Leave").updateMany({ hospitalId, employeeId: after.id }, { $set: { employeeName: after.name } });
  // A department holds its head by name only, so another person of the same name is left alone.
  const sameName = await tenantDb.model("Staff").exists({
    hospitalId, name: { $regex: `^${escapeRegex(before.name)}$` }, _id: { $ne: after._id },
  });
  if (!sameName) {
    await tenantDb.model("Department").updateMany({ hospitalId, hod_name: before.name }, { $set: { hod_name: after.name } });
  }
}

const shiftMember = (staff) => ({
  id: staff.id,
  name: staff.name,
  department: staff.department || staff.specialization || "",
  position: staff.position || staff.type || "",
  email: staff.email || "",
  phone: staff.phone || "",
});

module.exports = { shiftMember, staffWork, updateStaffCopies };
