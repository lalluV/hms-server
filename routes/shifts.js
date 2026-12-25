const { byIdOr } = require("../utils/reference");
const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");

const { shiftMember } = require("../utils/staffRecords");
const { handle, refuse } = require("../utils/routeHelpers");

applyTenantEntitlements(router, { moduleKey: "hr" });

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The first shifts are stored as "NoonShifts" and shown as "Noon shift": both are one name. */
const nameKey = (name) => String(name || "").toLowerCase().replace(/[\s_-]+/g, "").replace(/s$/, "");

/** Checks a shift's name and times. With `current`, only what was sent is checked. */
async function checkShift(req, current = null) {
  const { shiftName, startTime, endTime } = req.body || {};
  const shift = {};
  if (!current || shiftName !== undefined) {
    shift.shiftName = String(shiftName ?? "").trim().replace(/\s+/g, " ");
    if (!shift.shiftName) throw refuse(400, "Enter the shift name");
    if (shift.shiftName.length > 40) throw refuse(400, "The shift name is too long");
    const others = await req.tenantDb.model("Shift")
      .find({ hospitalId: req.hospitalId, ...(current ? { _id: { $ne: current._id } } : {}) }).select("shiftName").lean();
    const same = others.some((other) => nameKey(other.shiftName) === nameKey(shift.shiftName));
    if (same) throw refuse(409, "There is already a shift with this name");
  }
  if (!current || startTime !== undefined) shift.startTime = startTime;
  if (!current || endTime !== undefined) shift.endTime = endTime;
  const start = shift.startTime ?? current?.startTime, end = shift.endTime ?? current?.endTime;
  if (!TIME.test(start) || !TIME.test(end)) throw refuse(400, "Choose a start and an end time");
  if (start === end) throw refuse(400, "The start and end time cannot be the same");
  return shift;
}

/** The person as they are on the staff list now. */
async function memberFor(req, employeeId) {
  const staff = await req.tenantDb.model("Staff").findOne(byIdOr("id", employeeId, req.hospitalId)).lean();
  if (!staff) throw refuse(404, "This employee was not found");
  if (staff.active === false) throw refuse(400, `${staff.name} is inactive`);
  return shiftMember(staff);
}

function generateShiftId() {
  return `shift_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function findShiftByIdentifier(Shift, identifier, hospitalId) {
  if (!identifier) return null;
  const idStr = String(identifier).trim();
  const or = [{ id: idStr }, { shiftName: idStr }];
  if (mongoose.Types.ObjectId.isValid(idStr) && String(new mongoose.Types.ObjectId(idStr)) === idStr) {
    or.push({ _id: new mongoose.Types.ObjectId(idStr) });
  }
  return Shift.findOne({ hospitalId, $or: or });
}

async function pullEmployeeFromAllShifts(Shift, employeeId, hospitalId) {
  await Shift.updateMany(
    { hospitalId, "employees.id": employeeId },
    { $pull: { employees: { id: employeeId } } },
  );
}

// Get all shifts
router.get("/", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const shifts = await Shift.find({ hospitalId: req.hospitalId });
    res.json(shifts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


// Create new shift
router.post("/", handle("The shift could not be added.", async (req, res) => {
  const shift = await checkShift(req);
  const saved = await req.tenantDb.model("Shift").create({
    ...shift,
    id: String(req.body.id || generateShiftId()),
    hospitalId: req.hospitalId,
    employees: Array.isArray(req.body.employees) ? req.body.employees : [],
  });
  res.status(201).json(saved);
}));

// Change a shift's name or times
router.put("/:id", handle("The shift could not be changed.", async (req, res) => {
  const Shift = req.tenantDb.model("Shift");
  const existing = await findShiftByIdentifier(Shift, req.params.id, req.hospitalId);
  if (!existing) throw refuse(404, "Shift not found");
  const shift = await Shift.findOneAndUpdate(
    { _id: existing._id, hospitalId: req.hospitalId },
    { $set: await checkShift(req, existing) },
    { new: true },
  );
  if (shift.shiftName !== existing.shiftName) {
    await req.tenantDb.model("Leave").updateMany(
      { hospitalId: req.hospitalId, shiftName: existing.shiftName },
      { $set: { shiftName: shift.shiftName } },
    );
  }
  res.json(shift);
}));

// Delete shift
router.delete("/:id", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const shift = await findShiftByIdentifier(Shift, req.params.id, req.hospitalId);
    if (!shift) {
      return res.status(404).json({ message: "Shift not found" });
    }
    const removed = await Shift.findOneAndDelete({ _id: shift._id, hospitalId: req.hospitalId, "employees.0": { $exists: false } });
    if (!removed) {
      return res.status(409).json({ message: "Move or remove the employees in this shift first" });
    }
    res.json({ message: "Shift deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Shifts repeat every day, so every shift falls in any date range.
router.get("/date-range", handle("Shifts could not be loaded.", async (req, res) => {
  res.json(await req.tenantDb.model("Shift").find({ hospitalId: req.hospitalId }).lean());
}));

// Initialize default shifts
router.post("/initialize", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    // Check if shifts already exist
    const existingShifts = await Shift.find({ hospitalId: req.hospitalId });

    if (existingShifts.length > 0) {
      return res.json({
        message: "Shifts already initialized",
        shifts: existingShifts,
      });
    }

    // Create default shifts
    const defaultShifts = [
      {
        id: "1",
        shiftName: "EarlyShifts",
        startTime: "06:00",
        endTime: "14:00",
        employees: [],
      },
      {
        id: "2",
        shiftName: "NoonShifts",
        startTime: "14:00",
        endTime: "22:00",
        employees: [],
      },
      {
        id: "3",
        shiftName: "NightShifts",
        startTime: "22:00",
        endTime: "06:00",
        employees: [],
      },
    ];

    // Upserts, so two calls at once cannot collide on the unique shift id.
    await Shift.bulkWrite(
      defaultShifts.map((s) => ({
        updateOne: {
          filter: { hospitalId: req.hospitalId, id: s.id },
          update: { $setOnInsert: { ...s, hospitalId: req.hospitalId } },
          upsert: true,
        },
      })),
    );
    const createdShifts = await Shift.find({ hospitalId: req.hospitalId });
    res
      .status(201)
      .json({ message: "Default shifts initialized", shifts: createdShifts });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Assign employee to shift
router.post("/:shiftId/assign-employee", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const { shiftId } = req.params;
    const { employee } = req.body;

    if (!employee || !employee.id) {
      return res.status(400).json({ message: "Employee data is required" });
    }

    const target = await findShiftByIdentifier(Shift, shiftId, req.hospitalId);
    if (!target) {
      return res.status(404).json({ message: "Shift not found" });
    }

    const member = await memberFor(req, employee.id);
    await pullEmployeeFromAllShifts(Shift, member.id, req.hospitalId);

    await Shift.findOneAndUpdate(
      { _id: target._id, hospitalId: req.hospitalId, "employees.id": { $ne: member.id } },
      { $push: { employees: member } },
      { new: true },
    );

    const allShifts = await Shift.find({ hospitalId: req.hospitalId });
    res.json(allShifts);
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
});

// Remove employee from shift
router.delete("/:shiftId/remove-employee/:employeeId", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const { shiftId, employeeId } = req.params;

    const shift = await findShiftByIdentifier(
      Shift,
      shiftId,
      req.hospitalId,
    );
    if (!shift) {
      return res.status(404).json({ message: "Shift not found" });
    }

    await Shift.findOneAndUpdate(
      { _id: shift._id, hospitalId: req.hospitalId },
      { $pull: { employees: { id: employeeId } } },
      { new: true },
    );

    const allShifts = await Shift.find({ hospitalId: req.hospitalId });
    res.json(allShifts);
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
});

// Move employee between shifts (fromShiftName optional when unassigned)
router.post("/move-employee", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const { employee, fromShiftName, toShiftName } = req.body;

    if (!employee?.id || !toShiftName) {
      return res.status(400).json({
        message: "Employee and toShiftName are required",
      });
    }

    if (fromShiftName && fromShiftName === toShiftName) {
      const allShifts = await Shift.find({ hospitalId: req.hospitalId });
      return res.json(allShifts);
    }

    if (!(await Shift.exists({ shiftName: toShiftName, hospitalId: req.hospitalId }))) {
      return res.status(404).json({ message: "Target shift not found" });
    }
    const member = await memberFor(req, employee.id);
    await pullEmployeeFromAllShifts(Shift, member.id, req.hospitalId);
    await Shift.findOneAndUpdate(
      { shiftName: toShiftName, hospitalId: req.hospitalId, "employees.id": { $ne: member.id } },
      { $push: { employees: member } },
    );

    const allShifts = await Shift.find({ hospitalId: req.hospitalId });
    res.json(allShifts);
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
});

// Get shift by ID
router.get("/:id", async (req, res) => {
  try {
    const Shift = req.tenantDb.model("Shift");
    const shift = await Shift.findOne(byIdOr("id", req.params.id, req.hospitalId));
    if (!shift) {
      return res.status(404).json({ message: "Shift not found" });
    }
    res.json(shift);
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
});

module.exports = router;
