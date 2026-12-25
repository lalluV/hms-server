const { rangeStart, rangeEnd } = require("../utils/localDate");
const { byIdOr } = require("../utils/reference");
const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { handle, refuse } = require("../utils/routeHelpers");
const { key, listed } = require("../utils/serviceBills");
const { raisedBy } = require("../utils/staffName");
const { leaveBranchList, rejoinBranchList } = require("../utils/branchPrices");
const { escapeRegex } = require("../utils/text");

applyTenantEntitlements(router, { moduleKey: "clinical" });

// Get all nurse descriptions
router.get("/", async (req, res) => {
  try {
    const NurseDesc = req.tenantDb.model("NurseDesc");
    const descriptions = await NurseDesc.find(listed(req.hospitalId)).sort({ name: 1 }).collation({ locale: "en" });
    res.json(descriptions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get descriptions by date range
router.get("/date-range", async (req, res) => {
  try {
    const NurseDesc = req.tenantDb.model("NurseDesc");
    const { startDate, endDate } = req.query;
    if ([startDate, endDate].some((d) => Number.isNaN(Date.parse(d)))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    const descriptions = await NurseDesc.find({
      date: {
        $gte: rangeStart(startDate),
        $lte: rangeEnd(endDate),
      },
      hospitalId: req.hospitalId,
    });
    res.json(descriptions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get nurse description by ID
router.get("/:id", async (req, res) => {
  try {
    const NurseDesc = req.tenantDb.model("NurseDesc");
    const description = await NurseDesc.findOne(byIdOr("id", req.params.id, req.hospitalId));
    if (!description) {
      return res.status(404).json({ message: "Nurse description not found" });
    }
    res.json(description);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

const MAX_PRICE = 1e7;
const text = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

/** A service as it may be saved, or the plain reason it cannot. */
function serviceFields(body = {}) {
  const name = text(body.name);
  if (name.length < 2) throw refuse(400, "Enter the name of the service");
  if (name.length > 120) throw refuse(400, "The name is too long");
  const category = text(body.category);
  if (!category) throw refuse(400, "Choose service or procedure");
  const rate = typeof body.rate === "string" && !body.rate.trim() ? NaN : Number(body.rate);
  if (!(rate >= 0) || rate > MAX_PRICE) throw refuse(400, "Enter a price of ₹0 or more");
  return { name, category: category.slice(0, 60), sub_category: text(body.sub_category).slice(0, 60), rate: Math.round(rate * 100) / 100 };
}

/** The same name twice makes staff pick the wrong price. */
async function nameIsFree(req, name, exceptId) {
  const rows = await req.tenantDb.model("NurseDesc").find(listed(req.hospitalId)).select("name").lean();
  if (rows.some((row) => key(row.name) === key(name) && String(row._id) !== String(exceptId))) {
    throw refuse(409, `${name} is already on the price list`);
  }
}

/** A short code from the name, e.g. "Wound dressing" is WOU-001. */
async function nextCode(NurseDesc, hospitalId, name) {
  const letters = (name.toUpperCase().replace(/[^A-Z0-9]/g, "") || "SRV").slice(0, 3).padEnd(3, "X");
  const used = new Set(await NurseDesc.distinct("service_code", { hospitalId }));
  for (let n = 1; ; n += 1) {
    const code = `${letters}-${String(n).padStart(3, "0")}`;
    if (!used.has(code)) return code;
  }
}

// Add a service to the price list
router.post("/", handle("The service could not be saved.", async (req, res) => {
  const NurseDesc = req.tenantDb.model("NurseDesc");
  const fields = serviceFields(req.body);
  await nameIsFree(req, fields.name);
  // Removed in this branch earlier: back on its list, with the price given now.
  const again = await rejoinBranchList(NurseDesc, {
    ...listed(req.hospitalId), name: { $regex: `^\\s*${escapeRegex(fields.name).replace(/ /g, "\\s+")}\\s*$`, $options: "i" },
  });
  if (again) {
    again.set({ ...fields, modifiedBy: await raisedBy(req) });
    return res.status(201).json(await again.save());
  }
  const typed = text(req.body?.service_code).toUpperCase().slice(0, 30);
  if (typed && (await NurseDesc.exists({ hospitalId: req.hospitalId, service_code: typed, active: { $ne: false } }))) {
    throw refuse(409, `The code ${typed} is already used`);
  }
  const saved = await NurseDesc.create({
    ...fields, service_code: typed || (await nextCode(NurseDesc, req.hospitalId, fields.name)),
    active: true, modifiedBy: await raisedBy(req), hospitalId: req.hospitalId,
  });
  res.status(201).json(saved);
}));

// Change a service. Bills already made keep the old name and price.
router.put("/:id", handle("The service could not be saved.", async (req, res) => {
  const NurseDesc = req.tenantDb.model("NurseDesc");
  const service = await NurseDesc.findOne({ ...byIdOr("id", req.params.id, req.hospitalId), active: { $ne: false } });
  if (!service) throw refuse(404, "This service is no longer on the price list");
  const fields = serviceFields({ ...service.toObject(), ...req.body });
  if (key(fields.name) !== key(service.name)) await nameIsFree(req, fields.name, service._id);
  service.set({ ...fields, modifiedBy: await raisedBy(req) });
  res.json(await service.save());
}));

// Take a service off the price list. Old bills still show it.
router.delete("/:id", handle("The service could not be removed.", async (req, res) => {
  const NurseDesc = req.tenantDb.model("NurseDesc");
  const service = await NurseDesc.findOne({ ...byIdOr("id", req.params.id, req.hospitalId), active: { $ne: false } }).select("name").lean();
  if (!service) throw refuse(404, "This service is no longer on the price list");
  // Only off this branch's list, unless no other branch has it any more.
  if (!(await leaveBranchList(NurseDesc, service._id))) {
    await NurseDesc.updateOne({ _id: service._id }, { $set: { active: false, modifiedBy: await raisedBy(req) } });
  }
  res.json({ message: `${service.name} is off the price list` });
}));

// Get descriptions by nurse ID
router.get("/nurse/:nurseId", async (req, res) => {
  try {
    const NurseDesc = req.tenantDb.model("NurseDesc");
    const descriptions = await NurseDesc.find({
      nurseId: req.params.nurseId,
      hospitalId: req.hospitalId,
    });
    res.json(descriptions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get descriptions by patient ID
router.get("/patient/:patientId", async (req, res) => {
  try {
    const NurseDesc = req.tenantDb.model("NurseDesc");
    const descriptions = await NurseDesc.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    res.json(descriptions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
