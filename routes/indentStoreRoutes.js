const { rangeStart, rangeEnd } = require("../utils/localDate");
const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");

applyTenantEntitlements(router, { moduleKey: "indent" });

// Get all indents
router.get("/", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indents = await IndentStore.find({ hospitalId: req.hospitalId });
    res.json(indents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


// Create indent
router.post("/", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indent = new IndentStore({ ...req.body, hospitalId: req.hospitalId });
    const newIndent = await indent.save();
    res.status(201).json(newIndent);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update indent
router.put("/:id", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    // Whose request it is never changes.
    const { _id, hospitalId, indentId, patientId, ...changes } = req.body || {};
    const indent = await IndentStore.findOneAndUpdate(
      { indentId: req.params.id, hospitalId: req.hospitalId },
      changes,
      { new: true }
    );
    if (!indent) {
      return res.status(404).json({ message: "Indent not found" });
    }
    res.json(indent);
  } catch (error) {
    console.error("Update error:", error);
    res.status(400).json({ message: error.message });
  }
});

// Delete indent
router.delete("/:id", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indent = await IndentStore.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!indent) {
      return res.status(404).json({ message: "Indent not found" });
    }
    res.json({ message: "Indent deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get indents by status
router.get("/status/:status", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indents = await IndentStore.find({
      status: req.params.status,
      hospitalId: req.hospitalId,
    });
    res.json(indents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get indents by department
router.get("/department/:department", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indents = await IndentStore.find({
      department: req.params.department,
      hospitalId: req.hospitalId,
    });
    res.json(indents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get indents by date range
router.get("/date-range", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const { startDate, endDate } = req.query;
    if ([startDate, endDate].some((d) => Number.isNaN(Date.parse(d)))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    const indents = await IndentStore.find({
      createdAt: {
        $gte: rangeStart(startDate),
        $lte: rangeEnd(endDate),
      },
      hospitalId: req.hospitalId,
    });
    res.json(indents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get indent by ID
router.get("/:id", async (req, res) => {
  try {
    const IndentStore = req.tenantDb.model("IndentStore");
    const indent = await IndentStore.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!indent) {
      return res.status(404).json({ message: "Indent not found" });
    }
    res.json(indent);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
