const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { editable } = require("../utils/insuranceInput");

applyTenantEntitlements(router, { moduleKey: "insurance" });

const DEFAULT_SETTINGS = {
  defaultCoveragePercentage: 80,
  defaultCoverageLimit: 0,
  defaultProcessingTime: "7-10 days",
  autoCalculateInsurance: true,
  requirePolicyNumber: true,
  requiredDocuments: [
    "Insurance Card",
    "Policy Document",
    "ID Proof",
  ],
  optionalDocuments: [
    "Previous Medical Records",
    "Discharge Summary",
    "Prescription Details",
  ],
};

/** Values as they will be saved; throws with a message to show. */
function settingsValues(body) {
  const values = editable(body);
  const number = (key, max, label) => {
    if (values[key] === undefined) return;
    values[key] = Number(values[key]);
    if (!(values[key] >= 0 && values[key] <= max)) throw new Error(label);
  };
  number("defaultCoveragePercentage", 100, "The default cover must be between 0 and 100%");
  number("defaultCoverageLimit", 1e9, "The default limit cannot be negative");
  const seen = new Set();
  for (const key of ["requiredDocuments", "optionalDocuments"]) {
    if (!Array.isArray(values[key])) continue;
    values[key] = values[key]
      .map((name) => String(name || "").trim().slice(0, 100))
      .filter((name) => name && !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase()));
  }
  return values;
}

router.get("/", async (req, res) => {
  try {
    const InsuranceSettings = req.tenantDb.model("InsuranceSettings");
    let settings = await InsuranceSettings.findOne({
      hospitalId: req.hospitalId,
    });
    if (!settings) {
      return res.json({ ...DEFAULT_SETTINGS, _defaults: true });
    }
    res.json(settings.toObject());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.put("/", async (req, res) => {
  try {
    const InsuranceSettings = req.tenantDb.model("InsuranceSettings");
    const settings = await InsuranceSettings.findOneAndUpdate(
      { hospitalId: req.hospitalId },
      { ...settingsValues(req.body), hospitalId: req.hospitalId },
      { new: true, upsert: true, runValidators: true },
    );
    res.json(settings);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

module.exports = router;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
