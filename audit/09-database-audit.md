# Database audit

Confirmed strengths: atomic UMR numbers (40 simultaneous registrations, 40 unique numbers), atomic bed claim (6 simultaneous admissions, 1 bed holder), one open stay per patient.

Main risks: whole-array overwrites, hard deletes, global unique indexes on the shared database, separate saves for money and stock, and migrations that lose data. Receipt collections get `hospitalId` indexes only from `scripts/initSharedDb.js`, so isolated databases may not have them; this was read in code, not measured on a live database.

64 issues: P0 15, P1 23, P2 19, P3 7.

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
| B1-003 | P0 | verified-broken | PUT ip-admissions overwrites whole clinical arrays with no version check | Per-entry append/update endpoints, or optimistic version check returning 409 |
| B1-012 | P0 | verified-broken | Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed | Block when any stay, prescription, summary, consultation or action exists; use soft delete |
| B1-025 | P0 | verified-broken | Tenancy migration drops fields outside the current schema, then deletes the source | Copy raw documents through the native driver, verify counts and hashes, switch mode, delete later |
| B2-028 | P0 | verified-broken | Every pharmacy sale deletes all other batches of the medicine from stock | Deduct on the server per batch with an atomic conditional update; until then merge untouched batches back and abort if the read fails |
| B3-001 | P0 | verified-broken | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes | Carry unknown sections through unchanged |
| B3-006 | P0 | verified-broken | Agent confirm overwrites whole prescription arrays with a stale prepare-time snapshot | Apply changes to the current record with a version check |
| B3-011 | P0 | verified-broken | Agent treats different drugs as the same and overwrites or stops them; new name keeps the old item_code | Match on item code and strength |
| B4-003 | P0 | verified-broken | Result is relabelled as a different test when its parameter is deleted or unlinked | Match by id only; otherwise show the stored snapshot. Block deletion when receipts reference the parameter |
| B5-006 | P0 | verified-broken | Rerunning the embedded-data migration overwrites live admissions with old data | Use $setOnInsert keyed on a migration marker; skip when any admission exists; require a backup |
| E2E-013 | P0 | verified-broken | The same pharmacy sale can be returned and refunded twice | Track returned quantity per sale line on the server and reject excess. |
| E2E-032 | P0 | verified-broken | A lab purchase bill can be returned twice, leaving negative stock | Track returned quantity per bill line and refuse excess, on the server. |
| F2-001 | P0 | source-confirmed | Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults | Surface load errors and keep saves disabled until a load succeeds; add a version check (409) to POST. |
| F2-002 | P0 | verified-broken | Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits | Save only when dirty and editable; send the loaded updatedAt and reject stale writes. |
| F3-001 | P0 | source-confirmed | Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription | Track dirty fields per section, send only those, and add a version check on PUT |
| F6-001 | P0 | verified-broken | AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice) | Return per-pack unitRate/unitMRP from the scanner and name fields explicitly (mrpPerPack, mrpPerUnit); correct stock already loaded from scans |
| B1-001 | P1 | verified-broken | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped | Register models/Patient.js schema on tenant connections; delete the copy |
| B1-005 | P1 | verified-broken | PUT ward replaces the whole beds array and can wipe live occupancy | Whitelist name/price/status; add and remove beds with positional operators; refuse to remove occupied beds |
| B1-026 | P1 | verified-broken | Shared to isolated migration leaves certificates behind | Derive both lists from one constant |
| B1-027 | P1 | source-confirmed | A failed migration leaves the hospital split across databases or unable to log in | Write lock, copy, verify, switch, then clean up; restore the previous status on failure |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it | Conditional update on patient_status and previous bed; release the claimed bed if it does not match |
| B1-039 | P1 | verified-broken | Hospital update can switch shared/isolated mode without moving the data | Allow only named fields; change mode only through the migration |
| B2-002 | P1 | verified-broken | Concurrent stock changes overwrite each other | Server endpoint that does sale and stock in one transaction with $inc guarded by quantity >= n |
| B2-004 | P1 | verified-broken | No duplicate protection on pharmacy bills and advance receipts | Unique index {hospitalId, receiptId}; generate one key per checkout and return the existing bill on repeat |
| B2-016 | P1 | verified-broken | Commission subtracts the discount twice | Use totalAmount as the base |
| B2-017 | P1 | verified-broken | Refunded lab bills earn commission twice | Subtract both return types |
| B5-002 | P1 | verified-broken | Staff login names and employee IDs must be unique across all shared hospitals | Replace with compound {hospitalId,userId} and {hospitalId,id}; drop old indexes; map the error |
| B5-008 | P1 | source-confirmed | Hospital-to-own-database script copies only patients and staff, then reports success | Delete the script |
| F2-014 | P1 | source-confirmed | ERA drafts with the same name and no phone overwrite each other | De-duplicate by draftId only. |
| F4-020 | P1 | source-confirmed | The same dose can be recorded twice | Check the fresh row for doseTime and doseDate before saving, and enforce it on the server |
| F4-025 | P1 | source-confirmed | No allergy or duplicate-drug warning when prescribing for an inpatient | Show allergies in the form and warn on a name or generic match; later use a drug database |
| F5-011 | P1 | source-confirmed | Remove deletes the stored report PDF instead of the newly chosen file | Clear the pending file first; confirm deletes; keep the old object for recovery |
| F5-026 | P1 | source-confirmed | Lab stock items cannot be edited or deleted | Send the edited fields directly to the server; show errors |
| F6-023 | P1 | source-confirmed | A failed or double-clicked stock adjustment is applied twice, and added stock can have no expiry or price | One server operation with a required batch and an idempotency key; void instead of delete |
| F8a-003 | P1 | source-confirmed | Home medicines and test results are deleted from printed clinical notes | Remove only lines explicitly produced by the order section |
| F8a-008 | P1 | source-confirmed | Different tests are treated as duplicates | Compare catalogue id or code |
| F8b-008 | P1 | source-confirmed | Removing a procedure suggestion can delete the note sections below it | End the skip on any known section header |
| F9a-001 | P1 | verified-broken | Changing an appointment's status overwrites its stored date with display text, then swaps day and month | Send only changed fields; keep display values in separate properties; validate slotDate as yyyy-MM-dd on the server; repair existing rows |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' | Convert on the server in one transaction keyed by appointment id; separate 'billed but not linked' from payment failure; stop storing bills in localStorage |
| B1-006 | P2 | source-confirmed | Ward can be deleted while patients occupy its beds | Refuse when any bed is Occupied or any open stay references the ward |
| B1-013 | P2 | source-confirmed | Patient lookup falls back to phone number, so update/delete can hit another family member | Accept only _id or exact UMR for writes |
| B1-029 | P2 | source-confirmed | Service bill and price-list edit/delete query a field that does not exist, so they always return 404 | Use _id |
| B1-036 | P2 | potential | Ward IDs are not unique, so bed claims can hit the wrong ward | Unique index {hospitalId, wardId}; generate the ID on the server |
| B2-007 | P2 | verified-broken | receiptId is unique across all shared hospitals | Unique {hospitalId, receiptId}; server counter for numbers |
| B2-008 | P2 | verified-broken | GET, PUT and DELETE /pharmacy-receipts/:id always fail | Use findOne with _id or receiptId plus hospitalId; void instead of delete |
| B2-015 | P2 | verified-broken | The transfer day is charged to both wards | Confirm the rule; end earlier segments the day before |
| B2-033 | P2 | source-confirmed | Bills are hard-deleted with no void record | Void with reason and user; log expenses and stock |
| B3-030 | P2 | verified-broken | Confirming twice creates two patients | Consume the draft atomically |
| F3-025 | P2 | potential | Vitals Save can be pressed repeatedly and store duplicate readings | Await onSave and disable the button |
| F4-033 | P2 | source-confirmed | Outside report upload duplicates files after a partial failure; removal leaves no trace | Drop each file from the list once saved; mark removed instead of deleting |
| F6-026 | P2 | source-confirmed | The same supplier invoice can be entered twice | Check hospital, vendor GST and invoice number on the server |
| F7-007 | P2 | source-confirmed | GST purchase report adds tax twice for tax-inclusive purchases, and its vendor filter does nothing | Use the purchase's tax mode; pass vendor to the query; subtract returns |
| F7-015 | P2 | source-confirmed | Departments can be deleted with staff still in them when the staff list fails to load | Check on the server; rename in one server call |
| F8b-017 | P2 | source-confirmed | Reset of a discharge draft looks successful when the server delete failed | Throw on failure and keep the draft on screen |
| F9b-016 | P2 | source-confirmed | Signed consent can be rewritten or permanently deleted | Allow void with reason only; never change patient or file after signing |
| F9b-028 | P2 | source-confirmed | Two users adding outside reports overwrite each other | Use add and remove endpoints like patients.js:835-850 |
| X-002 | P2 | verified-broken | Actions, holidays, nurse descriptions and advance receipts cannot be opened, edited or deleted by id | Query _id |
| X-011 | P2 | verified-broken | Submitting the new-patient form twice creates two patients with different UMR numbers | Reuse findNamePhoneMatches and confirmNew in registration |
| B1-016 | P3 | source-confirmed | Medical-history endpoints always fail: medicalHistory is not in the schema | Remove the endpoints |
| B2-026 | P3 | verified-broken | Adjustment numbers repeat after a delete | Use the per-hospital Counter |
| F7-016 | P3 | source-confirmed | Delete service button does nothing but show a message | Wire delete; remove unsupported fields; min 0 |
| F7-019 | P3 | source-confirmed | Delete employee is shown to everyone but only a SuperAdmin can do it | Hide it using staff.delete |
| F7-022 | P3 | source-confirmed | Shifts cannot be deleted, and two shifts with the same name mix up staff | Move by id; make names unique; add delete |
| F9a-010 | P3 | source-confirmed | Old Add Appointment page saves bookings that never appear in date filters and can be submitted twice | Remove the page and route |
| F9c-009 | P3 | source-confirmed | Reprinted receipts carry no duplicate mark | Track prints and mark reprints. |
