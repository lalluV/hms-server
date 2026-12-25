/**
 * Replaces old global unique indexes with per-hospital ones.
 *
 *   node scripts/fix-unique-indexes.js "<mongo uri of one database>"          (report only)
 *   node scripts/fix-unique-indexes.js "<mongo uri of one database>" --apply
 *
 * Take a backup first. Run it once for the shared database and once for each
 * isolated hospital database. Duplicate rows are listed and left alone.
 */
const mongoose = require("mongoose");

const PLAN = [
  ["diagnosticsreceipts", "receiptId"],
  ["pharmacyreceipts", "receiptId"],
  ["pharmacyreceipts", "requestId"],
  ["advancereceipts", "receiptId"],
  ["staffs", "id"],
  ["staffs", "userId"],
  ["certificates", "certificateNumber"],
  ["wards", "wardId"],
];

async function main() {
  const [uri, flag] = process.argv.slice(2);
  if (!uri) throw new Error("Pass the database URI as the first argument.");
  const apply = flag === "--apply";
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const existing = new Set((await db.listCollections().toArray()).map((c) => c.name));

  for (const [name, field] of PLAN) {
    if (!existing.has(name)) continue;
    const collection = db.collection(name);
    const duplicates = await collection
      .aggregate([
        { $match: { [field]: { $type: "string" } } },
        { $group: { _id: { h: "$hospitalId", v: `$${field}` }, n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
      ])
      .toArray();
    const indexes = await collection.indexes();
    const global = indexes.filter(
      (i) => i.unique && Object.keys(i.key).join() === field,
    );
    console.log(
      `${name}.${field}: ${global.length} global index(es), ${duplicates.length} duplicate value(s)`,
    );
    for (const row of duplicates) console.log(`  ${row._id.h} ${row._id.v} x${row.n}`);
    if (!apply || duplicates.length) continue;
    for (const index of global) await collection.dropIndex(index.name);
    await collection.createIndex(
      { hospitalId: 1, [field]: 1 },
      { unique: true, partialFilterExpression: { [field]: { $type: "string" } } },
    );
    console.log("  replaced");
  }
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
