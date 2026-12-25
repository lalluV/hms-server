const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { requirePermission, getActor } = require("../middleware/rolePermissions");
const { hasPermission } = require("../config/rolePermissions");
const { writeAuditLog } = require("../utils/auditLog");
const { escapeRegex } = require("../utils/text");
const { phonesOf } = require("../utils/hospitalDetails");
const { acrossBranches } = require("../utils/tenantContext");
const {
  getBranchModel,
  getHospitalBranches,
  ensureDefaultBranch,
  getStaffBranchIds,
  invalidateBranchCache,
  invalidateStaffBranches,
  toClientBranch,
} = require("../utils/branchScope");

/**
 * Branch (location) management for a hospital tenant.
 *
 *   GET    /api/branches          any staff — branches they can switch to
 *                                 (?includeInactive=1 needs branches.read)
 *   GET    /api/branches/:id      branches.read
 *   PUT    /api/branches/:id      branches.update — address and phone only
 *
 * HMS Admin only (name the hospital with ?hospitalId=):
 *   POST   /api/branches
 *   PUT    /api/branches/:id      everything, also open and close
 *   DELETE /api/branches/:id      only unused, non-default
 */
applyTenantEntitlements(router, { moduleKey: "core", useAuth: "flexible" });

/** Every kind of record that belongs to a branch, bills and claims included. */
const branchModels = (db) =>
  Object.values(db.models).filter((model) => model.schema.path("branchId") && model.schema.path("hospitalId"));

/** A hospital asks us for a new branch; only our own admin app can add or end one. */
function hmsAdminOnly(req, res, next) {
  if (req.isAdmin) return next();
  return res.status(403).json({
    code: "HMS_ADMIN_ONLY",
    message: "Branches are added, opened and closed by HMS Admin. Ask your HMS provider.",
  });
}

/** What the hospital itself may correct on a branch. */
const HOSPITAL_EDITS = ["address", "phone"];

/** Two branches with one name cannot be told apart in the branch list. */
async function nameTaken(req, name, exceptId) {
  return getBranchModel(req.tenantDb).exists({
    hospitalId: hospitalObjectId(req),
    name: { $regex: `^\\s*${escapeRegex(name)}\\s*$`, $options: "i" },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  });
}

/** Why a branch cannot be closed yet, or "". */
async function openWork(req, branch) {
  const scope = { hospitalId: hospitalObjectId(req) };
  const Staff = req.tenantDb.model("Staff");
  const [patients, assigned, branches] = await acrossBranches(() => Promise.all([
    req.tenantDb.model("IPAdmission").countDocuments({ ...scope, branchId: branch._id, patient_status: "Admitted" }),
    Staff.find({ ...scope, branchIds: branch._id, active: { $ne: false } }).select("name branchIds").lean(),
    getHospitalBranches(req.tenantDb, req.hospitalId),
  ]));
  if (patients) return `${patients} patient${patients === 1 ? " is" : "s are"} still admitted in this branch. Discharge them first.`;
  const open = new Set(branches.filter((b) => b.active !== false && String(b._id) !== String(branch._id)).map((b) => String(b._id)));
  // People who work only here could not open the app any more.
  const stuck = assigned.filter((s) => !s.branchIds.some((id) => open.has(String(id))));
  if (!stuck.length) return "";
  const names = stuck.slice(0, 3).map((s) => s.name).join(", ");
  return `${names}${stuck.length > 3 ? ` and ${stuck.length - 3} more` : ""} work${stuck.length === 1 ? "s" : ""} only in this branch. Give them another branch in Staff first.`;
}

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

function str(value, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" && typeof value !== "number") return null;
  return String(value).trim().slice(0, max);
}

/** Validates the editable fields of a branch body. */
function parseBranchBody(body, { partial }) {
  const out = {};
  const errors = [];
  const name = str(body?.name, 120)?.replace(/\s+/g, " ") ?? (body?.name === undefined ? undefined : null);
  const code = str(body?.code, 20);
  const address = str(body?.address, 500);
  const phone = str(body?.phone, 30);

  if (name === null || (!partial && !name) || (partial && name === "")) {
    errors.push("Branch name is required");
  } else if (name !== undefined) out.name = name;

  if (code === null || (!partial && !code) || (partial && code === "")) {
    errors.push("Branch code is required");
  } else if (code !== undefined) {
    const upper = code.toUpperCase();
    if (!CODE_PATTERN.test(upper)) {
      errors.push("Branch code may only contain letters, numbers, '-' and '_' (max 20)");
    } else out.code = upper;
  }

  if (address === null) errors.push("Invalid address");
  else if (address !== undefined) out.address = address;
  if (phone === null) errors.push("Invalid phone");
  else if (phone && !phonesOf(phone)) errors.push("Enter a valid phone number");
  else if (phone !== undefined) out.phone = phone && phonesOf(phone);

  if (body?.active !== undefined) {
    if (typeof body.active !== "boolean") errors.push("active must be true or false");
    else out.active = body.active;
  }
  return { out, errors };
}

function hospitalObjectId(req) {
  return new mongoose.Types.ObjectId(String(req.hospitalId));
}

function isValidId(id) {
  return /^[a-f0-9]{24}$/i.test(String(id || ""));
}

async function findBranch(req) {
  if (!isValidId(req.params.id)) return null;
  const Branch = getBranchModel(req.tenantDb);
  return Branch.findOne({ _id: req.params.id, hospitalId: hospitalObjectId(req) });
}

function duplicateName(res) {
  return res.status(409).json({ message: "A branch with this name already exists" });
}

function duplicateCode(res) {
  return res.status(409).json({ message: "A branch with this code already exists" });
}

// List branches
router.get("/", async (req, res) => {
  try {
    const actor = getActor(req);
    const all = await ensureDefaultBranch(req.tenantDb, req.hospitalId, {
      address: req.hospitalRow?.address,
      phone: req.hospitalRow?.phone,
    });

    const canManage = actor.isMasterAdmin || hasPermission(actor.type, "branches.read");
    const includeInactive =
      canManage && ["1", "true"].includes(String(req.query.includeInactive || ""));

    let list = includeInactive ? all : all.filter((b) => b.active !== false);

    if (!actor.isMasterAdmin && req.user && !includeInactive) {
      const allowed = await getStaffBranchIds(req.tenantDb, req.hospitalId, req.user.id);
      if (allowed.length) list = list.filter((b) => allowed.includes(String(b._id)));
    }

    // Someone who works in one branch only has nothing to choose, but still sees which one it is.
    const several = all.filter((b) => b.active !== false).length > 1;
    res.json(list.map((branch) => ({ ...toClientBranch(branch), several })));
  } catch (error) {
    console.error("Error listing branches:", error);
    res.status(500).json({ message: "Error fetching branches" });
  }
});

router.get("/:id", requirePermission("branches.read"), async (req, res) => {
  try {
    const branch = await findBranch(req);
    if (!branch) return res.status(404).json({ message: "Branch not found" });
    res.json(toClientBranch(branch));
  } catch (error) {
    console.error("Error fetching branch:", error);
    res.status(500).json({ message: "Error fetching branch" });
  }
});

router.post("/", hmsAdminOnly, async (req, res) => {
  try {
    const { out, errors } = parseBranchBody(req.body, { partial: false });
    if (errors.length) return res.status(400).json({ message: errors[0], errors });

    if (await nameTaken(req, out.name)) return duplicateName(res);

    // Make sure Main exists first so the new branch is never the only one.
    await ensureDefaultBranch(req.tenantDb, req.hospitalId);

    const Branch = getBranchModel(req.tenantDb);
    const branch = await Branch.create({
      ...out,
      active: out.active !== false,
      isDefault: false,
      hospitalId: hospitalObjectId(req),
    });
    invalidateBranchCache(req.hospitalId);
    await writeAuditLog(req, "branch.create", null, {
      branchId: String(branch._id),
      code: branch.code,
      name: branch.name,
    });
    res.status(201).json(toClientBranch(branch));
  } catch (error) {
    if (error?.code === 11000) return duplicateCode(res);
    console.error("Error creating branch:", error);
    res.status(500).json({ message: "Error creating branch" });
  }
});

router.put("/:id", requirePermission("branches.update"), async (req, res) => {
  try {
    const branch = await findBranch(req);
    if (!branch) return res.status(404).json({ message: "Branch not found" });

    const body = req.isAdmin
      ? req.body
      : Object.fromEntries(HOSPITAL_EDITS.filter((key) => req.body?.[key] !== undefined).map((key) => [key, req.body[key]]));
    const { out, errors } = parseBranchBody(body, { partial: true });
    if (errors.length) return res.status(400).json({ message: errors[0], errors });
    if (branch.isDefault && out.active === false) {
      return res.status(400).json({ message: "The main branch cannot be closed" });
    }

    if (out.name && (await nameTaken(req, out.name, branch._id))) return duplicateName(res);
    if (out.active === false && branch.active !== false) {
      const reason = await openWork(req, branch);
      if (reason) return res.status(409).json({ code: "BRANCH_IN_USE", message: reason });
    }

    const wasActive = branch.active !== false;
    branch.set(out);
    if (!branch.isModified()) return res.json(toClientBranch(branch));
    await branch.save();
    invalidateBranchCache(req.hospitalId);
    await writeAuditLog(req, "branch.update", null, {
      branchId: String(branch._id),
      code: branch.code,
      name: branch.name,
      changes: Object.keys(out),
      ...(wasActive !== (branch.active !== false) ? { active: branch.active !== false } : {}),
    });
    res.json(toClientBranch(branch));
  } catch (error) {
    if (error?.code === 11000) return duplicateCode(res);
    console.error("Error updating branch:", error);
    res.status(500).json({ message: "Error updating branch" });
  }
});

router.delete("/:id", hmsAdminOnly, async (req, res) => {
  try {
    const branch = await findBranch(req);
    if (!branch) return res.status(404).json({ message: "Branch not found" });
    if (branch.isDefault) {
      return res.status(400).json({ message: "The main branch cannot be deleted" });
    }

    const hid = hospitalObjectId(req);
    const checks = branchModels(req.tenantDb).map((model) => model.exists({ hospitalId: hid, branchId: branch._id }));
    checks.push(req.tenantDb.model("Staff").exists({ hospitalId: hid, branchIds: branch._id }));
    const used = (await acrossBranches(() => Promise.all(checks))).some(Boolean);
    if (used) {
      return res.status(409).json({
        code: "BRANCH_IN_USE",
        message:
          "This branch already has records or staff, so it cannot be deleted. Close it instead.",
      });
    }

    await branch.deleteOne();
    invalidateBranchCache(req.hospitalId);
    invalidateStaffBranches();
    await writeAuditLog(req, "branch.delete", null, {
      branchId: String(branch._id),
      code: branch.code,
      name: branch.name,
    });
    res.json({ message: "Branch deleted" });
  } catch (error) {
    console.error("Error deleting branch:", error);
    res.status(500).json({ message: "Error deleting branch" });
  }
});

module.exports = router;
