const { loadBook } = require("./accountsService");
const { buildDoctorIncome, dayOf } = require("../utils/hospitalReports");
const { rangeStart, rangeEnd } = require("../utils/localDate");
const { escapeRegex } = require("../utils/text");

const MAX_ROWS = 300;

/**
 * What one doctor did between two days: visits, admissions, appointments and the
 * income billed under their name, counted by the same rules as the Reports page.
 */
async function doctorActivity(db, scope, doctor, start, end) {
  const ids = [doctor.id, String(doctor._id)].filter(Boolean);
  const name = String(doctor.name || "").trim().replace(/^dr\.?\s+/i, "");
  const billed = {
    $or: [
      { "doctorData.id": { $in: ids } },
      // Older bills hold only the doctor's name.
      { "doctorData.id": { $in: [null, ""] }, "doctorData.name": { $regex: `^\\s*(dr\\.?\\s+)?${escapeRegex(name)}\\s*$`, $options: "i" } },
    ],
  };
  // Dates are stored as text in more than one form: a day either side is read
  // and the exact day is checked while counting.
  const wide = {
    $gte: new Date(rangeStart(start).getTime() - 86_400_000).toISOString().slice(0, 10),
    $lte: new Date(rangeEnd(end).getTime() + 172_800_000).toISOString().slice(0, 10),
  };
  const mine = { ...scope, doctorId: { $in: ids } };
  const within = (value) => { const day = dayOf(value); return day >= start && day <= end; };

  const [book, visits, admissions, inWard, appointments] = await Promise.all([
    loadBook(db, { ...scope, $and: [billed] }, start, end),
    db.model("Prescription").find({ ...mine, date: wide }).select("date createdAt patientId UMRNo").lean(),
    db.model("IPAdmission").find({ ...mine, admissionDate: wide, patient_status: { $ne: "Refused Admission" } }).select("admissionDate patientId UMRNo").lean(),
    db.model("IPAdmission").countDocuments({ ...mine, patient_status: "Admitted" }),
    db.model("Appointment").find({ ...mine, appointmentDate: wide }).select("appointmentDate").lean(),
  ]);
  const seen = visits.filter((v) => within(v.date || v.createdAt));
  const admitted = admissions.filter((a) => within(a.admissionDate));
  const booked = appointments.filter((a) => within(a.appointmentDate));
  const { income, bills } = buildDoctorIncome(book, start, end);
  const people = new Set([...seen, ...admitted].map((r) => String(r.UMRNo || r.patientId || "")).filter(Boolean));
  return {
    visits: seen.length, patients: people.size, admissions: admitted.length, inWard,
    appointments: booked.length, income, billCount: bills.length, bills: bills.slice(0, MAX_ROWS),
  };
}

module.exports = { doctorActivity };
