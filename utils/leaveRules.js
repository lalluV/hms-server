const { isDay } = require("./localDate");
const { tidyText } = require("./staffDetails");

const DAY = 86_400_000;
const MAX_DAYS = 366;
const STATUSES = ["Pending", "Approved", "Declined"];

const calculateLeaveDays = (from, to) =>
  isDay(from) && isDay(to) && to >= from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1 : 0;

/** Checks the dates, type and reason of a leave. Returns what to save, or what is wrong. */
function checkLeave(source) {
  const errors = {};
  const leave = {
    leaveType: tidyText(source.leaveType),
    from: String(source.from ?? "").slice(0, 10),
    to: String(source.to ?? "").slice(0, 10),
    leaveReason: String(source.leaveReason ?? "").trim(),
  };
  if (!leave.leaveType) errors.leaveType = "Choose the type of leave";
  else if (leave.leaveType.length > 60) errors.leaveType = "The type of leave is too long";
  if (!isDay(leave.from)) errors.from = "Choose the first day";
  if (!isDay(leave.to)) errors.to = "Choose the last day";
  else if (!errors.from && leave.to < leave.from) errors.to = "The last day cannot be before the first day";
  leave.numberOfDays = calculateLeaveDays(leave.from, leave.to);
  if (!errors.to && leave.numberOfDays > MAX_DAYS) errors.to = "A leave cannot be longer than one year";
  if (leave.leaveReason.length > 500) errors.leaveReason = "The reason is too long";
  return { leave, errors, message: Object.values(errors).join(". ") };
}

/** Another leave of the same person that covers any of these days. */
function findOverlap(Leave, hospitalId, employeeId, { from, to }, exceptId = null) {
  return Leave.findOne({
    hospitalId, employeeId, status: { $in: ["Pending", "Approved"] },
    from: { $lte: to }, to: { $gte: from },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }).lean();
}

/** Whose leave it is, copied from the staff record. */
async function leaveOwner(tenantDb, hospitalId, staff) {
  const shift = await tenantDb.model("Shift").findOne({ hospitalId, "employees.id": staff.id }).select("shiftName").lean();
  return {
    employeeId: staff.id,
    employeeName: staff.name,
    department: staff.department || staff.specialization || "",
    position: staff.position || staff.type || "",
    shiftName: shift?.shiftName || "",
  };
}

module.exports = { STATUSES, calculateLeaveDays, checkLeave, findOverlap, leaveOwner };
