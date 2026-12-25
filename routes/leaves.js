const express = require("express");
const router = express.Router();
const { byIdOr } = require("../utils/reference");
const { normalizeRole } = require("../config/rolePermissions");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { STATUSES, checkLeave, findOverlap, leaveOwner } = require("../utils/leaveRules");
const { raisedBy } = require("../utils/staffName");
const { acquireKeyLock } = require("../utils/keyLock");
const { handle, refuse } = require("../utils/routeHelpers");

applyTenantEntitlements(router, { moduleKey: "hr" });

const OWNERS = ["SuperAdmin", "Admin"];
const roleOf = (req) => normalizeRole(req.user?.type);
const isManager = (req) => [...OWNERS, "HR Manager"].includes(roleOf(req));

/** The signed-in person's own staff record. */
const self = async (req) => {
  const staff = await req.tenantDb.model("Staff").findById(req.user?.id).select("id name type department specialization position").lean();
  if (!staff) throw refuse(403, "Your staff record was not found");
  return staff;
};
const shortDay = (day) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** One person's leaves are checked and saved one at a time. */
async function withPersonLock(req, employeeId, work) {
  const release = await acquireKeyLock(`leave:${req.hospitalId}:${employeeId}`);
  try {
    return await work();
  } finally {
    release();
  }
}
async function checkFree(req, employeeId, leave, exceptId) {
  const other = await findOverlap(req.tenantDb.model("Leave"), req.hospitalId, employeeId, leave, exceptId);
  if (other) {
    throw refuse(409, `There is already a leave from ${shortDay(other.from)} to ${shortDay(other.to)} (${other.status.toLowerCase()}) on these days`);
  }
}
const findLeave = async (req) => {
  const leave = await req.tenantDb.model("Leave").findOne(byIdOr("id", req.params.id, req.hospitalId)).lean();
  if (!leave) throw refuse(404, "Leave not found");
  return leave;
};

// Those who manage staff see every leave; everyone else sees their own.
router.get("/", handle("Leaves could not be loaded.", async (req, res) => {
  const query = { hospitalId: req.hospitalId };
  for (const key of ["status", "shiftName", "department", "employeeId"]) if (req.query[key]) query[key] = String(req.query[key]);
  if (!isManager(req)) query.employeeId = (await self(req)).id;
  res.json(await req.tenantDb.model("Leave").find(query).sort({ createdAt: -1 }).lean());
}));

router.get("/mine", handle("Your leaves could not be loaded.", async (req, res) => {
  const { id } = await self(req);
  res.json(await req.tenantDb.model("Leave").find({ hospitalId: req.hospitalId, employeeId: id }).sort({ from: -1 }).lean());
}));

router.get("/staff/:staffId", handle("Leaves could not be loaded.", async (req, res) => {
  if (!isManager(req) && (await self(req)).id !== req.params.staffId) throw refuse(403, "You can only see your own leaves");
  res.json(await req.tenantDb.model("Leave").find({ hospitalId: req.hospitalId, employeeId: req.params.staffId }).sort({ from: -1 }).lean());
}));

router.get("/:id", handle("The leave could not be loaded.", async (req, res) => {
  const leave = await findLeave(req);
  if (!isManager(req) && leave.employeeId !== (await self(req)).id) throw refuse(403, "You can only see your own leaves");
  res.json(leave);
}));

// Ask for leave. It always waits for approval, whoever enters it.
router.post("/", handle("The leave could not be saved.", async (req, res) => {
  const { leave, errors, message } = checkLeave(req.body || {});
  if (message) throw refuse(400, message, { errors });
  let staff = await self(req);
  if (isManager(req) && req.body.employeeId && String(req.body.employeeId) !== staff.id) {
    staff = await req.tenantDb.model("Staff").findOne(byIdOr("id", req.body.employeeId, req.hospitalId)).lean();
    if (!staff) throw refuse(400, "Choose an employee");
    if (staff.active === false) throw refuse(400, `${staff.name} is inactive`);
  }
  const saved = await withPersonLock(req, staff.id, async () => {
    await checkFree(req, staff.id, leave);
    return req.tenantDb.model("Leave").create({
      ...leave, ...(await leaveOwner(req.tenantDb, req.hospitalId, staff)),
      status: "Pending", modifiedBy: await raisedBy(req), hospitalId: req.hospitalId,
    });
  });
  res.status(201).json(saved);
}));

// Approve, decline or correct a leave
router.put("/:id", handle("The leave could not be changed.", async (req, res) => {
  const current = await findLeave(req);
  const status = req.body?.status === "Rejected" ? "Declined" : req.body?.status || current.status;
  if (!isManager(req)) throw refuse(403, "You cannot approve or reject this leave.");
  if (!STATUSES.includes(status) && status !== current.status) throw refuse(400, "Choose pending, approved or declined");
  if (!OWNERS.includes(roleOf(req)) && status !== current.status && current.employeeId === (await self(req)).id) {
    throw refuse(403, "You cannot approve or reject this leave.");
  }
  const { leave, errors, message } = checkLeave({ ...current, ...req.body });
  if (message) throw refuse(400, message, { errors });
  const saved = await withPersonLock(req, current.employeeId, async () => {
    if (status !== "Declined" && current.employeeId) await checkFree(req, current.employeeId, leave, current._id);
    return req.tenantDb.model("Leave").findOneAndUpdate(
      { _id: current._id, hospitalId: req.hospitalId },
      { $set: { ...leave, status }, $push: { modifiedBy: { $each: await raisedBy(req) } } },
      { new: true },
    );
  });
  if (!saved) throw refuse(404, "Leave not found");
  res.json(saved);
}));

// Staff may take back their own request until someone has answered it
router.delete("/:id", handle("The leave could not be deleted.", async (req, res) => {
  const current = await findLeave(req);
  if (!isManager(req)) {
    if (current.employeeId !== (await self(req)).id) throw refuse(403, "You can only cancel your own leave");
    if (current.status !== "Pending") throw refuse(409, "This leave has already been answered. Ask your manager to change it.");
  }
  const removed = await req.tenantDb.model("Leave").findOneAndDelete({
    _id: current._id, hospitalId: req.hospitalId, ...(isManager(req) ? {} : { status: "Pending" }),
  });
  if (!removed) throw refuse(409, "This leave has already been answered.");
  res.json({ message: "Leave deleted" });
}));

module.exports = router;
