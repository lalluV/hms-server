const express = require("express");
const router = express.Router();
const { byIdOr } = require("../utils/reference");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { handle, refuse } = require("../utils/routeHelpers");
const { getHospitalBranches } = require("../utils/branchScope");
const { escapeRegex } = require("../utils/text");
const { isWebLink } = require("../utils/hospitalDetails");
const { staffName } = require("../utils/staffName");
const { recordActivity } = require("../middleware/activityLogger");

applyTenantEntitlements(router, { moduleKey: "stamps" });

const DEPARTMENTS = [
  "Cardiology", "Neurology", "Orthopedics", "Pediatrics", "Emergency",
  "Radiology", "Laboratory", "Pharmacy", "Administration", "General",
];
const CATEGORIES = ["hospital", "department", "specialty", "approval", "verification"];
const text = (value) => (["string", "number"].includes(typeof value) ? String(value).trim().replace(/\s+/g, " ") : "");

/** Checks a stamp. With `current`, only what is being changed is checked. */
async function readStamp(req, current = null) {
  const body = req.body || {};
  const out = {};
  const errors = {};
  const has = (key) => !current || body[key] !== undefined;
  const same = (key) => current && text(body[key]) === String(current[key] ?? "").trim();
  if (has("name")) {
    out.name = text(body.name);
    if (!out.name) errors.name = "Enter a name for the stamp";
    else if (out.name.length > 80) errors.name = "The name is too long";
  }
  if (body.description !== undefined) {
    out.description = text(body.description);
    if (out.description.length > 200) errors.description = "The description is too long";
  }
  for (const [key, list, message] of [["department", DEPARTMENTS, "Choose a department"], ["category", CATEGORIES, "Choose a type"]]) {
    if (!has(key)) continue;
    out[key] = text(body[key]);
    if (!list.includes(out[key]) && !same(key)) errors[key] = message;
  }
  if (has("imageUrl")) {
    out.imageUrl = text(body.imageUrl);
    if (!same("imageUrl") && !isWebLink(out.imageUrl)) errors.imageUrl = "Upload the stamp picture";
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive === "boolean") out.isActive = body.isActive;
    else errors.isActive = "Choose on or off";
  }
  if (body.forBranch !== undefined) {
    out.forBranch = text(body.forBranch) || null;
    if (out.forBranch && !same("forBranch")) {
      const branches = await getHospitalBranches(req.tenantDb, req.hospitalId);
      if (!branches.some((b) => String(b._id) === out.forBranch)) errors.forBranch = "Choose a branch from the list";
    }
  }
  if (Object.keys(errors).length) throw refuse(400, Object.values(errors).join(". "), { errors });
  if (out.name && !same("name")) {
    const taken = await req.tenantDb.model("Stamp").exists({
      hospitalId: req.hospitalId,
      name: { $regex: `^${escapeRegex(out.name)}$`, $options: "i" },
      ...(current ? { _id: { $ne: current._id } } : {}),
    });
    if (taken) throw refuse(409, "Another stamp already has this name", { errors: { name: "Another stamp already has this name" } });
  }
  return out;
}

async function findStamp(req) {
  const stamp = await req.tenantDb.model("Stamp").findOne(byIdOr("id", req.params.id, req.hospitalId));
  if (!stamp) throw refuse(404, "Stamp not found");
  return stamp;
}

const log = (req, action, stamp) =>
  recordActivity(req, { area: "Stamp", action, recordId: String(stamp._id), detail: `${stamp.name}, ${stamp.department}` });
const list = (req, filter = {}) =>
  req.tenantDb.model("Stamp").find({ hospitalId: req.hospitalId, ...filter }).sort({ createdAt: -1 });

router.get("/", handle("The stamps could not be loaded.", async (req, res) => res.json(await list(req))));

// Static path segments must be registered before /:id
router.get("/department/:department", handle("The stamps could not be loaded.", async (req, res) =>
  res.json(await list(req, { department: req.params.department, isActive: true }))));

router.get("/category/:category", handle("The stamps could not be loaded.", async (req, res) =>
  res.json(await list(req, { category: req.params.category, isActive: true }))));

router.get("/:id", handle("The stamp could not be loaded.", async (req, res) => res.json(await findStamp(req))));

router.post("/", handle("The stamp could not be saved.", async (req, res) => {
  const values = await readStamp(req);
  const stamp = await req.tenantDb.model("Stamp").create({
    ...values,
    id: `STAMP${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    createdBy: await staffName(req),
    hospitalId: req.hospitalId,
  });
  await log(req, "Stamp added", stamp);
  res.status(201).json(stamp);
}));

router.put("/:id/toggle", handle("The stamp could not be changed.", async (req, res) => {
  const stamp = await findStamp(req);
  // The screen says which way, so two clicks cannot undo each other.
  stamp.isActive = typeof req.body?.isActive === "boolean" ? req.body.isActive : !stamp.isActive;
  await stamp.save();
  await log(req, stamp.isActive ? "Stamp turned on" : "Stamp turned off", stamp);
  res.json(stamp);
}));

router.put("/:id", handle("The stamp could not be saved.", async (req, res) => {
  const stamp = await findStamp(req);
  stamp.set(await readStamp(req, stamp));
  const changed = stamp.isModified();
  await stamp.save();
  if (changed) await log(req, "Stamp changed", stamp);
  res.json(stamp);
}));

router.delete("/:id", handle("The stamp could not be deleted.", async (req, res) => {
  const stamp = await findStamp(req);
  await stamp.deleteOne();
  await log(req, "Stamp deleted", stamp);
  res.json({ message: "Stamp deleted" });
}));

module.exports = router;
