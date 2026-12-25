const express = require("express");
const router = express.Router();
const { byIdOr } = require("../utils/reference");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { isDay } = require("../utils/localDate");
const { raisedBy } = require("../utils/staffName");
const { handle, refuse } = require("../utils/routeHelpers");

applyTenantEntitlements(router, { moduleKey: "hr" });

const tidy = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

/** Checks a holiday and works out its weekday from the date. */
async function checkHoliday(req, current = {}) {
  const source = { ...current, ...req.body };
  const holiday = {
    occasion: tidy(source.occasion),
    holidayDate: String(source.holidayDate ?? "").slice(0, 10),
    typeOfHoliday: tidy(source.typeOfHoliday),
    description: tidy(source.description),
  };
  if (!holiday.occasion) throw refuse(400, "Enter the name of the holiday");
  if (holiday.occasion.length > 100) throw refuse(400, "The name is too long");
  if (!isDay(holiday.holidayDate)) throw refuse(400, "Choose the date of the holiday");
  const rows = await req.tenantDb.model("Holiday").find({
    hospitalId: req.hospitalId, holidayDate: holiday.holidayDate, ...(current._id ? { _id: { $ne: current._id } } : {}),
  }).select("occasion").lean();
  if (rows.some((row) => tidy(row.occasion).toLowerCase() === holiday.occasion.toLowerCase())) {
    throw refuse(409, "This holiday is already on the list");
  }
  holiday.day = new Date(`${holiday.holidayDate}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return holiday;
}
const findHoliday = async (req) => {
  const holiday = await req.tenantDb.model("Holiday").findOne(byIdOr("id", req.params.id, req.hospitalId)).lean();
  if (!holiday) throw refuse(404, "Holiday not found");
  return holiday;
};

router.get("/", handle("Holidays could not be loaded.", async (req, res) => {
  res.json(await req.tenantDb.model("Holiday").find({ hospitalId: req.hospitalId }).sort({ holidayDate: 1 }).lean());
}));

router.get("/date-range", handle("Holidays could not be loaded.", async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!isDay(startDate) || !isDay(endDate)) throw refuse(400, "Choose a valid start and end date");
  res.json(await req.tenantDb.model("Holiday")
    .find({ hospitalId: req.hospitalId, holidayDate: { $gte: startDate, $lte: endDate } }).sort({ holidayDate: 1 }).lean());
}));

router.get("/:id", handle("The holiday could not be loaded.", async (req, res) => {
  res.json(await findHoliday(req));
}));

router.post("/", handle("The holiday could not be saved.", async (req, res) => {
  const holiday = await checkHoliday(req);
  res.status(201).json(await req.tenantDb.model("Holiday").create({
    ...holiday, modifiedBy: await raisedBy(req), hospitalId: req.hospitalId,
  }));
}));

router.put("/:id", handle("The holiday could not be changed.", async (req, res) => {
  const current = await findHoliday(req);
  res.json(await req.tenantDb.model("Holiday").findOneAndUpdate(
    { _id: current._id, hospitalId: req.hospitalId },
    { $set: await checkHoliday(req, current), $push: { modifiedBy: { $each: await raisedBy(req) } } },
    { new: true },
  ));
}));

router.delete("/:id", handle("The holiday could not be deleted.", async (req, res) => {
  const current = await findHoliday(req);
  await req.tenantDb.model("Holiday").deleteOne({ _id: current._id, hospitalId: req.hospitalId });
  res.json({ message: "Holiday deleted" });
}));

module.exports = router;
