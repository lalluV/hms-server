const mongoose = require("mongoose");

/** What a screen may save on an insurance record: never whose it is. */
function editable(body = {}) {
  const { _id, id, __v, hospitalId, createdAt, updatedAt, ...rest } = body;
  return rest;
}

/** The chosen company must exist; its name is taken from the company list. */
async function withCompany(req, values, isNew) {
  if (!isNew && values.companyId === undefined) return null;
  const company = mongoose.Types.ObjectId.isValid(String(values.companyId || ""))
    ? await req.tenantDb.model("InsuranceCompany").findOne({ _id: String(values.companyId), hospitalId: req.hospitalId }).lean()
    : null;
  if (!company) return "Choose the insurance company";
  values.companyId = String(company._id);
  values.companyName = company.name;
  return null;
}

module.exports = { editable, withCompany };
