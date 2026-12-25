const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");

const { raisedBy } = require("../utils/staffName");
const { handle, refuse } = require("../utils/routeHelpers");
const { escapeRegex } = require("../utils/text");

applyTenantEntitlements(router, { moduleKey: "hr" });

const FIELDS = ["name", "department_code", "hod_name", "description", "type"];
const tidy = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

/** Checks a department. The head is optional; the name must be the only one. */
async function checkDepartment(req, current = null) {
  const department = {};
  for (const key of FIELDS) if (req.body?.[key] !== undefined) department[key] = tidy(req.body[key]);
  if (!current || department.name !== undefined) {
    if (!department.name) throw refuse(400, "Enter the department name");
    if (department.name.length > 80) throw refuse(400, "The department name is too long");
    const same = await req.tenantDb.model("Department").exists({
      hospitalId: req.hospitalId,
      name: { $regex: `^\\s*${escapeRegex(department.name)}\\s*$`, $options: "i" },
      ...(current ? { _id: { $ne: current._id } } : {}),
    });
    if (same) throw refuse(409, "There is already a department with this name");
  }
  return department;
}

// Get all departments
router.get("/", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const departments = await Department.find({ hospitalId: req.hospitalId });
    res.json(departments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get department by ID
router.get("/:id", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const department = await Department.findById(req.params.id);
    if (!department) {
      return res.status(404).json({ message: "Department not found" });
    }
    res.json(department);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create new department
router.post("/", handle("The department could not be added.", async (req, res) => {
  const department = await checkDepartment(req);
  res.status(201).json(await req.tenantDb.model("Department").create({
    ...department, modifiedBy: await raisedBy(req), hospitalId: req.hospitalId,
  }));
}));

// Update department
/** People of a department. A doctor without one counts under their specialization. */
const inDepartment = (req, name) => ({
  hospitalId: req.hospitalId,
  $or: [{ department: name }, { department: { $in: [null, ""] }, specialization: name }],
});

router.put("/:id", handle("The department could not be changed.", async (req, res) => {
  const Department = req.tenantDb.model("Department");
  const before = await Department.findById(req.params.id).lean();
  if (!before) throw refuse(404, "Department not found");
  const department = await Department.findByIdAndUpdate(
    before._id,
    { $set: await checkDepartment(req, before), $push: { modifiedBy: { $each: await raisedBy(req) } } },
    { new: true },
  );
  // Staff, shifts and leaves hold the department by name, so a new name goes to them too.
  if (department.name !== before.name) {
    const Staff = req.tenantDb.model("Staff");
    // A doctor's specialization is printed on prescriptions, so it stays as it is.
    await Staff.updateMany(inDepartment(req, before.name), { $set: { department: department.name } });
    await req.tenantDb.model("Leave").updateMany(
      { hospitalId: req.hospitalId, department: before.name },
      { $set: { department: department.name } },
    );
    await req.tenantDb.model("Shift").updateMany(
      { hospitalId: req.hospitalId, "employees.department": before.name },
      { $set: { "employees.$[one].department": department.name } },
      { arrayFilters: [{ "one.department": before.name }] },
    );
  }
  res.json(department);
}));

// Delete department
router.delete("/:id", handle("The department could not be deleted.", async (req, res) => {
  const Department = req.tenantDb.model("Department");
  const department = await Department.findById(req.params.id).lean();
  if (!department) throw refuse(404, "Department not found");
  const staff = await req.tenantDb.model("Staff").countDocuments(inDepartment(req, department.name));
  if (staff) throw refuse(409, `${staff} ${staff === 1 ? "employee is" : "employees are"} in this department. Move them first.`);
  await Department.findByIdAndDelete(department._id);
  res.json({ message: "Department deleted" });
}));

// Get departments by type
router.get("/type/:type", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const departments = await Department.find({
      type: req.params.type,
      hospitalId: req.hospitalId,
    });
    res.json(departments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get departments by status
router.get("/status/:status", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const departments = await Department.find({
      status: req.params.status,
      hospitalId: req.hospitalId,
    });
    res.json(departments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get departments by HOD
router.get("/hod/:hodName", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const departments = await Department.find({
      hod_name: req.params.hodName,
      hospitalId: req.hospitalId,
    });
    res.json(departments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Update department status
router.put("/:id/status", async (req, res) => {
  try {
    const Department = req.tenantDb.model("Department");
    const department = await Department.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status },
      { new: true }
    );
    if (!department) {
      return res.status(404).json({ message: "Department not found" });
    }
    res.json(department);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

module.exports = router;
