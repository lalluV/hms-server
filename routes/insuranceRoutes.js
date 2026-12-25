const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { editable } = require("../utils/insuranceInput");
const { escapeRegex } = require("../utils/text");

applyTenantEntitlements(router, { moduleKey: "insurance" });

/** The company as it will be saved, or an error to show. */
async function companyValues(req, id) {
  const refuse = (status, message) => Object.assign(new Error(message), { status });
  const values = editable(req.body);
  if (!id || values.name !== undefined) {
    values.name = String(values.name || "").trim();
    if (!values.name) throw refuse(400, "Enter the company name");
    const same = await req.tenantDb.model("InsuranceCompany").exists({
      hospitalId: req.hospitalId,
      name: { $regex: `^${escapeRegex(values.name)}$`, $options: "i" },
      ...(id ? { _id: { $ne: id } } : {}),
    });
    if (same) throw refuse(409, "This company is already in the list");
  }
  if (values.status !== undefined && !["active", "inactive"].includes(values.status)) {
    throw refuse(400, "The status must be active or inactive");
  }
  return values;
}

// Get all insurance companies
router.get("/", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const companies = await InsuranceCompany.find({
      hospitalId: req.hospitalId,
    }).sort({ name: 1 });
    res.json(companies);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get insurance company by ID
router.get("/:id", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const company = await InsuranceCompany.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!company) {
      return res.status(404).json({ message: "Insurance company not found" });
    }
    res.json(company);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create insurance company
router.post("/", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const company = new InsuranceCompany({
      ...(await companyValues(req)),
      hospitalId: req.hospitalId,
    });
    const newCompany = await company.save();
    res.status(201).json(newCompany);
  } catch (error) {
    res.status(error.status || 400).json({ message: error.message });
  }
});

// Update insurance company
router.put("/:id", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const values = await companyValues(req, req.params.id);
    const company = await InsuranceCompany.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId },
      values,
      { new: true }
    );
    if (!company) {
      return res.status(404).json({ message: "Insurance company not found" });
    }
    if (values.name) {
      // Tariffs and exclusions show the company's name too.
      await Promise.all(["InsuranceTariff", "InsuranceExclusion"].map((name) =>
        req.tenantDb.model(name).updateMany(
          { hospitalId: req.hospitalId, companyId: String(company._id) },
          { $set: { companyName: company.name } },
        )));
    }
    res.json(company);
  } catch (error) {
    res.status(error.status || 400).json({ message: error.message });
  }
});

// Delete insurance company
router.delete("/:id", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const id = String(req.params.id);
    const inUse = await Promise.all([
      req.tenantDb.model("InsuranceTariff").countDocuments({ hospitalId: req.hospitalId, companyId: id }),
      req.tenantDb.model("InsuranceExclusion").countDocuments({ hospitalId: req.hospitalId, companyId: id }),
      ...["IPAdmission", "Prescription"].map((name) =>
        req.tenantDb.model(name).countDocuments({ hospitalId: req.hospitalId, insurance_providerId: id })),
    ]);
    if (inUse.some((n) => n > 0)) {
      return res.status(409).json({
        message:
          "This company is used by patients, tariffs or exclusions. Mark it inactive instead.",
      });
    }
    const company = await InsuranceCompany.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!company) {
      return res.status(404).json({ message: "Insurance company not found" });
    }
    res.json({ message: "Insurance company deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get insurance companies by status
router.get("/status/:status", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const companies = await InsuranceCompany.find({
      status: req.params.status,
      hospitalId: req.hospitalId,
    });
    res.json(companies);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get insurance companies by type
router.get("/type/:type", async (req, res) => {
  try {
    const InsuranceCompany = req.tenantDb.model("InsuranceCompany");
    const companies = await InsuranceCompany.find({
      type: req.params.type,
      hospitalId: req.hospitalId,
    });
    res.json(companies);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
