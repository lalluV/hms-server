const { byIdOr } = require("../utils/reference");
const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const bcrypt = require("bcryptjs");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const {
  requirePermission,
  requireStaffWriteOrSelf,
  requireAssignableRole,
  requireCanManageTargetStaff,
} = require("../middleware/rolePermissions");
const {
  hasPermission,
  canResetPasswordOf,
  normalizeRole,
} = require("../config/rolePermissions");
const { writeAuditLog } = require("../utils/auditLog");
const { raisedBy } = require("../utils/staffName");
const { acquireKeyLock } = require("../utils/keyLock");
const {
  checkStaffDetails,
  isLoginTaken,
  nextEmployeeId,
  passwordMistake,
} = require("../utils/staffDetails");
const { handle: safely, refuse } = require("../utils/routeHelpers");
const { staffWork, updateStaffCopies } = require("../utils/staffRecords");
const { doctorActivity } = require("../services/doctorActivity");
const { isDay } = require("../utils/localDate");
const {
  applyBranchFilter,
  normalizeBranchIdsInput,
  invalidateStaffBranches,
} = require("../utils/branchScope");

applyTenantEntitlements(router, { moduleKey: "staff", useAuth: "flexible" });

// Deactivating / deleting staff must revoke their sessions promptly.
router.use((req, res, next) => {
  if (req.method !== "GET") {
    res.on("finish", () => {
      require("../middleware/auth").clearStaffStatusCache();
      invalidateStaffBranches();
    });
  }
  next();
});

// Everyone may look up colleagues, but birth dates, home places and login IDs are
// only for those who manage staff, and for the person themself.
const PRIVATE_FIELDS = ["userId", "dateOfBirth", "location", "passwordChangedAt", "passwordKeepIat", "modifiedBy"];
router.use((req, res, next) => {
  if (req.method !== "GET" || hasPermission(req.user?.type, "staff.update") || req.user?.type === "HR Manager") return next();
  // Whoever may set a new password also has to tell the person their login ID.
  const hidden = PRIVATE_FIELDS.filter((key) => key !== "userId" || !hasPermission(req.user?.type, "staff.password.reset"));
  const send = res.json.bind(res);
  const hide = (person) => {
    const row = person?.toObject ? person.toObject() : person;
    if (!row || typeof row !== "object" || String(row._id) === String(req.user?.id)) return row;
    return Object.fromEntries(Object.entries(row).filter(([key]) => !hidden.includes(key)));
  };
  res.json = (body) => send(Array.isArray(body) ? body.map(hide) : hide(body));
  next();
});

// Branch assignment: optional `branchIds` must reference this hospital's branches.
router.use(async (req, res, next) => {
  if (
    !["POST", "PUT"].includes(req.method) ||
    !req.body ||
    !Object.prototype.hasOwnProperty.call(req.body, "branchIds")
  ) {
    return next();
  }
  try {
    const result = await normalizeBranchIdsInput(
      req.tenantDb,
      req.hospitalId,
      req.body.branchIds,
    );
    if (!result.ok) return res.status(400).json({ message: result.message });
    req.body.branchIds = result.value;
    return next();
  } catch (error) {
    console.error("Error validating staff branches:", error);
    return res.status(500).json({ message: "Error validating branches" });
  }
});

const DOCTOR_ROLES = ["Doctor", "MO"];
const ROLE_MODULE_REQUIREMENTS = {
  Doctor: "clinical",
  Nurse: "ipdNursePanel",
  MO: "ipdNursePanel",
  Pharmacist: "pharmacy",
  LabTechnician: "lab",
  RadiologyTechnician: "lab",
  Phlebotomist: "lab",
  Receptionist: "opd",
  Accountant: "expenses",
  "HR Manager": "hr",
  PRO: "commission",
};

function stripPassword(staff) {
  if (!staff) return staff;
  const obj =
    typeof staff.toObject === "function" ? staff.toObject() : { ...staff };
  delete obj.password;
  delete obj.loginPassword;
  return obj;
}

const SELF_PROFILE_FIELDS = [
  "name",
  "email",
  "phone",
  "gender",
  "dateOfBirth",
  "location",
  "position",
  "qualification",
  "specialization",
  "department",
  "licenseNumber",
  "labCertification",
  "imgUrl",
  "signatureUrl",
];

function staffUpdatePayload(req) {
  if (req.selfProfileOnly) {
    const out = {};
    for (const key of SELF_PROFILE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        out[key] = req.body[key];
      }
    }
    return out;
  }
  const updateData = { ...(req.body || {}) };
  delete updateData.password;
  delete updateData.loginPassword;
  return updateData;
}

function requireRoleEnabledByPlan(roleFromRequest = (req) => req.body?.type) {
  return (req, res, next) => {
    const role = normalizeRole(roleFromRequest(req));
    const moduleKey = ROLE_MODULE_REQUIREMENTS[role];
    if (moduleKey && req.entitlements?.modules?.[moduleKey] !== true) {
      return res.status(403).json({
        code: "MODULE_NOT_IN_PLAN",
        message: `${role} role is not included in your subscription plan.`,
        module: moduleKey,
      });
    }
    next();
  };
}

const handle = (what, fn) => safely(what, async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error.code !== 11000) throw error;
    throw refuse(409, error.keyPattern?.userId ? "Someone else already uses this login ID" : "This employee ID is already used");
  }
});

/** Two people adding or changing staff at once must not take the same login or number. */
async function withStaffLock(req, work) {
  const release = await acquireKeyLock(`staff:${req.hospitalId}`);
  try {
    return await work();
  } finally {
    release();
  }
}

/** The hospital must always keep a working SuperAdmin, and nobody can lock themself out. */
async function checkKeepsAccess(req, target, { type, active, removed }) {
  const losesRole = type !== undefined && normalizeRole(type) !== normalizeRole(target.type);
  const stops = removed || (active === false && target.active !== false);
  if (!losesRole && !stops) return;
  if (String(target._id) === String(req.user?.id)) {
    throw refuse(400, removed ? "You cannot delete your own account" : losesRole ? "You cannot change your own role" : "You cannot make your own account inactive");
  }
  if (normalizeRole(target.type) !== "SuperAdmin") return;
  const others = await req.tenantDb.model("Staff").countDocuments({
    hospitalId: req.hospitalId, type: "SuperAdmin", active: { $ne: false }, _id: { $ne: target._id },
  });
  if (!others) throw refuse(400, "This is the only active SuperAdmin. Add another one first.");
}

/** Those who work in the chosen branch. People without a branch of their own work in all of them. */
function worksHere(req) {
  if (!req.branch || req.query.everyBranch === "1") return {};
  return { $or: [{ branchIds: req.branch._id }, { branchIds: { $exists: false } }, { branchIds: { $size: 0 } }] };
}

// Get all staff members
router.get("/", requirePermission("staff.read"), async (req, res) => {
  try {
    const Staff = req.tenantDb.model("Staff");
    const staff = await Staff.find({ hospitalId: req.hospitalId, ...worksHere(req) }).select(
      "-password",
    );
    res.json(staff);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get staff member by ID (userId)
router.get("/:id", requirePermission("staff.read"), async (req, res) => {
  try {
    const Staff = req.tenantDb.model("Staff");
    const staff = await Staff.findOne({
      userId: req.params.id,
      hospitalId: req.hospitalId,
    }).select("-password");
    if (!staff) {
      return res.status(404).json({ message: "Staff member not found" });
    }
    res.json(staff);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get staff member by employee ID
router.get(
  "/employee/:employeeId",
  requirePermission("staff.read"),
  async (req, res) => {
    try {
      const Staff = req.tenantDb.model("Staff");
      const staff = await Staff.findOne(byIdOr("id", req.params.employeeId, req.hospitalId)).select("-password -loginPassword");
      if (!staff) {
        return res.status(404).json({ message: "Staff member not found" });
      }

      res.json(
        typeof staff.toObject === "function" ? staff.toObject() : { ...staff },
      );
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },
);

// What a doctor did between two days, with the income billed under their name
router.get("/:id/activity", handle("The doctor's activity could not be loaded.", async (req, res) => {
  if (!["SuperAdmin", "Admin", "Accountant"].includes(normalizeRole(req.user?.type))) {
    throw refuse(403, "You do not have permission to see this.");
  }
  const { startDate, endDate } = req.query;
  if (!isDay(startDate) || !isDay(endDate) || endDate < startDate) throw refuse(400, "Choose a valid date range");
  if ((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 > 400) throw refuse(400, "Choose a period of up to one year");
  const doctor = await req.tenantDb.model("Staff").findOne(byIdOr("id", req.params.id, req.hospitalId)).select("id name type").lean();
  if (!doctor || !DOCTOR_ROLES.includes(normalizeRole(doctor.type))) throw refuse(404, "Doctor not found");
  // Aggregations do not convert text to ids, so the scope holds a real one.
  const scope = applyBranchFilter(req, { hospitalId: new mongoose.Types.ObjectId(String(req.hospitalId)) });
  res.json(await doctorActivity(req.tenantDb, scope, doctor, startDate, endDate));
}));

// Create new staff member
router.post(
  "/",
  requirePermission("staff.create"),
  requireAssignableRole(),
  requireRoleEnabledByPlan(),
  handle("The employee could not be added.", async (req, res) => {
    const Staff = req.tenantDb.model("Staff");
    const { person, errors, message } = checkStaffDetails(req.body);
    const badPassword = passwordMistake(req.body?.password);
    if (badPassword) errors.password = badPassword;
    if (Object.keys(errors).length) {
      throw refuse(400, [message, badPassword].filter(Boolean).join(". "), { errors });
    }
    const id = String(req.body.id ?? "").trim();
    if (id && !/^[\w.-]{1,40}$/.test(id)) throw refuse(400, "The employee ID can only have letters, numbers and dashes");

    const password = await bcrypt.hash(req.body.password, 10);
    const newStaff = await withStaffLock(req, async () => {
      if (await isLoginTaken(Staff, req.hospitalId, person.userId)) {
        const taken = "Someone else already uses this login ID";
        throw refuse(409, taken, { errors: { userId: taken } });
      }
      return Staff.create({
        ...person,
        id: id || (await nextEmployeeId(Staff, req.hospitalId)),
        password,
        hospitalId: req.hospitalId,
        modifiedBy: await raisedBy(req),
      });
    });
    await writeAuditLog(req, "staff.create", newStaff, { role: newStaff.type });
    res.status(201).json(stripPassword(newStaff));
  }),
);

// Admin reset staff password by employee ID
router.put(
  "/:id/reset-password",
  requirePermission("staff.password.reset"),
  requireCanManageTargetStaff({ lookup: "employeeId", allowed: canResetPasswordOf }),
  async (req, res) => {
    try {
      const { newPassword, password } = req.body;
      const nextPassword = newPassword || password;
      const mistake = passwordMistake(nextPassword);
      if (mistake) return res.status(400).json({ message: mistake });

      const Staff = req.tenantDb.model("Staff");
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(nextPassword, salt);
      const staff = await Staff.findOneAndUpdate(
        byIdOr("id", req.params.id, req.hospitalId),
        {
          $set: { password: hashedPassword, passwordChangedAt: new Date() },
          $unset: { loginPassword: 1, passwordKeepIat: 1 },
        },
        { new: true },
      ).select("-password -loginPassword");

      await writeAuditLog(req, "staff.password.reset", staff);
      res.json({ message: "Password reset successfully" });
    } catch (error) {
      res.status(400).json({ message: error.message });
    }
  },
);

const saveStaff = handle("The changes could not be saved.", async (req, res) => {
  const Staff = req.tenantDb.model("Staff");
  const target = req.targetStaff;
  const { person, errors, message } = checkStaffDetails(staffUpdatePayload(req), target);
  if (message) throw refuse(400, message, { errors });

  const previousType = target.type;
  if (
    person.type &&
    normalizeRole(person.type) !== normalizeRole(previousType) &&
    !hasPermission(req.actor?.type, "staff.role.change")
  ) {
    throw refuse(403, "You do not have permission to change staff roles.", { code: "ROLE_CHANGE_DENIED" });
  }

  const staff = await withStaffLock(req, async () => {
    await checkKeepsAccess(req, target, person);
    if (person.userId && person.userId !== target.userId && (await isLoginTaken(Staff, req.hospitalId, person.userId, target._id))) {
      const taken = "Someone else already uses this login ID";
      throw refuse(409, taken, { errors: { userId: taken } });
    }
    return Staff.findOneAndUpdate(
      { _id: target._id, hospitalId: req.hospitalId },
      { $set: person, $push: { modifiedBy: { $each: await raisedBy(req), $slice: -20 } } },
      { new: true },
    ).select("-password");
  });
  if (!staff) throw refuse(404, "Staff member not found");
  await updateStaffCopies(req.tenantDb, req.hospitalId, target, staff);

  const changedRole = previousType !== staff.type;
  await writeAuditLog(
    req,
    changedRole ? "staff.role.change" : "staff.update",
    staff,
    changedRole ? { from: previousType, to: staff.type } : {},
  );
  res.json(staff);
});

// Update staff member by userId (must come before /:id route)
router.put(
  "/user/:userId",
  requireStaffWriteOrSelf(),
  requireCanManageTargetStaff({ lookup: "userId" }),
  requireRoleEnabledByPlan(),
  saveStaff,
);

// Make a staff member active or inactive
router.put(
  "/:id/status",
  requirePermission("staff.update"),
  requireCanManageTargetStaff({ lookup: "employeeId" }),
  handle("The status could not be changed.", async (req, res) => {
    const { status, active } = req.body || {};
    const next = typeof active === "boolean" ? active : { Active: true, Inactive: false }[status];
    if (next === undefined) throw refuse(400, "Choose active or inactive");
    const target = req.targetStaff;
    const staff = await withStaffLock(req, async () => {
      await checkKeepsAccess(req, target, { active: next });
      return req.tenantDb.model("Staff").findOneAndUpdate(
        { _id: target._id, hospitalId: req.hospitalId },
        { $set: { active: next }, $push: { modifiedBy: { $each: await raisedBy(req), $slice: -20 } } },
        { new: true },
      ).select("-password");
    });
    if (!staff) throw refuse(404, "Staff member not found");
    await updateStaffCopies(req.tenantDb, req.hospitalId, target, staff);
    await writeAuditLog(req, "staff.status.update", staff, { active: next });
    res.json(staff);
  }),
);

// Update staff member
router.put(
  "/:id",
  requireStaffWriteOrSelf(),
  requireCanManageTargetStaff({ lookup: "employeeId" }),
  requireRoleEnabledByPlan(),
  saveStaff,
);

// Delete a staff member added by mistake
router.delete(
  "/:id",
  requirePermission("staff.delete"),
  requireCanManageTargetStaff({ lookup: "employeeId" }),
  handle("The employee could not be deleted.", async (req, res) => {
    const target = req.targetStaff;
    await withStaffLock(req, async () => {
      await checkKeepsAccess(req, target, { removed: true });
      const work = await staffWork(req.tenantDb, req.hospitalId, target);
      if (work.length) {
        throw refuse(409, `${target.name} has ${work.join(", ")} on record, so they cannot be deleted. Make them inactive instead.`, { code: "STAFF_HAS_RECORDS" });
      }
      const removed = await req.tenantDb.model("Staff").findOneAndDelete({ _id: target._id, hospitalId: req.hospitalId });
      if (!removed) throw refuse(404, "Staff member not found");
      await updateStaffCopies(req.tenantDb, req.hospitalId, target, { ...target.toObject(), active: false });
    });
    await writeAuditLog(req, "staff.delete", target);
    res.json({ message: "Staff member deleted" });
  }),
);

// Get staff by department
router.get(
  "/department/:department",
  requirePermission("staff.read"),
  async (req, res) => {
    try {
      const Staff = req.tenantDb.model("Staff");
      const staff = await Staff.find({
        department: req.params.department,
        hospitalId: req.hospitalId,
        ...worksHere(req),
      }).select("-password");
      res.json(staff);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  },
);

// Get staff by type
router.get("/type/:type", requirePermission("staff.read"), async (req, res) => {
  try {
    const Staff = req.tenantDb.model("Staff");
    const staff = await Staff.find({
      type: req.params.type,
      hospitalId: req.hospitalId,
      ...worksHere(req),
    }).select("-password");
    res.json(staff);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
