# Backend audit

Issues found mainly from `hms-server`. Full fields are in `19-all-issues.csv`.

143 issues: P0 25, P1 52, P2 58, P3 8.

### B1-003 (P0, verified-broken): PUT ip-admissions overwrites whole clinical arrays with no version check

- Where:  hms-server/routes/ipAdmissions.js:606-767
- What happens: vitals, doctorNotes, nurseNotes, insulinChart, treatment, investigations and transfers are $set as sent by the client.
- Patient or money impact: -; -
- Fix: Per-entry append/update endpoints, or optimistic version check returning 409

### B1-012 (P0, verified-broken): Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed

- Where:  hms-server/routes/patients.js:1271-1339
- What happens: Delete checks only diagnostics, pharmacy and advance receipts. Open stays, prescriptions, discharge summaries, consultation and service bills are not checked. blockInpatientRecordAccess reads patient_type, which is no longer stored, so it never blocks. The delete is permanent.
- Patient or money impact: -; -
- Fix: Block when any stay, prescription, summary, consultation or action exists; use soft delete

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

### B2-028 (P0, verified-broken): Every pharmacy sale deletes all other batches of the medicine from stock

- Where: hms/src/Pages/Pharmacy/Sale/CreatePharmacySale.jsx:164-189,428-441 hms-server/routes/pharmacy.js:366
- What happens: selectBatchesForSale returns only the batches consumed by the sale: it breaks at the first batch that is large enough, and drops expired batches. The caller PUTs that list as the complete batches array. fetchProductBatches also returns [] when the GET fails, which makes the PUT erase all stock.
- Patient or money impact: Medicine shown out of stock while on the shelf; batch recall and expiry trace lost; Inventory value lost from the books on ordinary sales
- Fix: Deduct on the server per batch with an atomic conditional update; until then merge untouched batches back and abort if the read fails

### B3-001 (P0, verified-broken): AI note formatter deletes the Allergies section from OPD/IPD/ERA notes

- Where:  utils/ipdAi.js:116,174,189; routes/opdAi.js:431; routes/ipdAi.js:297,326
- What happens: formatDoctorNotesLayout/composeNoteFromSections only emit the 5 OPD sections, so a parsed Allergies section is discarded.
- Patient or money impact: Allergy missing from the note; -
- Fix: Carry unknown sections through unchanged

### B3-002 (P0, verified-broken): 'Do not stop all medicines' stops every ward medicine

- Where:  routes/ipdAi.js:415-426
- What happens: isStopAllMeds regex runs on the raw instruction and ignores negation, exceptions and conditions.
- Patient or money impact: Missed treatment; -
- Fix: Remove the regex shortcut; require explicit row selection

### B3-003 (P0, verified-broken): IPD fuzzy substring medicine matching stops or removes the wrong drug

- Where:  routes/ipdAi.js:163-180,452,582
- What happens: matchesMedicine uses includes() after stripping strength; first fuzzy match wins over an exact match.
- Patient or money impact: Wrong drug stopped; -
- Fix: Match by treatment row id

### B3-004 (P0, verified-broken): Discharge AI replaces non-numeric durations (Continue, Lifelong, two weeks) with 5 days

- Where:  routes/dischargeAi.js:157-198
- What happens: hasExplicitCourseDuration requires a digit, otherwise the default 5 days is stamped.
- Patient or money impact: Long-term medicine stopped early; -
- Fix: Never default a duration

### B3-006 (P0, verified-broken): Agent confirm overwrites whole prescription arrays with a stale prepare-time snapshot

- Where:  utils/docmyndAgentActions.js:1727-1742,1870-1889
- What happens: Full medicine/lab/note/vitals arrays computed at prepare are $set at confirm.
- Patient or money impact: Lost orders; -
- Fix: Apply changes to the current record with a version check

### B3-007 (P0, verified-broken): Agent draft carries medicines, note and diagnosis from the previous patient into the next patient's prescription

- Where:  utils/docmyndAgentActions.js:1468-1490,1576-1589
- What happens: prepare_update merges with any earlier draft of the same type without comparing patientRef.
- Patient or money impact: Wrong-patient prescribing; -
- Fix: Discard the draft when the patient changes

### B3-008 (P0, verified-broken): 'Ok, but change the dose' commits the old draft: any reply starting with ok/yes/sure counts as confirmation

- Where:  utils/docmyndAgent.js:57-61,481-492
- What happens: isAffirmative is a prefix match, and it triggers the DB write before the LLM sees the text.
- Patient or money impact: Wrong dose recorded; -
- Fix: Accept confirmation only from the button

### B3-009 (P0, verified-broken): Agent frequency parser turns weekly into daily, and TID/thrice/1-1-1 into wrong doses

- Where:  utils/docmyndPrescriptionHelpers.js:174-214,461
- What happens: Substring checks with a default of 2/Day.
- Patient or money impact: Over or under dosing, e.g. weekly methotrexate; -
- Fix: Explicit table; reject unknown text

### B3-011 (P0, verified-broken): Agent treats different drugs as the same and overwrites or stops them; new name keeps the old item_code

- Where:  utils/docmyndPrescriptionHelpers.js:32-39,250-278,323-348,558-586
- What happens: Overwrites it and keeps the old item code
- Patient or money impact: Wrong product dispensed; -
- Fix: Match on item code and strength

### B3-012 (P0, verified-broken): Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination

- Where:  utils/docmyndPrescriptionHelpers.js:370-393,458-470; utils/docmyndAgentActions.js:1054-1064
- What happens: Syrup substituted
- Patient or money impact: Wrong form or strength; -
- Fix: Require strength and form match, else ask

### B3-013 (P0, verified-broken): Agent says a clinical note was saved, but the note is discarded

- Where:  utils/docmyndAgentActions.js:932-947; models/Patient.js:12-87
- What happens: execute_add_note $pushes doctorNotes/nurseNotes onto Patient, whose strict schema has no such paths.
- Patient or money impact: Clinical note lost; -
- Fix: Write to the visit or admission; check the result

### B4-002 (P0, verified-broken): Editing a lab parameter rewrites units and ranges on already issued reports

- Where: hms/src/Pages/Lab/SaleBills/LabInventory.jsx hms-server/utils/hydrateDiagnosticParameters.js:462-497; hms-server/routes/parameterRoutes.js:296
- What happens: Receipts store units and ranges, but every read replaces them with the current Parameter values. The numeric result and stored isAbnormal flag are not converted. No role check or audit entry on parameter edits.
- Patient or money impact: A normal result reads as severe hypoglycaemia, or the reverse; -
- Fix: Snapshot name, units, range and critical values when a result is saved, and never overlay once a result exists

### B4-003 (P0, verified-broken): Result is relabelled as a different test when its parameter is deleted or unlinked

- Where:  hms-server/utils/hydrateDiagnosticParameters.js:499-527; hms-server/routes/parameterRoutes.js:340
- What happens: When the id is not found, the code strips trailing digits from the name, then falls back to the name of the parent test, and takes that parameter's name, units and range. Parameter delete checks tests only, not receipts.
- Patient or money impact: Tumour marker shown as calcium; creatinine shown as urea; -
- Fix: Match by id only; otherwise show the stored snapshot. Block deletion when receipts reference the parameter

### B4-005 (P0, verified-broken): Revising a signed discharge summary destroys the signed version

- Where: hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx (handleUnlockSummary) hms-server/routes/dischargeDraft.js:128,504-516
- What happens: approved to draft is an in-place update that also applies the new body. 'version' is only a number from the client. The activity log keeps section names or shortened values.
- Patient or money impact: Earlier discharge medicines cannot be checked; Insurance dispute risk
- Fix: Insert an immutable signed-version record on approval; create a new version on revise

### B4-025 (P0, verified-broken): Results with three decimals lose the decimal point when flagged

- Where: hms/src/services/mongoDiagnosticsReceiptsService.js:709-720; hms/src/Pages/Lab/SaleBills/LabResultManager.jsx:1078 
- What happens: A value with a dot and exactly three digits after it is read as a thousands number: 0.003 becomes 3. The range limits go through the same parser.
- Patient or money impact: Severe thyroid suppression prints as Normal; false alarms on troponin; -
- Fix: Treat dot as decimal always; accept only comma as thousands

### B4-026 (P0, verified-broken): Reactive, Positive and one-sided range results are labelled Normal

- Where: hms/src/services/mongoDiagnosticsReceiptsService.js:726-752; hms/src/Pages/Lab/SaleBills/LabResultPrintPreview.jsx:83; hms/src/Pages/PublicLabReport/PublicLabReportView.jsx:40 
- What happens: Text results and ranges such as <200 or >40 cannot be parsed, and the function then returns not abnormal. Print and public views turn that into the word 'Normal'. I found no result-entry code that uses critical_values.
- Patient or money impact: Positive infection result labelled Normal; -
- Fix: Use three states; parse < and >; compare qualitative values; show no label when unknown; alert on critical values

### B5-001 (P0, verified-broken): Every newly provisioned isolated hospital gets 11 working accounts with built-in passwords, including Admin

- Where:  services/databaseProvisioner.js:148; services/portalStaffSeeder.js:69; config/portalStaffSeed.js:5
- What happens: Provisioning seeds demo staff with fixed IDs and passwords from source code unless SEED_PORTAL_STAFF=false. The variable is not in .env.example.
- Patient or money impact: Full disclosure and alteration of patient records; Bills can be changed or deleted
- Fix: Remove seeding from provisioning (opt-in for demos only). Audit existing tenants for DEMO-* staff and disable them.

### B5-003 (P0, verified-broken): Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them

- Where: src/helpers/rolePermissions.js config/rolePermissions.js:42; audit/11-role-permission-matrix.csv
- What happens: Of 400 endpoints probed with 14 roles, only staff, branch, activity log, hospital profile, logo, patient delete and commission-rule routes refuse any role. Menus hide screens but the server does not enforce it.
- Patient or money impact: Any staff can read or alter any record in their hospital; Paid bills can be removed by any staff member
- Fix: Define permissions per module and action, add requirePermission to every route, deny by default

### B5-006 (P0, verified-broken): Rerunning the embedded-data migration overwrites live admissions with old data

- Where:  scripts/migrateEmbeddedToCollections.js:122-202
- What happens: Upsert matches any admission of the patient and $sets every clinical field from the legacy patient document. Several stays also collapse into one.
- Patient or money impact: Irreversible loss of current inpatient record; -
- Fix: Use $setOnInsert keyed on a migration marker; skip when any admission exists; require a backup

### B5-007 (P0, source-confirmed): Current JWT secret and file storage keys are committed in git history

- Where:  git history of .env, 6 commits, 2025-06-03 to 2025-07-06
- What happens: JWT_SECRET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in the local .env equal values in history. Old MongoDB URIs and a DeepSeek key are also there. Repository visibility and whether production uses the same values were not verified.
- Patient or money impact: Possible disclosure of all patient data; -
- Fix: Rotate JWT, R2, MongoDB and DeepSeek credentials now; then purge history

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
| B1-001 | P1 | verified-broken | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped | Register models/Patient.js schema on tenant connections; delete the copy |
| B1-004 | P1 | verified-broken | PUT ip-admissions accepts wardId/selectedBed directly and bypasses bed allocation | Remove bed and transfers keys; force transfer-bed |
| B1-005 | P1 | verified-broken | PUT ward replaces the whole beds array and can wipe live occupancy | Whitelist name/price/status; add and remove beds with positional operators; refuse to remove occupied beds |
| B1-010 | P1 | verified-broken | Login limiter counts successful logins per IP, so a hospital behind one NAT can be locked out at shift change | Count only failed attempts; reset the account counter on success; raise the IP limit |
| B1-014 | P1 | source-confirmed | Legacy patients marked inactive/discharged vanish from the inpatient roster after readmission | Trust IPAdmission.patient_status only; $unset the legacy fields in a migration |
| B1-026 | P1 | verified-broken | Shared to isolated migration leaves certificates behind | Derive both lists from one constant |
| B1-027 | P1 | source-confirmed | A failed migration leaves the hospital split across databases or unable to log in | Write lock, copy, verify, switch, then clean up; restore the previous status on failure |
| B1-028 | P1 | source-confirmed | UMR change rolls back only the patient when the cascade fails part-way | Use a transaction, or run the reverse cascade |
| B1-030 | P1 | verified-broken | Discharge without billing fields marks the stay settled and resets discount and insurance to zero | Write money fields only when sent; derive paymentStatus from receipts |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it | Conditional update on patient_status and previous bed; release the claimed bed if it does not match |
| B1-039 | P1 | verified-broken | Hospital update can switch shared/isolated mode without moving the data | Allow only named fields; change mode only through the migration |
| B2-002 | P1 | verified-broken | Concurrent stock changes overwrite each other | Server endpoint that does sale and stock in one transaction with $inc guarded by quantity >= n |
| B2-003 | P1 | verified-broken | Server accepts any bill total, negative amounts, expired or oversold items and negative stock | Recompute totals from items, validate sign, stock, expiry on the server |
| B2-004 | P1 | verified-broken | No duplicate protection on pharmacy bills and advance receipts | Unique index {hospitalId, receiptId}; generate one key per checkout and return the existing bill on repeat |
| B2-005 | P1 | verified-broken | Refunds are not checked against the original bill; pharmacy returns have no link to it | Server return endpoint keyed to the original bill, tracking quantity and amount already returned |
| B2-006 | P1 | verified-broken | Saving results for two tests on one lab bill loses the first result | Per-item endpoint with a positional update, or optimistic version check (409) |
| B2-013 | P1 | verified-broken | With branches, a sale at one branch changes another branch's stock | Use applyBranchFilter for item_code lookups; send _id from the UI |
| B2-014 | P1 | verified-broken | Dashboard and digest lab income ignores discounts and stays positive after a full refund | Use net totals everywhere; label billed and collected separately |
| B2-016 | P1 | verified-broken | Commission subtracts the discount twice | Use totalAmount as the base |
| B2-017 | P1 | verified-broken | Refunded lab bills earn commission twice | Subtract both return types |
| B2-018 | P1 | verified-broken | PRO bonus is paid on every visit instead of once on the excess | Compute once per PRO per month and store it |
| B2-029 | P1 | source-confirmed | Pharmacy return refunds full MRP and ignores the discount given on the sale | Prorate the original discount on the server |
| B2-030 | P1 | source-confirmed | A 100% discount is stored as a full-price paid bill | Use ?? as in consultationReceipts.js:30 |
| B2-031 | P1 | source-confirmed | Sale bill and stock update are separate calls; the stock call is not awaited | One server endpoint with a transaction |
| B3-005 | P1 | source-confirmed | Discharge synthesis sends only the first 20 lab lines; later abnormal results are silently lost | Send all abnormal results first and never cut the list silently |
| B3-010 | P1 | source-confirmed | Agent duration parser turns 1 month / 10d into 5 days | Parse months and short forms such as 10d; reject unknown text instead of using 5 days |
| B3-016 | P1 | source-confirmed | Invoice scan turns 0% GST into 12% and matches items on the first two words | Keep a 0% GST value, and match on item code or the full name, else ask the user |
| B3-017 | P1 | verified-broken | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped | Preserve unknown sections and qualifiers word for word |
| B3-018 | P1 | verified-broken | Rewriting a long note sends only part of it to the model | Send the whole note or refuse |
| B3-020 | P1 | verified-broken | Changing a ward medicine's dose by AI does not stop the old dose | Return an explicit stop with the new order |
| B3-021 | P1 | verified-broken | Allergies sent with the request do not reach the AI | Include allergies in the prompt and check them in code |
| B3-022 | P1 | verified-broken | An AI edit that omits dose times erases the existing schedule | Merge only fields the model returned |
| B3-023 | P1 | verified-broken | Cut-off AI replies are accepted and silently shortened | Detect truncation and retry or fail |
| B3-025 | P1 | verified-broken | Changing a discharge dose keeps the old instruction sentence | Regenerate instructions with the dose |
| B3-026 | P1 | verified-broken | A partial AI reply removes discharge sections it did not mention | Merge by section id |
| B3-032 | P1 | verified-broken | The confirmation card does not show the dose | Show dose, route and times |
| B4-006 | P1 | verified-broken | An autosave in flight can undo a doctor's signature | Put the expected status and a revision number in the update filter; return 409 on no match |
| B4-008 | P1 | verified-broken | Unsigned discharge drafts can be sent to and read by patients | Require approved status for send and view; serve the signed version; build links from server config only |
| B4-009 | P1 | verified-broken | Public report, prescription and discharge links never expire and cannot be revoked | Add an expiry and a per-document link id that can be revoked |
| B4-014 | P1 | verified-broken | Consent template update can plant a template in another hospital | Add hospitalId to the schema; allow-list update fields |
| B4-016 | P1 | verified-broken | Merging uploads shrinks scans to 424x600 pixels and drops unsupported pages | Keep source resolution; convert HEIC or reject the whole upload with the file name |
| B4-027 | P1 | verified-broken | Infant ages such as 15d are treated as 15 years | Use date of birth; store age value and unit separately; support age bands |
| B4-028 | P1 | verified-broken | A signed discharge summary cannot be sent on WhatsApp | Skip the save when signed |
| B4-029 | P1 | verified-broken | Report is signed by any staff member who has a signature on file | Show the recorded verifier only; otherwise leave blank |
| B4-030 | P1 | source-confirmed | No verification step before lab results reach patients | Add entered, verified and amended states; gate link and print on verified; keep versions |
| B4-031 | P1 | source-confirmed | Patient documents use permanent public file addresses | Private bucket, short-lived signed URLs through an authorised route |
| B4-033 | P1 | source-confirmed | AI-written impression is saved on radiology reports without review | Store as a labelled suggestion; require acceptance |
| B5-002 | P1 | verified-broken | Staff login names and employee IDs must be unique across all shared hospitals | Replace with compound {hospitalId,userId} and {hospitalId,id}; drop old indexes; map the error |
| B5-005 | P1 | verified-broken | Role changes do not apply until the user's token expires | Load and cache type with the active flag and use it as req.user.type |
| B5-008 | P1 | source-confirmed | Hospital-to-own-database script copies only patients and staff, then reports success | Delete the script |
| B5-009 | P1 | source-confirmed | npm run seed creates a platform super admin with a fixed, logged password | Remove, or require a password from the environment |
| B5-012 | P1 | potential | No backup, restore, proxy, TLS, monitoring or rollback configuration in the repositories | Scheduled off-server backups, a tested restore, documented Nginx/TLS/rollback |
| B1-006 | P2 | source-confirmed | Ward can be deleted while patients occupy its beds | Refuse when any bed is Occupied or any open stay references the ward |
| B1-007 | P2 | potential | ClinicalOrderPackage has no hospitalId path, so the tenant plugin never scopes it | Declare hospitalId in the schema |
| B1-008 | P2 | source-confirmed | Self-serve hospital signup saves its SuperAdmin in the master DB, so the account can never be used | Create staff through resolveTenantConnection(hospital._id) |
| B1-011 | P2 | source-confirmed | Password reset or change does not revoke existing sessions | Store passwordChangedAt or tokenVersion and compare in auth |
| B1-013 | P2 | source-confirmed | Patient lookup falls back to phone number, so update/delete can hit another family member | Accept only _id or exact UMR for writes |
| B1-015 | P2 | source-confirmed | ERA/admission edit cannot clear a person field, so a wrong allergy cannot be removed there | Treat an explicit empty string as clear for clinical history fields |
| B1-021 | P2 | source-confirmed | Billed flag is copied by medicine name, so a new line of the same medicine is marked already billed | Match on lineId, falling back to name only when neither has one |
| B1-022 | P2 | source-confirmed | Doctor-started visits store the Mongo _id as doctorId and a blank doctor name | Resolve Staff and store Staff.id and name |
| B1-023 | P2 | source-confirmed | Patient list loads every discharged stay and all their visits on each request | Aggregate with limits, or keep an indexed roster state |
| B1-029 | P2 | source-confirmed | Service bill and price-list edit/delete query a field that does not exist, so they always return 404 | Use _id |
| B1-032 | P2 | source-confirmed | Discharge failure after the status change cannot be retried: bed or summary stays wrong | Use a transaction, or make the retry complete both steps |
| B1-033 | P2 | source-confirmed | Death, LAMA and transfer cannot be recorded as the stay status | Accept and validate a final status in discharge |
| B1-034 | P2 | source-confirmed | Appointments have no slot conflict check | Unique partial index on hospital, doctor, date and time for active appointments, or a warning |
| B1-035 | P2 | source-confirmed | Returning patient who uses the public registration link gets a UMR but no visit in the doctor queue | Create or reuse today's visit for existing patients |
| B1-036 | P2 | potential | Ward IDs are not unique, so bed claims can hit the wrong ward | Unique index {hospitalId, wardId}; generate the ID on the server |
| B1-037 | P2 | source-confirmed | Doctors can change their own consultation fees through self-profile update | Remove opCharges, ipCharges and licence fields from self-service |
| B2-007 | P2 | verified-broken | receiptId is unique across all shared hospitals | Unique {hospitalId, receiptId}; server counter for numbers |
| B2-008 | P2 | verified-broken | GET, PUT and DELETE /pharmacy-receipts/:id always fail | Use findOne with _id or receiptId plus hospitalId; void instead of delete |
| B2-015 | P2 | verified-broken | The transfer day is charged to both wards | Confirm the rule; end earlier segments the day before |
| B2-019 | P2 | verified-broken | Daily digest schedule uses the server clock, not IST | Compute HH:mm in Asia/Kolkata; send if due and not yet sent; release the claim on failure |
| B2-020 | P2 | verified-broken | An expired trial never loses access | Apply expiry to trials |
| B2-021 | P2 | verified-broken | Staff can approve their own leave | Restrict status to HR and Admin |
| B2-022 | P2 | verified-broken | Search with a bracket fails | Escape the text with a shared helper |
| B2-023 | P2 | verified-broken | Client can back-date bills | Ignore client timestamps; use a separate audited bill date |
| B2-024 | P2 | verified-broken | Pharmacy stock update accepts a quantity, replies success and stores nothing | Reject unknown fields, and require a batch for a quantity change |
| B2-027 | P2 | verified-broken | Fixed co-pay can make the patient pay more than the bill | Cap co-pay at the covered amount; apply co-pay and exclusions on the fallback |
| B2-032 | P2 | source-confirmed | Commissions are never stored, so history changes and nothing can be settled | Ledger with a snapshot and settlement |
| B2-033 | P2 | source-confirmed | Bills are hard-deleted with no void record | Void with reason and user; log expenses and stock |
| B2-034 | P2 | source-confirmed | Dashboard and digest ignore the selected branch | Pass branchFilter, or label it hospital-wide |
| B3-014 | P2 | source-confirmed | Practice suggestions: any staff can read any doctor's practice memory, and the text comes verbatim from other patients' notes | - |
| B3-019 | P2 | verified-broken | A stopped lab test is returned as a test to order | Keep stopped tests out of the order list |
| B3-027 | P2 | verified-broken | Removing a medicine that does not match is reported as done | Report unmatched changes |
| B3-028 | P2 | verified-broken | AI edits a long section after seeing only part of it | Send the full section |
| B3-029 | P2 | verified-broken | Patient name is sent to the AI provider for discharge summaries | Remove identifiers |
| B3-030 | P2 | verified-broken | Confirming twice creates two patients | Consume the draft atomically |
| B3-031 | P2 | potential | A nurse's agent prescription may be attributed to a doctor | Record the real actor |
| B3-033 | P2 | potential | A visit created by the agent may be missing from today's queue | Use the same date format as check-in |
| B3-034 | P2 | verified-broken | Agent summary shows bills of another patient with the same name | Match by UMR only |
| B4-010 | P2 | verified-broken | Public discharge page renders script handlers | Use an allow-list sanitizer on save and on output |
| B4-011 | P2 | verified-broken | Only one hospital can issue each certificate number | Unique index on hospitalId + certificateNumber; use the atomic Counter |
| B4-012 | P2 | verified-broken | IPD essentiality certificate prefill never finds the admission | Use req.tenantDb models throughout; migrate existing certificates |
| B4-013 | P2 | verified-broken | Certificate update can move it to another hospital and revive a cancelled one | Allow-list fields; block edits after issue; check role |
| B4-017 | P2 | verified-broken | AI course-in-hospital prompt states normal findings when data is missing | Say 'not recorded' and tell the model to omit; or remove the endpoint |
| B4-018 | P2 | verified-broken | A slow WhatsApp template call causes a second message | Fall back only on definite rejections; store send state per document |
| B4-019 | P2 | verified-broken | Mistyped 11-digit mobile numbers are sent abroad | Require 10 digits or explicit +country code; validate at registration |
| B4-020 | P2 | verified-broken | Catalogue builder gives g/dL tests a mg/dL unit | Split and reorder rules; leave unknown units blank for review |
| B4-021 | P2 | verified-broken | Catalogue builder merges urine creatinine into serum creatinine | Exact alias match only; send the rest to review |
| B4-022 | P2 | verified-broken | Test prices can be negative and any role can change them | min:0, role check, log price changes |
| B4-023 | P2 | verified-broken | Public master search returns the whole catalogue and fails on simple input | Require staff login, cap at 50, escape input |
| B4-032 | P2 | source-confirmed | Report upload waits for AI reading after the file is already stored | Return at once and extract separately |
| B4-034 | P2 | source-confirmed | Outside imaging reports without an impression are dropped | Return the item with a needs-review flag |
| B4-035 | P2 | source-confirmed | WhatsApp text messages are reported as sent without delivery checks | Use approved templates only; add a status webhook and show delivery state |
| B4-036 | P2 | source-confirmed | Consent records do not say who uploaded them | Set uploadedBy from the token on the server; make fileUrl fixed |
| B4-037 | P2 | source-confirmed | Patient app login is off and the login code is not checked when on | Build a real one-time code service, or remove the routes |
| B5-011 | P2 | verified-broken | Two existing unit tests fail and the tests are excluded from git | Track test/, update the digest fixtures, add CI |
| X-002 | P2 | verified-broken | Actions, holidays, nurse descriptions and advance receipts cannot be opened, edited or deleted by id | Query _id |
| X-011 | P2 | verified-broken | Submitting the new-patient form twice creates two patients with different UMR numbers | Reuse findNamePhoneMatches and confirmNew in registration |
| X-012 | P2 | verified-broken | Dashboard, patient list and patient search slow down with several users | Profile with explain(), add hospitalId + date indexes, cache the dashboard briefly |
| B1-016 | P3 | source-confirmed | Medical-history endpoints always fail: medicalHistory is not in the schema | Remove the endpoints |
| B1-017 | P3 | source-confirmed | Patient search uses unescaped regex; input such as '(' returns 500 | Escape the term |
| B2-010 | P3 | verified-broken | Date-range and low-stock routes are shadowed by /:id | Move literal routes above /:id or delete them |
| B2-011 | P3 | verified-broken | Status and quantity updates return 200 but save nothing | Remove or implement |
| B2-025 | P3 | verified-broken | Moving an employee to a missing shift removes them from their shift | Check the target first |
| B2-026 | P3 | verified-broken | Adjustment numbers repeat after a delete | Use the per-hospital Counter |
| B4-038 | P3 | source-confirmed | UTC date on certificates and weak stamp ids | Use the IST date helper; use ObjectId |
| B5-010 | P3 | source-confirmed | Clinical-case backfill targets the wrong database for shared hospitals | Use resolveTenantConnection |
