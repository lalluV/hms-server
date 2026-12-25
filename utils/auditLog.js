const AuditLog = require("../models/AuditLog");
const { getActor } = require("../middleware/rolePermissions");
const { recordActivity } = require("../middleware/activityLogger");

const person = (staff) => [staff?.name, staff?.type].filter(Boolean).join(", ");
const branch = (_, m) => [m.name, m.code].filter(Boolean).join(", ");

/** Changes an owner can also read in Settings, under Activity log. */
const SHOWN = {
  "branch.create": ["Branch", "Branch added", branch],
  "branch.update": ["Branch", (m) => (m.active === undefined ? "Branch changed" : m.active ? "Branch opened" : "Branch closed"), branch],
  "branch.delete": ["Branch", "Branch deleted", branch],
  "staff.create": ["Staff", "Staff added", person],
  "staff.update": ["Staff", "Staff details changed", person],
  "staff.role.change": ["Staff", "Role changed", (s, m) => `${s?.name || ""}: ${m.from} to ${m.to}`],
  "staff.password.reset": ["Staff", "Password reset", person],
  "staff.status.update": ["Staff", (m) => (m.active ? "Account turned on" : "Account turned off"), person],
  "staff.delete": ["Staff", "Staff deleted", person],
  "self.password.change": ["Staff", "Changed their own password", person],
};

async function writeAuditLog(req, action, targetStaff, metadata = {}) {
  try {
    const actor = req.actor || getActor(req);
    await AuditLog.create({
      hospitalId: req.hospitalId,
      actorUserId: actor.userId || actor.id,
      actorType: actor.type,
      action,
      targetStaffId: targetStaff?.id || targetStaff?._id?.toString?.(),
      targetUserId: targetStaff?.userId,
      metadata,
    });
  } catch (error) {
    console.error("audit log write failed:", error.message);
  }
  const shown = SHOWN[action];
  if (!shown || !req.tenantDb) return;
  const [area, what, detail] = shown;
  await recordActivity(req, {
    area,
    action: typeof what === "function" ? what(metadata) : what,
    recordId: String(targetStaff?._id || metadata.branchId || ""),
    detail: detail(targetStaff, metadata),
  });
}

module.exports = { writeAuditLog };
