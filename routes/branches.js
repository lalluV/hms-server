const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { requirePermission, getActor } = require("../middleware/rolePermissions");
const { hasPermission } = require("../config/rolePermissions");
const { writeAuditLog } = require("../utils/auditLog");
const {
  getBranchModel,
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
 *   POST   /api/branches          branches.create
 *   PUT    /api/branches/:id      branches.update
 *   DELETE /api/branches/:id      branches.delete (only unused, non-default)
 */
applyTenantEntitlements(router, { moduleKey: "core", useAuth: "flexible" });

// Models whose records reference a branch (see utils/branchScope.branchFieldPlugin).
const BRANCH_SCOPED_MODELS = [
  "Prescription",
  "Appointment",
  "IPAdmission",
  "Ward",
  "DiagnosticsReceipt",
  "PharmacyReceipt",
  "PharmacyInventory",
  "LabInventory",
  "Expense",
  "AdvanceReceipt",
];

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
  const name = str(body?.name, 120);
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
  else if (phone !== undefined) out.phone = phone;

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

    res.json(list.map(toClientBranch));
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

router.post("/", requirePermission("branches.create"), async (req, res) => {
  try {
    const { out, errors } = parseBranchBody(req.body, { partial: false });
    if (errors.length) return res.status(400).json({ message: errors[0], errors });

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

    const { out, errors } = parseBranchBody(req.body, { partial: true });
    if (errors.length) return res.status(400).json({ message: errors[0], errors });
    if (branch.isDefault && out.active === false) {
      return res.status(400).json({ message: "The main branch cannot be deactivated" });
    }

    branch.set(out);
    await branch.save();
    invalidateBranchCache(req.hospitalId);
    await writeAuditLog(req, "branch.update", null, {
      branchId: String(branch._id),
      changes: Object.keys(out),
    });
    res.json(toClientBranch(branch));
  } catch (error) {
    if (error?.code === 11000) return duplicateCode(res);
    console.error("Error updating branch:", error);
    res.status(500).json({ message: "Error updating branch" });
  }
});

router.delete("/:id", requirePermission("branches.delete"), async (req, res) => {
  try {
    const branch = await findBranch(req);
    if (!branch) return res.status(404).json({ message: "Branch not found" });
    if (branch.isDefault) {
      return res.status(400).json({ message: "The main branch cannot be deleted" });
    }

    const hid = hospitalObjectId(req);
    const checks = BRANCH_SCOPED_MODELS.filter((name) => req.tenantDb.models[name]).map(
      (name) => req.tenantDb.model(name).exists({ hospitalId: hid, branchId: branch._id }),
    );
    checks.push(req.tenantDb.model("Staff").exists({ hospitalId: hid, branchIds: branch._id }));
    const used = (await Promise.all(checks)).some(Boolean);
    if (used) {
      return res.status(409).json({
        code: "BRANCH_IN_USE",
        message:
          "This branch has records or assigned staff. Deactivate it instead of deleting.",
      });
    }

    await branch.deleteOne();
    invalidateBranchCache(req.hospitalId);
    invalidateStaffBranches();
    await writeAuditLog(req, "branch.delete", null, {
      branchId: String(branch._id),
      code: branch.code,
    });
    res.json({ message: "Branch deleted" });
  } catch (error) {
    console.error("Error deleting branch:", error);
    res.status(500).json({ message: "Error deleting branch" });
  }
});

module.exports = router;
