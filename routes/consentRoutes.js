const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { staffName } = require("../utils/staffName");

applyTenantEntitlements(router, { moduleKey: "consents" });

// Consent routes
router.post("/", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    const consent = new Consent({
      ...req.body,
      hospitalId: req.hospitalId,
      uploadedBy: await staffName(req),
    });
    await consent.save();
    res.status(201).json(consent);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    const consents = await Consent.find({ hospitalId: req.hospitalId, status: { $ne: "voided" } });
    res.json(consents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    const consent = await Consent.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!consent) {
      return res.status(404).json({ message: "Consent not found" });
    }
    res.json(consent);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get("/patient/:patientId", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    const consents = await Consent.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
      status: { $ne: "voided" },
    });
    res.json(consents);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    // A signed consent keeps its patient, file and type; only notes can change.
    const patch = {};
    if (typeof req.body?.notes === "string") patch.notes = req.body.notes;
    if (!Object.keys(patch).length) {
      return res.status(400).json({ message: "Only the notes of a consent can be changed." });
    }
    const consent = await Consent.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId, status: { $ne: "voided" } },
      { $set: patch },
      { new: true }
    );
    if (!consent) {
      return res.status(404).json({ message: "Consent not found" });
    }
    res.json(consent);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const Consent = req.tenantDb.model("Consent");
    // Never erased: the record is voided with who did it and why.
    const consent = await Consent.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId, status: { $ne: "voided" } },
      {
        $set: {
          status: "voided",
          voidedAt: new Date().toISOString(),
          voidedBy: await staffName(req),
          voidReason: String(req.body?.reason || req.query?.reason || "Removed from the chart").slice(0, 300),
        },
      },
      { new: true }
    );
    if (!consent) {
      return res.status(404).json({ message: "Consent not found" });
    }
    res.json({ message: "Consent deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
