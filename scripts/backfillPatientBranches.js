/**
 * Fills in which branches each patient has been to, for hospitals that had
 * several branches before patients were listed by branch. Without it their old
 * patients show in the main branch only (searching always finds everyone).
 *
 *   node scripts/backfillPatientBranches.js "<mongo uri of one database>"          (report only)
 *   node scripts/backfillPatientBranches.js "<mongo uri of one database>" --apply
 *
 * Take a backup first. Run it once for the shared database and once for each
 * isolated hospital database. It only adds branches, so it can be run again.
 */
const mongoose = require("mongoose");

// Records that show a patient was in a branch.
const RECORDS = ["prescriptions", "ipadmissions", "appointments", "actions", "diagnosticsreceipts", "pharmacyreceipts", "advancereceipts"];

async function patientBranches(db, hospitalId, mainId) {
  const seen = new Map();
  for (const name of RECORDS) {
    const rows = db.collection(name).aggregate([
      { $match: { hospitalId } },
      { $group: { _id: { patientId: "$patientId", UMRNo: "$UMRNo", branchId: { $ifNull: ["$branchId", mainId] } } } },
    ], { allowDiskUse: true });
    for await (const { _id: row } of rows) {
      for (const key of new Set([row.patientId, row.UMRNo].filter(Boolean).map(String))) {
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key).add(String(row.branchId));
      }
    }
  }
  return seen;
}

async function main() {
  const [uri, flag] = process.argv.slice(2);
  if (!uri) throw new Error("Pass the database URI as the first argument.");
  const apply = flag === "--apply";
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const hospitals = await db.collection("branches").aggregate([
    { $group: { _id: "$hospitalId", n: { $sum: 1 }, main: { $max: { $cond: ["$isDefault", "$_id", null] } } } },
    { $match: { n: { $gt: 1 } } },
  ]).toArray();

  for (const { _id: hospitalId, main: mainId } of hospitals) {
    if (!mainId) {
      console.log(`${hospitalId}: no main branch, skipped`);
      continue;
    }
    const seen = await patientBranches(db, hospitalId, mainId);
    let updates = [];
    let changed = 0;
    const save = async () => {
      if (apply && updates.length) await db.collection("patients").bulkWrite(updates, { ordered: false });
      updates = [];
    };
    const patients = db.collection("patients").find({ hospitalId }, { projection: { UMRNo: 1, branchId: 1, branchIds: 1 } });
    for await (const patient of patients) {
      const had = (patient.branchIds || []).map(String);
      const all = new Set([
        ...had,
        String(patient.branchId || mainId),
        ...(seen.get(String(patient._id)) || []),
        ...(seen.get(String(patient.UMRNo)) || []),
      ]);
      if (all.size === had.length) continue;
      changed += 1;
      const ids = [...all].map((id) => new mongoose.Types.ObjectId(id));
      updates.push({ updateOne: { filter: { _id: patient._id }, update: { $addToSet: { branchIds: { $each: ids } } } } });
      if (updates.length === 500) await save();
    }
    await save();
    console.log(`${hospitalId}: ${changed} patient(s) ${apply ? "updated" : "to update"}`);
  }
  if (!hospitals.length) console.log("No hospital here has several branches.");
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
