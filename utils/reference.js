/** Matches a record by its Mongo _id or by its business id, within one hospital. */
const mongoose = require("mongoose");

function byIdOr(field, value, hospitalId) {
  const any = [{ [field]: String(value) }];
  if (mongoose.Types.ObjectId.isValid(String(value))) any.push({ _id: value });
  return { hospitalId, $or: any };
}

module.exports = { byIdOr };
