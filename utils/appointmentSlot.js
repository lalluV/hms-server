const { isDay, localHm, localYmd } = require("./localDate");
const { acrossBranches } = require("./tenantContext");

/** A visit booked with a start time only is taken to last this long. */
const DEFAULT_MINUTES = 15;
const CLOSED = ["cancelled", "Cancelled", "canceled", "no_show"];

/** YYYY-MM-DD from any form an appointment date has been saved in, or "". */
function appointmentDay(value) {
  if (!value) return "";
  const text = String(value).trim();
  if (isDay(text)) return text;
  const shown = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (shown) {
    const day = `${shown[3]}-${shown[2].padStart(2, "0")}-${shown[1].padStart(2, "0")}`;
    return isDay(day) ? day : "";
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : localYmd(parsed);
}

/** Minutes after midnight for "10:30", "9.30 pm" or "2 PM"; null when unreadable. */
function minutes(text) {
  const m = String(text || "").trim().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i);
  if (!m || (!m[2] && !m[3])) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] || 0);
  const half = (m[3] || "").toLowerCase();
  if (half && (hour < 1 || hour > 12)) return null;
  if (half === "pm" && hour < 12) hour += 12;
  if (half === "am" && hour === 12) hour = 0;
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

/** Start and end minutes of "10:00 - 10:30" or "10:00"; null when unreadable. */
function slotRange(value) {
  const [from, to] = String(value || "").split(/\s*[-–]\s*/);
  const start = minutes(from);
  if (start === null) return null;
  if (to === undefined) return { start, end: start + DEFAULT_MINUTES };
  const end = minutes(to);
  return end === null ? null : { start, end };
}

/** Why this slot cannot be booked, or "". Unreadable old times are let through. */
function slotProblem(day, time, now = new Date()) {
  if (!day) return "Enter a valid appointment date.";
  const today = localYmd(now);
  if (day < today) return "The appointment date has already passed.";
  const range = slotRange(time);
  if (!range) return "";
  if (range.end <= range.start) return "The end time must be after the start time.";
  if (day === today && range.end <= minutes(localHm(now))) {
    return "That time has already passed today.";
  }
  return "";
}

/** The booking this doctor already has during that time, if any. */
async function slotClash(Appointment, { hospitalId, doctorId, day, time, exceptId }) {
  const wanted = slotRange(time);
  if (!doctorId || !day || !wanted) return null;
  const [y, m, d] = day.split("-");
  // A doctor cannot be in two branches at the same time.
  const booked = await acrossBranches(() => Appointment.find({
    hospitalId,
    doctorId,
    // The slot it holds now; a rescheduled booking has freed its first one.
    $or: [
      { slotDate: { $in: [day, `${d}/${m}/${y}`] } },
      { slotDate: { $in: [null, ""] }, appointmentDate: day },
    ],
    status: { $nin: CLOSED },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  })
    .select("name slotTime time")
    .lean());
  return (
    booked.find((other) => {
      const taken = slotRange(other.slotTime || other.time);
      return taken && taken.start < wanted.end && wanted.start < taken.end;
    }) || null
  );
}

const repaired = new Set();
/** Dates were once saved as 24/12/2026, which no date filter could find. */
async function repairAppointmentDates(Appointment, hospitalId) {
  const key = String(hospitalId);
  if (repaired.has(key)) return;
  repaired.add(key);
  try {
    await acrossBranches(async () => {
      const wrong = await Appointment.find({ hospitalId, slotDate: /^\d{1,2}\/\d{1,2}\/\d{4}$/ })
        .select("slotDate")
        .lean();
      for (const row of wrong) {
        const day = appointmentDay(row.slotDate);
        if (day) await Appointment.updateOne({ _id: row._id, slotDate: row.slotDate }, { $set: { slotDate: day } });
      }
    });
  } catch (error) {
    repaired.delete(key);
    console.error("Appointment dates were not repaired:", error.message);
  }
}

module.exports = {
  CLOSED,
  appointmentDay,
  repairAppointmentDates,
  slotClash,
  slotProblem,
  slotRange,
};
