const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { editable, withCompany } = require("../utils/insuranceInput");

applyTenantEntitlements(router, { moduleKey: "insurance" });

/** Values no tariff can have. */
function tariffProblem(t = {}) {
  for (const [key, value] of Object.entries(t)) {
    if (!/coverage|deductible/i.test(key) || value === "" || value === null) continue;
    if (!Number.isFinite(Number(value))) return "Coverage and deductible must be numbers";
    if (Number(value) < 0) return "Coverage and deductible cannot be negative";
    if (/percentage$/i.test(key) && Number(value) > 100) return "Coverage cannot exceed 100%";
  }
  if (t.validityFrom && t.validityTo && String(t.validityTo) < String(t.validityFrom)) {
    return "The end date is before the start date";
  }
  return null;
}

// Get all insurance tariffs
router.get("/", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const tariffs = await InsuranceTariff.find({ hospitalId: req.hospitalId });
    res.json(tariffs);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get insurance tariff by ID
router.get("/:id", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const tariff = await InsuranceTariff.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!tariff) return res.status(404).json({ message: "Tariff not found" });
    res.json(tariff);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create insurance tariff
router.post("/", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const values = editable(req.body);
    const problem = tariffProblem(values) || (await withCompany(req, values, true));
    if (problem) return res.status(400).json({ message: problem });
    const tariff = new InsuranceTariff({
      ...values,
      hospitalId: req.hospitalId,
    });
    const newTariff = await tariff.save();
    res.status(201).json(newTariff);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update insurance tariff
router.put("/:id", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const values = editable(req.body);
    const problem = tariffProblem(values) || (await withCompany(req, values, false));
    if (problem) return res.status(400).json({ message: problem });
    const tariff = await InsuranceTariff.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId },
      values,
      { new: true }
    );
    if (!tariff) return res.status(404).json({ message: "Tariff not found" });
    res.json(tariff);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Delete insurance tariff
router.delete("/:id", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const tariff = await InsuranceTariff.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!tariff) return res.status(404).json({ message: "Tariff not found" });
    res.json({ message: "Tariff deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get tariffs by companyId
router.get("/company/:companyId", async (req, res) => {
  try {
    const InsuranceTariff = req.tenantDb.model("InsuranceTariff");
    const tariffs = await InsuranceTariff.find({
      companyId: req.params.companyId,
      hospitalId: req.hospitalId,
    });
    res.json(tariffs);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
