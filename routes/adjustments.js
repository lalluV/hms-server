const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { stockScope } = require("../utils/branchScope");
const { moveStock } = require("../utils/pharmacyStock");
const { acrossBranches } = require("../utils/tenantContext");

applyTenantEntitlements(router, { moduleKey: "pharmacy" });

function adjustmentLookup(id, hospitalId) {
  const base = { hospitalId };
  if (mongoose.Types.ObjectId.isValid(id)) {
    return { ...base, _id: id };
  }
  return { ...base, reference: id };
}

async function nextReference(Adjustment, hospitalId) {
  // Follow the highest number, not the count, which repeats after a delete.
  const [last] = await acrossBranches(() =>
    Adjustment.find({ hospitalId, reference: /^ADJ-\d+$/ }).sort({ reference: -1 }).limit(1).lean(),
  );
  const next = Number(last?.reference.slice(4) || 0) + 1;
  return `ADJ-${String(next).padStart(5, "0")}`;
}

router.get("/", async (req, res) => {
  try {
    const Adjustment = req.tenantDb.model("Adjustment");
    const adjustments = await Adjustment.find({ hospitalId: req.hospitalId, module: { $ne: "lab" } })
      .sort({ createdAt: -1 })
      .lean();
    res.json(adjustments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const Adjustment = req.tenantDb.model("Adjustment");
    const adjustment = await Adjustment.findOne(
      adjustmentLookup(req.params.id, req.hospitalId),
    ).lean();
    if (!adjustment) {
      return res.status(404).json({ message: "Adjustment not found" });
    }
    res.json(adjustment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/** Counted lines name a batch and how far its stock moves. */
const adjustmentMoves = (items = []) =>
  items.map((i) => ({
    item_code: i.item_code,
    name: i.name || i.description,
    batch_no: i.batch_no,
    quantity: (i.type === "Deduction" ? -1 : 1) * Math.abs(Number(i.quantities)),
    allowExpired: true,
  }));

router.post("/", async (req, res) => {
  let undoStock = null;
  try {
    if (req.body.moveStock) {
      const { filter, where } = await stockScope(req);
      undoStock = await moveStock(
        req.tenantDb.model("PharmacyInventory"),
        filter,
        adjustmentMoves(req.body.items),
        where,
      );
    }
    const Adjustment = req.tenantDb.model("Adjustment");
    const reference =
      req.body.reference ||
      (await nextReference(Adjustment, req.hospitalId));
    const adjustment = new Adjustment({
      ...req.body,
      reference,
      hospitalId: req.hospitalId,
    });
    const saved = await adjustment.save();
    res.status(201).json(saved);
  } catch (error) {
    if (undoStock) await undoStock().catch((e) => console.error("Undo after a failed adjustment did not finish:", e.message));
    res.status(error.status || 400).json({ message: error.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const Adjustment = req.tenantDb.model("Adjustment");
    const { hospitalId, _id, ...updates } = req.body;
    const adjustment = await Adjustment.findOneAndUpdate(
      adjustmentLookup(req.params.id, req.hospitalId),
      updates,
      { new: true, runValidators: true },
    );
    if (!adjustment) {
      return res.status(404).json({ message: "Adjustment not found" });
    }
    res.json(adjustment);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const Adjustment = req.tenantDb.model("Adjustment");
    const adjustment = await Adjustment.findOneAndDelete(
      adjustmentLookup(req.params.id, req.hospitalId),
    );
    if (!adjustment) {
      return res.status(404).json({ message: "Adjustment not found" });
    }
    res.json({ message: "Adjustment deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
