const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");

const { clean, emptyBed, wardNamed, wardProblem } = require("../utils/wardRules");

const { acrossBranches } = require("../utils/tenantContext");

applyTenantEntitlements(router, { moduleKey: "ipd" });

// Get all wards
router.get("/", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const wards = await Ward.find(
      applyBranchFilter(req, { hospitalId: req.hospitalId }),
    ).sort({
      wardName: 1,
    });
    res.json(wards);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get ward by type (before /:id)
router.get("/type/:type", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const wards = await Ward.find(
      applyBranchFilter(req, {
        type: req.params.type,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(wards);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get ward by status
router.get("/status/:status", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const wards = await Ward.find(
      applyBranchFilter(req, {
        status: req.params.status,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(wards);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get ward by ID
router.get("/:id", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const ward = await Ward.findOne({
      wardId: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!ward) {
      return res.status(404).json({ message: "Ward not found" });
    }
    res.json(ward);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create new ward
router.post("/", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    if (req.body?.wardId && (await acrossBranches(() => Ward.exists({ wardId: req.body.wardId, hospitalId: req.hospitalId })))) {
      return res.status(409).json({ message: "A ward with this ID already exists." });
    }
    const problem = wardProblem(req.body || {}, { creating: true });
    if (problem) return res.status(400).json({ message: problem });
    const branchWards = applyBranchFilter(req, { hospitalId: req.hospitalId });
    if (await wardNamed(Ward, branchWards, req.body.wardName)) {
      return res.status(409).json({ message: `There is already a ward called ${clean(req.body.wardName)}. Choose another name.` });
    }
    const ward = new Ward({
      ...req.body,
      wardName: clean(req.body.wardName),
      // Patients come into a bed only by admission or transfer.
      beds: req.body.beds.map(emptyBed),
      hospitalId: req.hospitalId,
    });
    const newWard = await ward.save();
    res.status(201).json(newWard);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update ward
router.put("/:id", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const match = { wardId: req.params.id, hospitalId: req.hospitalId };
    const problem = wardProblem(req.body || {});
    if (problem) return res.status(400).json({ message: problem });
    let ward = null;
    let renamedFrom = "";
    // Occupancy is owned by admissions; a ward edit never changes it.
    for (let attempt = 0; attempt < 5 && !ward; attempt += 1) {
      const current = await Ward.findOne(match).lean();
      if (!current) break;
      const changes = { ...req.body };
      delete changes.wardId;
      delete changes.hospitalId;
      if (changes.wardName !== undefined) {
        changes.wardName = clean(changes.wardName);
        renamedFrom = changes.wardName !== current.wardName ? current.wardName : "";
        if (
          changes.wardName.toLowerCase() !== clean(current.wardName).toLowerCase() &&
          (await wardNamed(Ward, applyBranchFilter(req, { hospitalId: req.hospitalId }), changes.wardName, current.wardId))
        ) {
          return res.status(409).json({ message: `There is already a ward called ${changes.wardName}. Choose another name.` });
        }
      }
      if (Array.isArray(changes.beds)) {
        const occupied = (current.beds || []).filter((b) => b.status === "Occupied");
        const kept = new Set(changes.beds.map((b) => String(b.bed)));
        const removed = occupied.find((b) => !kept.has(String(b.bed)));
        if (removed) {
          return res.status(409).json({ message: `Bed ${removed.bed} is occupied and cannot be removed.` });
        }
        const held = new Map(occupied.map((b) => [String(b.bed), b]));
        changes.beds = changes.beds.map((b) =>
          held.has(String(b.bed))
            ? held.get(String(b.bed))
            : emptyBed(b),
        );
      }
      ward = await Ward.findOneAndUpdate(
        current.updatedAt ? { ...match, updatedAt: current.updatedAt } : match,
        changes,
        { new: true },
      );
    }
    if (!ward) {
      return res.status(404).json({ message: "Ward not found" });
    }
    if (renamedFrom) {
      await req.tenantDb.model("IPAdmission").updateMany(
        { hospitalId: req.hospitalId, wardId: ward.wardId, patient_status: "Admitted" },
        { $set: { wardName: ward.wardName } },
      );
    }
    res.json(ward);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Delete ward
router.delete("/:id", async (req, res) => {
  try {
    const Ward = req.tenantDb.model("Ward");
    const match = { wardId: req.params.id, hospitalId: req.hospitalId };
    const current = await Ward.findOne(match).lean();
    const inUse =
      current &&
      ((current.beds || []).some(
        (bed) => bed.UMRNo || /occupied/i.test(bed.status || ""),
      ) ||
        (await req.tenantDb.model("IPAdmission").exists({
          hospitalId: req.hospitalId,
          wardId: req.params.id,
          patient_status: "Admitted",
        })));
    if (inUse) {
      return res.status(409).json({
        message: "Patients are still in this ward. Move or discharge them first.",
      });
    }
    const ward = await Ward.findOneAndDelete(match);
    if (!ward) {
      return res.status(404).json({ message: "Ward not found" });
    }
    res.json({ message: "Ward deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
