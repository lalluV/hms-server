const mongoose = require("mongoose");

/** Name of the signed-in person. Taken from the staff record, never from the screen. */
async function staffName(req) {
  const { id, name, userId, username } = req.user || {};
  if (name) return name;
  const staff = mongoose.Types.ObjectId.isValid(String(id || ""))
    ? await req.tenantDb.model("Staff").findById(id).select("name").lean()
    : null;
  return staff?.name || username || String(userId || "");
}

/** Who raised a record: always the person signed in, never what the screen sent. */
const raisedBy = async (req) => [
  { user: await staffName(req), type: req.user?.type, modifiedTime: new Date().toISOString() },
];

module.exports = { raisedBy, staffName };
