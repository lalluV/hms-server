#!/usr/bin/env node

/**
 * migrateDefaultBranches.js
 *
 * Ensures every hospital has its default "Main" branch. Idempotent: running
 * it again changes nothing. The app also creates Main lazily (login, /me,
 * GET /api/branches), so running this script is optional; it just does the
 * work up front for all hospitals.
 *
 * Existing records are NOT modified: a record without branchId belongs to
 * the default branch, so no backfill is required.
 *
 * Usage:
 *   node scripts/migrateDefaultBranches.js            # all hospitals
 *   node scripts/migrateDefaultBranches.js --dry-run  # report only
 *   node scripts/migrateDefaultBranches.js --hospital <hospitalId>
 */

require("dotenv").config();
require("../utils/tenantContext");
const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const { initializeMasterDatabase, closeAllDatabases } = require("../utils/tenantDb");
const { resolveTenantConnection } = require("../utils/tenantRouter");
const { ensureDefaultBranch, getHospitalBranches } = require("../utils/branchScope");

function parseArgs(argv) {
  const args = { dryRun: false, hospitalId: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dry-run") args.dryRun = true;
    else if (argv[i] === "--hospital") args.hospitalId = argv[i + 1];
  }
  return args;
}

async function main() {
  const { dryRun, hospitalId } = parseArgs(process.argv.slice(2));
  await initializeMasterDatabase();

  const filter = {};
  if (hospitalId) {
    if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
      throw new Error(`Invalid --hospital id: ${hospitalId}`);
    }
    filter._id = hospitalId;
  }

  const hospitals = await Hospital.find(filter)
    .select("_id name code tenancyMode databaseStatus address phone")
    .lean();
  console.log(`Found ${hospitals.length} hospital(s)${dryRun ? " (dry run)" : ""}\n`);

  let created = 0;
  let existing = 0;
  let failed = 0;

  for (const hospital of hospitals) {
    const id = String(hospital._id);
    const label = `${hospital.name || "?"} (${hospital.code || id})`;
    if (hospital.tenancyMode !== "shared" && hospital.databaseStatus && hospital.databaseStatus !== "active") {
      console.log(`- skip ${label}: database status ${hospital.databaseStatus}`);
      continue;
    }
    try {
      const conn = await resolveTenantConnection(id);
      const before = await getHospitalBranches(conn, id);
      if (before.some((b) => b.isDefault)) {
        existing += 1;
        console.log(`= ${label}: Main branch already present (${before.length} branch(es))`);
        continue;
      }
      if (dryRun) {
        created += 1;
        console.log(`+ ${label}: would create Main branch`);
        continue;
      }
      await ensureDefaultBranch(conn, id, { address: hospital.address, phone: hospital.phone });
      created += 1;
      console.log(`+ ${label}: created Main branch`);
    } catch (err) {
      failed += 1;
      console.error(`! ${label}: ${err.message}`);
    }
  }

  console.log(
    `\nDone. ${dryRun ? "Would create" : "Created"}: ${created}, already present: ${existing}, failed: ${failed}`,
  );
  return failed;
}

main()
  .then(async (failed) => {
    await closeAllDatabases();
    process.exit(failed ? 1 : 0);
  })
  .catch(async (err) => {
    console.error("Migration failed:", err);
    await closeAllDatabases().catch(() => {});
    process.exit(1);
  });
