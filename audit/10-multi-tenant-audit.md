# Multi-tenant audit

## Tested

Two shared hospitals (A, B) and one isolated clinic (C) with synthetic data. B and C tried to read, change and delete A's patient, admission, lab bill and visit by ID: every attempt was refused or empty, and A's data was unchanged. A patient-app token reached no staff endpoint. Expired and inactive hospitals were blocked, except for profile, entitlement and password routes; the profile update route still works for them.

## Isolation failures

13 issues: P0 3, P1 6, P2 4, P3 0.

### B1-025 (P0, verified-broken): Tenancy migration drops fields outside the current schema, then deletes the source

- Where:  hms-server/services/tenancyMigrationService.js:76-90
- What happens: Documents are copied with a strict Mongoose updateOne, which strips unknown legacy fields, and the shared originals are deleted straight after each model.
- Patient or money impact: -; -
- Fix: Copy raw documents through the native driver, verify counts and hashes, switch mode, delete later

### B2-001 (P0, verified-broken): Public lab report can show another hospital's stamp, signature and signer name

- Where: hms/src/Pages/PublicLabReport/PublicLabReportView.jsx hms-server/routes/diagnosticsReceipts.js:208-210,232-300
- What happens: The public handler runs before the tenant middleware, so the tenant plugin is inactive. Stamp.find({isActive}) and all Staff.findOne calls carry no hospitalId and search the whole shared DB.
- Patient or money impact: Report authenticity is false; Legal exposure
- Fix: Add hospitalId to the Stamp and Staff queries, or run the handler in runWithTenantScope; never fall back to 'any staff with a signature'

### B5-001 (P0, verified-broken): Every newly provisioned isolated hospital gets 11 working accounts with built-in passwords, including Admin

- Where:  services/databaseProvisioner.js:148; services/portalStaffSeeder.js:69; config/portalStaffSeed.js:5
- What happens: Provisioning seeds demo staff with fixed IDs and passwords from source code unless SEED_PORTAL_STAFF=false. The variable is not in .env.example.
- Patient or money impact: Full disclosure and alteration of patient records; Bills can be changed or deleted
- Fix: Remove seeding from provisioning (opt-in for demos only). Audit existing tenants for DEMO-* staff and disable them.

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
| B1-001 | P1 | verified-broken | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped | Register models/Patient.js schema on tenant connections; delete the copy |
| B1-026 | P1 | verified-broken | Shared to isolated migration leaves certificates behind | Derive both lists from one constant |
| B1-027 | P1 | source-confirmed | A failed migration leaves the hospital split across databases or unable to log in | Write lock, copy, verify, switch, then clean up; restore the previous status on failure |
| B1-039 | P1 | verified-broken | Hospital update can switch shared/isolated mode without moving the data | Allow only named fields; change mode only through the migration |
| B4-014 | P1 | verified-broken | Consent template update can plant a template in another hospital | Add hospitalId to the schema; allow-list update fields |
| B5-002 | P1 | verified-broken | Staff login names and employee IDs must be unique across all shared hospitals | Replace with compound {hospitalId,userId} and {hospitalId,id}; drop old indexes; map the error |
| B1-007 | P2 | potential | ClinicalOrderPackage has no hospitalId path, so the tenant plugin never scopes it | Declare hospitalId in the schema |
| B2-007 | P2 | verified-broken | receiptId is unique across all shared hospitals | Unique {hospitalId, receiptId}; server counter for numbers |
| B4-011 | P2 | verified-broken | Only one hospital can issue each certificate number | Unique index on hospitalId + certificateNumber; use the atomic Counter |
| B4-013 | P2 | verified-broken | Certificate update can move it to another hospital and revive a cancelled one | Allow-list fields; block edits after issue; check role |
