# Fix roadmap

Effort is the reviewers' estimate for a developer: S under a day, M one to three days, L longer. Each fix needs its failing audit test to pass.

## Step 1: stop immediate harm

If a fix cannot ship at once, switch the feature off, especially AI prescription changes and migrations.

| ID | Issue | Fix | Effort | Test |
|---|---|---|---|---|
| B5-007 | Current JWT secret and file storage keys are committed in git history | Rotate JWT, R2, MongoDB and DeepSeek credentials now; then purge history | S | Secret scan in CI |
| B5-001 | Every newly provisioned isolated hospital gets 11 working accounts with built-in passwords, including Admin | Remove seeding from provisioning (opt-in for demos only). Audit existing tenants for DEMO-* staff and disable them. | S | X-tenant-scripts B5-001 |
| B2-001 | Public lab report can show another hospital's stamp, signature and signer name | Add hospitalId to the Stamp and Staff queries, or run the handler in runWithTenantScope; never fall back to 'any staff with a signature' | S | audit/tests/B2-finance.test.js (B2-001) |
| B2-028 | Every pharmacy sale deletes all other batches of the medicine from stock | Deduct on the server per batch with an atomic conditional update; until then merge untouched batches back and abort if the read fails | M | audit/tests/B2-stockwipe.test.js |
| B4-025 | Results with three decimals lose the decimal point when flagged | Treat dot as decimal always; accept only comma as thousands | S | audit/tests/B4-result-flags.test.js (B4-025) |
| B4-026 | Reactive, Positive and one-sided range results are labelled Normal | Use three states; parse < and >; compare qualitative values; show no label when unknown; alert on critical values | M | audit/tests/B4-result-flags.test.js (B4-026) |
| B3-007 | Agent draft carries medicines, note and diagnosis from the previous patient into the next patient's prescription | Discard the draft when the patient changes | S | B3-ai.test.js |
| B3-008 | 'Ok, but change the dose' commits the old draft: any reply starting with ok/yes/sure counts as confirmation | Accept confirmation only from the button | S | B3-ai.test.js |
| B3-002 | 'Do not stop all medicines' stops every ward medicine | Remove the regex shortcut; require explicit row selection | S | B3-ai.test.js |
| B3-009 | Agent frequency parser turns weekly into daily, and TID/thrice/1-1-1 into wrong doses | Explicit table; reject unknown text | S | B3-ai.test.js |
| B5-006 | Rerunning the embedded-data migration overwrites live admissions with old data | Use $setOnInsert keyed on a migration marker; skip when any admission exists; require a backup | S | B5-006 |

## Step 2: remaining release blockers

| ID | Issue | Fix | Effort | Test |
|---|---|---|---|---|
| B1-003 | PUT ip-admissions overwrites whole clinical arrays with no version check | Per-entry append/update endpoints, or optimistic version check returning 409 | L | - |
| B1-012 | Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed | Block when any stay, prescription, summary, consultation or action exists; use soft delete | M | - |
| B1-025 | Tenancy migration drops fields outside the current schema, then deletes the source | Copy raw documents through the native driver, verify counts and hashes, switch mode, delete later | M | - |
| B3-001 | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes | Carry unknown sections through unchanged | M | B3-ai.test.js |
| B3-003 | IPD fuzzy substring medicine matching stops or removes the wrong drug | Match by treatment row id | M | B3-ai.test.js |
| B3-004 | Discharge AI replaces non-numeric durations (Continue, Lifelong, two weeks) with 5 days | Never default a duration | S | B3-ai.test.js |
| B3-006 | Agent confirm overwrites whole prescription arrays with a stale prepare-time snapshot | Apply changes to the current record with a version check | M | B3-ai.test.js |
| B3-011 | Agent treats different drugs as the same and overwrites or stops them; new name keeps the old item_code | Match on item code and strength | M | B3-ai.test.js |
| B3-012 | Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination | Require strength and form match, else ask | M | B3-ai.test.js |
| B3-013 | Agent says a clinical note was saved, but the note is discarded | Write to the visit or admission; check the result | S | B3-ai.test.js |
| B4-002 | Editing a lab parameter rewrites units and ranges on already issued reports | Snapshot name, units, range and critical values when a result is saved, and never overlay once a result exists | M | audit/tests/B4-labs-docs.test.js (B4-002) |
| B4-003 | Result is relabelled as a different test when its parameter is deleted or unlinked | Match by id only; otherwise show the stored snapshot. Block deletion when receipts reference the parameter | S | audit/tests/B4-labs-docs.test.js (B4-003, B4-003b) |
| B4-005 | Revising a signed discharge summary destroys the signed version | Insert an immutable signed-version record on approval; create a new version on revise | M | audit/tests/B4-labs-docs.test.js (B4-005) |
| B5-003 | Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them | Define permissions per module and action, add requirePermission to every route, deny by default | L | X-roles-impact B5-003b/c |
| E2E-013 | The same pharmacy sale can be returned and refunded twice | Track returned quantity per sale line on the server and reject excess. | S | Browser or API test asserting: Second return refused |
| E2E-032 | A lab purchase bill can be returned twice, leaving negative stock | Track returned quantity per bill line and refuse excess, on the server. | S | Browser or API test asserting: Second return refused |
| F2-001 | Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults | Surface load errors and keep saves disabled until a load succeeds; add a version check (409) to POST. | M | Reject the GET, unmount, assert no POST. |
| F2-002 | Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits | Save only when dirty and editable; send the loaded updatedAt and reject stale writes. | M | audit/tests/F2-discharge.test.js |
| F2-003 | Unrecorded allergy status prints as 'No known drug allergies' | Print 'Not recorded' for blank; require an explicit NKDA choice. | S | buildDischargeSectionParts with a blank allergy does not contain 'No known'. |
| F2-008 | One failed admissions request before a save wipes the stay's notes, vitals, treatment or orders | Let snapshot errors throw, refuse to save without the matching admission, and append on the server with $push. | M | Rejected admissions GET followed by saveVitals sends no PUT. |
| F2-011 | If patient lookup fails in ERA, the previous patient's details are saved onto the newly selected patient | Set the UMR only after a successful load; show the error; have the server reject identity mismatch. | S | Rejected lookup leaves selectedPatientId unchanged. |
| F2-012 | Switching patient in ERA keeps the previous patient's ER note, vitals and exam | When a different patient was selected, start from createEraFormDefaults, clear the review chart and draft id. | S | After A then B, ernote and eraVitals are empty. |
| F2-013 | 'New person' in ERA keeps the previous patient's allergies, history and contacts | Reset all person fields to defaults. | S | All PERSON_EDIT_KEYS are default after the action. |
| F2-019 | When a test is repeated on the same day, the summary prints the earliest result and hides the latest | Key by date and time, or keep the newest per day, and state that interim results were omitted. | S | audit/tests/F2-discharge.test.js |
| F3-001 | Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription | Track dirty fields per section, send only those, and add a version check on PUT | M | Two clients: stale client leaves unedited; server record must be unchanged |
| F3-002 | A failed visit load is shown as an empty visit and can be saved over the real prescription on leaving | Keep a loadFailed state, block save and flush until the visit loads | S | Mock both GETs to reject; assert no PUT on unmount |
| F5-002 | Saving one test of a package writes back old copies of the other tests in it | Server endpoint that updates one test or one parameter with a version check; never send sibling tests | M | Two stale clients save different children; both remain |
| F5-009 | Abnormal results print as normal when printed straight after entry | Print from the saved receipt only, or compute the flag in the print step with the patient's range | S | audit/tests/F5-lab.test.js F5-009 |
| F6-001 | AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice) | Return per-pack unitRate/unitMRP from the scanner and name fields explicitly (mrpPerPack, mrpPerUnit); correct stock already loaded from scans | S | Feed the same invoice through scan and manual entry; resulting batch objects must be identical |
| F6-002 | AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable | Return null plus a needsReview flag; run scanned lines through the same validation as manual lines | M | processParsedInvoice with null expiry/batch/MRP must not return made-up values |
| F8a-001 | Printed OPD prescription drops Allergies and several history/diagnosis headings | Print allergies outside the cleaner and pass unknown sections through unchanged | S | Automate the repro and assert: Allergy and every recorded section are printed |
| F8a-002 | Comma splitting turns denied symptoms into present symptoms | Do not split a line that contains a negation; preserve the doctor's wording | S | Automate the repro and assert: All three remain negative |
| F8a-004 | IPD AI Write dose change can stop the old dose and never chart the new one | Compare only with active rows and include strength, route and dose; warn on every skipped order | M | Automate the repro and assert: Telma 80 is active |
| F8a-005 | AI stop/restart in the browser matches the wrong medicines | Stop by treatment row id chosen in review; require exact match otherwise | M | Automate the repro and assert: Only the named drug changes |
| F8b-001 | Two strengths of one medicine taken together are printed as a taper | Group only on an explicit taper flag; never rewrite stored directions at print time | M | - |
| F9c-001 | Typing a fractional dose stores a much larger whole number | Parse fractions or reject them with a message; add a dose cap. | S |  |

## Step 3: P1 before wider rollout

| ID | Issue | Fix | Effort | Test |
|---|---|---|---|---|
| B1-001 | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped | Register models/Patient.js schema on tenant connections; delete the copy | S | - |
| B1-004 | PUT ip-admissions accepts wardId/selectedBed directly and bypasses bed allocation | Remove bed and transfers keys; force transfer-bed | S | - |
| B1-005 | PUT ward replaces the whole beds array and can wipe live occupancy | Whitelist name/price/status; add and remove beds with positional operators; refuse to remove occupied beds | M | - |
| B1-010 | Login limiter counts successful logins per IP, so a hospital behind one NAT can be locked out at shift change | Count only failed attempts; reset the account counter on success; raise the IP limit | S | - |
| B1-014 | Legacy patients marked inactive/discharged vanish from the inpatient roster after readmission | Trust IPAdmission.patient_status only; $unset the legacy fields in a migration | S | - |
| B1-026 | Shared to isolated migration leaves certificates behind | Derive both lists from one constant | S | - |
| B1-027 | A failed migration leaves the hospital split across databases or unable to log in | Write lock, copy, verify, switch, then clean up; restore the previous status on failure | M | - |
| B1-028 | UMR change rolls back only the patient when the cascade fails part-way | Use a transaction, or run the reverse cascade | M | - |
| B1-030 | Discharge without billing fields marks the stay settled and resets discount and insurance to zero | Write money fields only when sent; derive paymentStatus from receipts | S | - |
| B1-031 | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it | Conditional update on patient_status and previous bed; release the claimed bed if it does not match | S | - |
| B1-039 | Hospital update can switch shared/isolated mode without moving the data | Allow only named fields; change mode only through the migration | S | B1-onboarding.test.js |
| B2-002 | Concurrent stock changes overwrite each other | Server endpoint that does sale and stock in one transaction with $inc guarded by quantity >= n | M | audit/tests/B2-finance.test.js (B2-002) |
| B2-003 | Server accepts any bill total, negative amounts, expired or oversold items and negative stock | Recompute totals from items, validate sign, stock, expiry on the server | M | audit/tests/B2-finance.test.js (B2-003) |
| B2-004 | No duplicate protection on pharmacy bills and advance receipts | Unique index {hospitalId, receiptId}; generate one key per checkout and return the existing bill on repeat | M | audit/tests/B2-finance.test.js (B2-004) |
| B2-005 | Refunds are not checked against the original bill; pharmacy returns have no link to it | Server return endpoint keyed to the original bill, tracking quantity and amount already returned | M | audit/tests/B2-finance.test.js (B2-005) |
| B2-006 | Saving results for two tests on one lab bill loses the first result | Per-item endpoint with a positional update, or optimistic version check (409) | M | audit/tests/B2-finance.test.js (B2-006) |
| B2-013 | With branches, a sale at one branch changes another branch's stock | Use applyBranchFilter for item_code lookups; send _id from the UI | S | audit/tests/B2-finance.test.js (B2-013) |
| B2-014 | Dashboard and digest lab income ignores discounts and stays positive after a full refund | Use net totals everywhere; label billed and collected separately | M | audit/tests/B2-finance.test.js (B2-014) |
| B2-016 | Commission subtracts the discount twice | Use totalAmount as the base | S | audit/tests/B2-finance.test.js (B2-016) |
| B2-017 | Refunded lab bills earn commission twice | Subtract both return types | S | audit/tests/B2-finance.test.js (B2-017) |
| B2-018 | PRO bonus is paid on every visit instead of once on the excess | Compute once per PRO per month and store it | M | audit/tests/B2-finance.test.js (B2-018) |
| B2-029 | Pharmacy return refunds full MRP and ignores the discount given on the sale | Prorate the original discount on the server | S | - |
| B2-030 | A 100% discount is stored as a full-price paid bill | Use ?? as in consultationReceipts.js:30 | S | - |
| B2-031 | Sale bill and stock update are separate calls; the stock call is not awaited | One server endpoint with a transaction | M | - |
| B3-005 | Discharge synthesis sends only the first 20 lab lines; later abnormal results are silently lost | Send all abnormal results first and never cut the list silently | S | - |
| B3-010 | Agent duration parser turns 1 month / 10d into 5 days | Parse months and short forms such as 10d; reject unknown text instead of using 5 days | S | - |
| B3-016 | Invoice scan turns 0% GST into 12% and matches items on the first two words | Keep a 0% GST value, and match on item code or the full name, else ask the user | S | - |
| B3-017 | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped | Preserve unknown sections and qualifiers word for word | M | B3-ai.test.js |
| B3-018 | Rewriting a long note sends only part of it to the model | Send the whole note or refuse | M | B3-ai.test.js |
| B3-020 | Changing a ward medicine's dose by AI does not stop the old dose | Return an explicit stop with the new order | M | B3-ai.test.js |
| B3-021 | Allergies sent with the request do not reach the AI | Include allergies in the prompt and check them in code | M | B3-ai.test.js |
| B3-022 | An AI edit that omits dose times erases the existing schedule | Merge only fields the model returned | M | B3-ai.test.js |
| B3-023 | Cut-off AI replies are accepted and silently shortened | Detect truncation and retry or fail | M | B3-ai.test.js |
| B3-025 | Changing a discharge dose keeps the old instruction sentence | Regenerate instructions with the dose | M | B3-ai.test.js |
| B3-026 | A partial AI reply removes discharge sections it did not mention | Merge by section id | M | B3-ai.test.js |
| B3-032 | The confirmation card does not show the dose | Show dose, route and times | M | B3-ai.test.js |
| B4-006 | An autosave in flight can undo a doctor's signature | Put the expected status and a revision number in the update filter; return 409 on no match | S | audit/tests/B4-labs-docs.test.js (B4-006) |
| B4-008 | Unsigned discharge drafts can be sent to and read by patients | Require approved status for send and view; serve the signed version; build links from server config only | S | audit/tests/B4-labs-docs.test.js (B4-008) |
| B4-009 | Public report, prescription and discharge links never expire and cannot be revoked | Add an expiry and a per-document link id that can be revoked | M | audit/tests/B4-labs-docs.test.js (B4-009) |
| B4-014 | Consent template update can plant a template in another hospital | Add hospitalId to the schema; allow-list update fields | S | audit/tests/B4-labs-docs.test.js (B4-014) |
| B4-016 | Merging uploads shrinks scans to 424x600 pixels and drops unsupported pages | Keep source resolution; convert HEIC or reject the whole upload with the file name | S | audit/tests/B4-labs-docs.test.js (B4-016, B4-016b) |
| B4-027 | Infant ages such as 15d are treated as 15 years | Use date of birth; store age value and unit separately; support age bands | M | audit/tests/B4-result-flags.test.js (B4-027) |
| B4-028 | A signed discharge summary cannot be sent on WhatsApp | Skip the save when signed | S | audit/tests/B4-labs-docs.test.js (B4-028) |
| B4-029 | Report is signed by any staff member who has a signature on file | Show the recorded verifier only; otherwise leave blank | S | audit/tests/B4-labs-docs.test.js (B4-001b) |
| B4-030 | No verification step before lab results reach patients | Add entered, verified and amended states; gate link and print on verified; keep versions | L | Add one for this path |
| B4-031 | Patient documents use permanent public file addresses | Private bucket, short-lived signed URLs through an authorised route | L | Add one for this path |
| B4-033 | AI-written impression is saved on radiology reports without review | Store as a labelled suggestion; require acceptance | M | Add one for this path |
| B5-002 | Staff login names and employee IDs must be unique across all shared hospitals | Replace with compound {hospitalId,userId} and {hospitalId,id}; drop old indexes; map the error | M | B5-002 |
| B5-005 | Role changes do not apply until the user's token expires | Load and cache type with the active flag and use it as req.user.type | S | B5-005 |
| B5-008 | Hospital-to-own-database script copies only patients and staff, then reports success | Delete the script | S | - |
| B5-009 | npm run seed creates a platform super admin with a fixed, logged password | Remove, or require a password from the environment | S | - |
| B5-012 | No backup, restore, proxy, TLS, monitoring or rollback configuration in the repositories | Scheduled off-server backups, a tested restore, documented Nginx/TLS/rollback | M | - |
| E2E-004 | Registering from an appointment pre-fills gender as Male for a female patient | Carry the appointment gender into the registration form. | S | Browser or API test asserting: Gender Female |
| E2E-006 | One click on "Adult normal" records vitals nobody measured | Remove the preset or require confirmation and label values as defaults. | S | Browser or API test asserting: Only measured values are recorded |
| E2E-008 | Lab results with three decimal places are read as thousands, so abnormal flags are wrong | Parse dot as the decimal separator; only strip commas as thousands separators. | S | validateTestResult('1.105', range 0.7-1.3) is not abnormal; '0.012' against 0-0.04 is not abnormal. |
| E2E-009 | Impossible vital signs are saved | Validate ranges on client and server. | S | Browser or API test asserting: Values rejected |
| E2E-012 | Adding a medicine that is not in the master list always fails with a server error | Omit medicineId when empty. | S | Browser or API test asserting: Medicine saved |
| E2E-017 | Text lab results such as Reactive are shown as Normal | Do not label non-numeric results Normal; compare with a text reference. | S | Browser or API test asserting: Flagged or left unflagged |
| E2E-022 | Attendance and holidays are stored in one Firebase document shared by all hospitals | Move to the hospital database behind the API. | S | Browser or API test asserting: Stored per hospital with server-side authorisation |
| E2E-024 | Pharmacy GST report shows zero tax on taxed sales | Compute tax from the saved sale lines, or save the tax fields with the sale. | S | Browser or API test asserting: Before tax ₹17.60 and GST split shown |
| E2E-025 | A service with a negative rate can be saved and billed | Require rate >= 0 on client and server. | S | Browser or API test asserting: Refused |
| E2E-026 | A 500-unit insulin dose is recorded with no warning | Set dose limits and require confirmation above them. | S | Browser or API test asserting: Blocked or confirmation required |
| E2E-027 | Discharge summary states "No known drug allergies" when allergies were never recorded | Print "Not recorded" unless someone confirmed no allergies. | S | Browser or API test asserting: Allergies shown as not recorded |
| E2E-031 | Admitting an insured patient drops their insurance | Carry the visit insurance into the admission. | S | Browser or API test asserting: Admission carries insurer, policy and co-pay |
| E2E-033 | Uploading a signed consent form always fails with 401 | Send the request through the authenticated client. | S | Browser or API test asserting: File saved against the patient |
| E2E-035 | Interim insurance bill shows an already paid amount as still payable | Subtract receipts already paid. | S | Browser or API test asserting: Paid amount deducted |
| E2E-037 | Referral share of 500% is accepted and paid out | Validate rates on client and server. | S | Browser or API test asserting: Share limited to 0 to 100 |
| F1-002 | applyPending reports applied:true after a failed save | Return the real save result and keep the draft when the save fails | S |  |
| F1-003 | Save and voice errors are set in state but never rendered | Show save and voice errors in the panel | S |  |
| F1-004 | Renaming a medicine keeps the old item_code/strength/dosage | Clear item code, strength and dosage when the name changes | S |  |
| F1-006 | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy | Check allergies against molecule and class data from the medicine master, on the server; normalise NKDA wording | M | F1-ai-write.test.js |
| F2-004 | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print | Render stored HTML unchanged once approved. | S | Approved summary renders identically with empty and changed receipts. |
| F2-007 | Custom headings with certain titles disappear from the discharge document without warning | Filter only at AI ingestion. | S | A custom 'Treatment given' part is returned. |
| F2-010 | Marking one sample as sent changes every investigation with the same code | Give each order an id and match on it. | S | Two items with one code; only one changes. |
| F2-014 | ERA drafts with the same name and no phone overwrite each other | De-duplicate by draftId only. | S | Two same-name drafts both persist. |
| F2-017 | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill | Send billing fields only in clinical mode, and give settlement its own endpoint that works after discharge. | M | audit/tests/F2-discharge.test.js |
| F2-018 | Discharging a patient changes the date, time and condition on a signed summary | Skip summary writes when approved; keep actual discharge time on the admission. | S | audit/tests/F2-discharge.test.js |
| F2-020 | Lab reference ranges on the summary use the adult male range for women and children | Reuse the lab report's age and sex range selection. | S | audit/tests/F2-discharge.test.js |
| F2-021 | 'Continue inpatient' invents a 5-day course and drops the route | Copy route, leave unknown fields blank and block signing until they are filled. | S | Medicine without duration stays without one. |
| F2-022 | Pending tests and imaging without an impression are left out of the summary with no notice | Add a results-awaited list and a warning at signing. | M | Unreported item appears as awaited. |
| F2-023 | Summary HTML is not properly sanitised on the public page | Sanitise with an allow-list library on save and render, and escape all values. | M | audit/tests/F2-discharge.test.js |
| F3-003 | Saving changes the dose times the doctor chose: Morning+Night and Morning+Afternoon both become Morning+Evening | Only fill default times when the doctor gave none; never remap explicit slots | S | Existing F3 tests should pass |
| F3-004 | AI-drafted or imported medicines are saved to the visit on leaving even if the doctor never confirmed them | Persist drafts separately and require an explicit Save to write the prescription | M | Leave with an unsaved draft; visit must be unchanged |
| F3-005 | On another doctor's visit the editor looks usable and says items were added, but nothing is saved | Pass readOnly to the panel and throw on refused saves | S | Save on read-only visit must not show success |
| F3-006 | Printing or sending an OPD prescription uses the older saved copy, without the edits on screen | Await a successful save, then print or send that returned version; block on failure | S | Delay PUT in a test; print must wait for it |
| F3-007 | If the save on leaving fails, the doctor is taken away with no warning and the work is lost | Stay on the page when the save fails; keep a per-visit draft; warn on tab close | M | PUT fails on Back: page must stay and show an error |
| F3-008 | A nurse save permanently blanks older complaints and diagnosis on a visit without doctor notes | Do not send these fields unless migrated in the same save | S | Nurse flush payload must not contain the three fields |
| F3-009 | Continue Last Rx discards unsaved edits and imports last visit's weight and height as today's | Merge with live review state; leave weight/height unticked and dated; correct the message | M | Import with a dirty review keeps the dirty items |
| F3-011 | Every OPD save drops generic name, route and special notes, resets quantity, and strips codes from tests | Merge edits onto the original item | M | Existing F3-011 test should pass |
| F3-014 | If the patient fails to load, the consultation screen says 'No known allergies documented.' | Show an error and never state allergy status without loaded data | S | Rejecting patient GET must not render the sentence |
| F3-015 | Doctor's Today queue silently stops at 100 visits | Page through the API or use server counts and paging | S | 130 visits: all reachable and count is 130 |
| F3-016 | Changing the queue tab from page 2 shows 'All Patients Attended' while patients are waiting | Set page 1 on tab change and clamp to totalPages | S | 25 visits, 5 waiting, page 2, tap Waiting: 5 rows |
| F3-022 | One tap on a vitals template records a full set of unmeasured values and replaces typed ones | Remove value templates for vitals, or fill only blanks and require confirmation per value | S | Template must not change a typed value |
| F4-001 | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run | Create the final receipt inside the discharge endpoint in one transaction with an idempotency key. | M | Fail receipt creation once; retry must leave exactly one Final Bill receipt. |
| F4-002 | Overpaid advances are hidden: no refund is shown or recorded at discharge | Show refund due and post a refund receipt with method and approver. | M | Advance above bill yields a refund line and record. |
| F4-003 | Partly returned lab bills count the refunded money as still paid | Subtract refundAmount of lab returns from paid. | M | Partial lab return leaves the balance unchanged. |
| F4-004 | Discharge bill ignores failed or unfinished loading and can settle with charges missing | Block actions and print until all queries succeed; compute the bill on the server. | M | With one failed query the discharge button is disabled. |
| F4-005 | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge | Use receipt totalAmount, with discount shown as a line. | M | Due bill with discount adds its net amount. |
| F4-007 | Opening an old final bill recalculates insurance and the balance from today's tariff | Store an immutable bill snapshot at discharge and render it. | M | Reopened bill equals the stored bill after a tariff edit. |
| F4-011 | Vital signs window is always empty, and its logic would call low readings "Above the norm" | Read vitals from the selected stay; flag low, high and diastolic. | S | Admission vitals render; sugar 45 shows Low. |
| F4-018 | Stopping, editing or giving one medicine changes every entry with the same item code | Give each order a unique lineId and match on it | S | Two rows with one item_code: stop one, other stays active |
| F4-019 | Failed dose or stop save ends with a success message | Rethrow from the inner handlers and apply local state only after the save | S | Mock updateTreatment to reject; expect error message and unchanged list |
| F4-020 | The same dose can be recorded twice | Check the fresh row for doseTime and doseDate before saving, and enforce it on the server | S | Latest data already has the dose; marking must be refused |
| F4-021 | Late, missed, refused or after-midnight doses cannot be charted | Allow late entry with time and reason; add missed, refused and undo | M | Mark at 11:00 with reason is stored |
| F4-022 | Nursing medicine table does not show route, strength or form | Show route, strength and frequency beside the name | S | Render an IV row; expect "IV" in the row |
| F4-023 | Drops default to the Topical route, which removes all dose times | Add Eye, Ear, Nasal and Inhaled routes and keep times for all routes | S | Select a drop, pick four times, save; expect four dosages |
| F4-025 | No allergy or duplicate-drug warning when prescribing for an inpatient | Show allergies in the form and warn on a name or generic match; later use a drug database | L | Allergy "penicillin" plus a matching generic shows a warning |
| F4-027 | Lab, prescription and outside-report lists say "none found" when loading failed | Show a separate error state with Retry | S | Mock a rejected request; expect an error, not the empty state |
| F4-028 | Adding a Specialist or Referral replaces the primary consultant | Only a Primary change should end the primary and change doctorId; refuse closed stays | S | Add Referral; doctorId unchanged |
| F4-029 | Admission and Treatment summary pages show the same invented clinical text for every patient | Remove both routes, both files and the redirect | S | Routes no longer render placeholder text |
| F5-001 | Entering one value marks the whole test, and the bill, as completed | Complete only when every required parameter has a value or is marked not done; otherwise in-progress | S | deriveResultStatusFromParams with 1 of 3 filled returns in-progress |
| F5-003 | No record of who entered, approved or changed a result | Set user and time on the server from the token; keep result versions; add verify and amend states | L | Second save keeps the first value in history with both user ids |
| F5-004 | Printed lab report shows adult reference ranges for children | Pass the patient and use formatNormalRangeForPatient in every print and preview | S | formatParamRange for a child returns the child range |
| F5-005 | Reprinted reports carry today's date instead of the report date | Print collected and reported dates from the item; keep a separate Printed on line | S | Printed HTML contains reportGeneratedAt date |
| F5-006 | Reports are signed with the first technician or doctor in the staff list | Print only the stored verifier of that result | M | Report without a verifier prints no signature |
| F5-008 | Missing parameter names are matched by position, so a result can move to another parameter | Match by parameter id only; keep unmatched old rows | S | enrich with reordered live list does not copy results |
| F5-010 | PDF text read by AI can land in a different study | Capture the study id and ignore late replies, as LabReportScan does; ask before replacing typed text | S | Switch study before the mock reply; editor unchanged |
| F5-011 | Remove deletes the stored report PDF instead of the newly chosen file | Clear the pending file first; confirm deletes; keep the old object for recovery | S | Remove with pending and saved file makes no delete call |
| F5-012 | An untouched blank template can be saved, marked Reported and sent | Compare with the template and require findings or impression, on the server too | S | studyReportReady(template only) is false |
| F5-013 | Imaging tests inside a package have no screen to report them | Expand packages in the radiology dialog and save to the child | M | Package child with deptname Radiology is listed |
| F5-016 | Lab receipt shows the price before discount, and returns reprint as a sale invoice | Print stored totals, discount, payment and status; take type from the receipt | S | Receipt with totalAmount 800 prints 800; return prints as return |
| F5-017 | Returning one test from a discounted lab bill refunds its full price | Refund each line's share of the net amount, calculated on the server | S | refundForCart for the case above returns 250 |
| F5-018 | Processing a lab return can erase results entered after the invoice was opened | Server endpoint that marks lines returned inside one transaction with the refund | M | Return with a stale invoice keeps newer results |
| F5-019 | A bill can be saved and then reported as failed, leading to a second bill | Remove the localStorage copy; treat follow-up failures as warnings; add an idempotency key | S | setItem throwing does not reject the sale |
| F5-023 | Critical limits are entered for tests but never used | Check limits on entry, require acknowledgement, record who was informed, mark on the report | M | Value beyond the limit returns a critical status |
| F5-024 | Ranges typed for a master parameter are dropped when it already exists | Return 409 with the existing record and open it for editing; send name and units or lock them | S | Existing parameter with new ranges does not return plain success |
| F5-025 | Opening a test for editing changes its code | Generate the code only for new tests, on the server, and keep it fixed | S | Editing the price keeps the code |
| F5-026 | Lab stock items cannot be edited or deleted | Send the edited fields directly to the server; show errors | S | Saving with empty localStorage sends the update |
| F5-030 | Lab purchase return: editing or deleting one batch affects all batches of the item | Match by item and batch. | S |  |
| F6-003 | AI scan can put stock under a different medicine | Require exact normalised match, otherwise ask; show printed and matched names together | M | Two catalogue items sharing a prefix must return needsReview |
| F6-004 | The next purchase item opens with the previous item's batch number and expiry filled in | Reset to the initial state for each new item | S | Add two items and assert batch and expiry are blank for the second |
| F6-005 | The pharmacy bill never stays on screen after a sale, and would be blank if it did | setSelectedReceipt(receiptData) and clear the patient only when the bill is closed | S | Render sale page, check out, assert the bill lists the items |
| F6-006 | Printed bill and history ignore the discount | Print subtotal, discount and stored totalAmount | S | Receipt with discount prints totalAmount as Net |
| F6-007 | GST on sales is worked out on the tax-inclusive price, so tax is overstated | Use one shared inclusive GST helper rounded to paise | S | 112 at 12% gives 100 + 12 |
| F6-008 | GST rate and HSN are guessed from words in the product name, with 12% as default | Store HSN and dated GST rate per medicine; take purchase rate from the bill | M | Rate on item master is used for sale and purchase |
| F6-009 | Insurance sales are stored as UPI payments | Use checkoutData.paymentType in createSaleDoc | S | Insurance checkout posts paymentType Insurance |
| F6-010 | A partial purchase return is not possible | Add a quantity input keyed by itemId and batchNo | S | Return 2 of 10 and assert stock and amount |
| F6-011 | A purchase is shown as complete when stock was not added | Save receipt and stock together on the server | M | Failing PUT must not show success |
| F6-012 | After the sale is saved, a browser storage error tells staff to try again | Remove the cache; never fail a saved sale on a local write | S | setItem throwing must not reject createSaleDoc |
| F6-016 | Picking a medicine that is already in the cart dispenses two but bills one | Rebuild batches through updateQuantity for the new total | S | Add twice: sum of batch quantities equals item.quantity |
| F6-017 | Slow responses can restore an old cart, including another patient's medicines | Key the component by patient, use functional updates, ignore late replies, commit on blur | M | Resolve the request after the patient changes; cart stays empty |
| F6-018 | Internal transfer removes stock from different batches than it records, and cannot write off expired stock | Server endpoint that deducts the named batches and writes receipt and expense together; allow expired batches for write-off | M | Transfer from named batch reduces only that batch |
| F6-019 | A ward indent is closed even when some medicines were not dispensed | Track fulfilled quantity per line; close only when complete | M | Partial fulfilment leaves the indent open |
| F6-020 | Dispensing a ward indent ends in an error after the sale is saved | Remove the localStorage block and refetch the indents | S | Empty storage still completes |
| F6-021 | Stock page search shows every medicine as zero stock | Search inventory on the server and page the list | S | Searching a stocked item shows its quantity |
| F6-022 | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale | Merge tenant inventory search results into the picker | S | Item without medicineId is returned by the picker |
| F6-023 | A failed or double-clicked stock adjustment is applied twice, and added stock can have no expiry or price | One server operation with a required batch and an idempotency key; void instead of delete | M | Failure on line 2 leaves line 1 unchanged |
| F6-024 | Credit purchases are saved as fully paid with nothing due | Derive due from total minus paid; default paid by receipt type | S | Credit default gives due equal to total |
| F6-027 | The sale GST report always shows zero tax and zero taxable value | Save taxable, tax and net per line on the server and read those | M | Report of a real sale shows its tax |
| F6-028 | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills | Use the base without tax; store one rate per pack; render IGST total | S | Both cases above |
| F6-030 | GST report totals and Excel cover only the 50 rows on screen, miss part of the last day, and leave out sale returns | Server totals and full export; use day start and end; subtract returns | M | 60 sales give 60 rows and full totals |
| F7-001 | Commissions marked paid turn back to unpaid after a reload | Store settlements on the server keyed by earner + visit/receipt, with amount and user; make commissionId stable | L | audit/tests/F7-money.test.js F7-001 |
| F7-002 | Nurse desk keeps the previous patient's items when the patient is changed | Give each tab key={patientData.UMRNo}; key LabCart by user and patient, or drop it | S | Render NurseDescPage, add item, change patient, expect an empty cart |
| F7-003 | Editing any expense from the list always fails | Keep display text in a separate field such as modifiedByLabel | S | audit/tests/F7-money.test.js F7-003 |
| F7-004 | Commission reports and PRO progress use the time the page was loaded, not the bill date | Filter on receiptDate | S | Commission on a bill dated last month appears only in last month |
| F7-005 | GST report totals cover only the 50 rows on screen | Compute totals on the server for the full filter; export all rows | M | 60 receipts: total equals the sum of 60 |
| F7-008 | A service bill can be saved while the screen keeps the cart and shows no error, so staff bill again | Do both in one server call with a client-generated id; show errors | M | Failing admission update plus retry creates one bill |
| F8a-003 | Home medicines and test results are deleted from printed clinical notes | Remove only lines explicitly produced by the order section | M | Automate the repro and assert: History and findings kept |
| F8a-006 | Editing an old progress note repeats its orders | Edits change text only unless the doctor adds a new order | M | Automate the repro and assert: Only text changes |
| F8a-007 | Extracted test is replaced by the first search hit | Require exact name/code, otherwise show a picker | S | Automate the repro and assert: Doctor is asked to choose |
| F8a-008 | Different tests are treated as duplicates | Compare catalogue id or code | S | Automate the repro and assert: Both are ordered |
| F8a-009 | Billing puts a similar but wrong test or medicine in the cart | Match by id/code; require staff to confirm any substitute | M | Automate the repro and assert: Exact item, or a prompt |
| F8a-010 | Discharge bill ignores insurance exclusions and limits that the server applies | Use the server calculation as the only source at discharge | M | Automate the repro and assert: Same cover as the server calculation |
| F8a-012 | Every failed save is automatically sent a second time | Set mutations.retry to false; add idempotency keys to creates | S | Automate the repro and assert: One record |
| F8a-013 | Logout leaves the previous user's patient data in memory | Clear the query cache and reset Redux on login and logout | S | Automate the repro and assert: Nothing from hospital A is shown |
| F8a-014 | Two tabs with different logins mix users | Listen for token changes and force a reload | S | Automate the repro and assert: Tab 1 logs out or reloads |
| F8a-017 | New antibiotic rows default to Sensitive | Start blank and block saving until S, I or R is chosen | S | Automate the repro and assert: Result must be chosen |
| F8a-019 | Lab print pages insert unescaped text as HTML | Escape all values; sanitise rich text | S | Automate the repro and assert: Markup shown as text |
| F8b-002 | Typed directions lose or change doses when turned into dose times | Parse amount before or after the slot; if any part is unparsed leave the grid empty | M | - |
| F8b-003 | 'Once a week' in typed directions becomes a daily morning dose | Detect week/month/alternate-day wording first and set the unit | S | - |
| F8b-004 | Dose units are lost and injections are then printed in IU | Keep the entered unit; never invent IU | S | - |
| F8b-005 | Quantity multiplies IU, mg or ml as if they were packs | Calculate only for tablets, capsules and sachets; ask for quantity otherwise | M | - |
| F8b-006 | Discharge page reuses cached bills for up to 30 minutes | Use staleTime 0 and refetchOnMount 'always' for billing; block settlement while fetching | S | - |
| F8b-007 | Dictating a note on a computer repeats the words many times | Send only final results to onResult | S | - |
| F8b-008 | Removing a procedure suggestion can delete the note sections below it | End the skip on any known section header | S | - |
| F8b-009 | X-ray and MRI reports open with the wrong study template | Use word boundaries and fall back to the general template | S | - |
| F8b-010 | Deleting a wrongly uploaded report leaves its AI text and impression on the patient | Track file-derived text and clear it with the file; check the delete response | S | - |
| F8b-011 | Babies are sent to the discharge AI as '70 and above' | Parse age units; send the age in years, months or days | S | - |
| F8b-012 | Printed documents can carry the signature of the first doctor in the staff list | Print no signature when the signer is unknown | S | - |
| F8b-024 | Injections without a stored type print as 'Tab' | Keep the form word from the name when type is empty | S | - |
| F9a-001 | Changing an appointment's status overwrites its stored date with display text, then swaps day and month | Send only changed fields; keep display values in separate properties; validate slotDate as yyyy-MM-dd on the server; repair existing rows | S | Confirm an appointment and assert slotDate is unchanged |
| F9a-002 | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' | Convert on the server in one transaction keyed by appointment id; separate 'billed but not linked' from payment failure; stop storing bills in localStorage | S |  |
| F9a-004 | Doctors with no fee, or a fee of 0, are billed at 500 rupees | Use the saved fee including 0; block billing with a clear message when no fee exists | S |  |
| F9a-015 | Dashboard Refresh loads all-time figures while the label still says Today | Use onClick={() => fetchDashboardData(timeframe)}; return 400 for an unknown timeframe | S |  |
| F9a-017 | Dashboard and digest count discounts and unpaid consultation bills as collections | Use totalAmount for billed revenue; report collections separately from payments | S |  |
| F9a-022 | Any staff login can send the hospital's income report to any phone, or add itself to the nightly report | Limit these routes to SuperAdmin/Admin (Accountant read-only); log every change and send | S |  |
| F9a-023 | An expired tariff blocks the renewed tariff, so insurance cover becomes zero | Pick the tariff that matches both company and date, newest first. Reject overlapping dates on save. | S |  |
| F9a-024 | An exclusion for one condition removes the whole service for every patient of that insurer | Compare the condition with the stay diagnosis, or ask staff to confirm per bill. Until then say in the form that the whole service is excluded. | S |  |
| F9b-001 | Consent PDF upload sends no login token, so the server rejects every upload | Send the token as mongoUploadOutsideReport does | S | Upload a consent PDF while logged in and expect success |
| F9b-002 | Public OP registration turns a decimal age into a different age | Reject non-integers, or accept years, months and days separately | S | Post age 1.5 and expect a 400 or 1.5 years, never 15 |
| F9b-003 | Outside reports button can show and save the previous patient's reports on the next patient | Key the component by patient and visit, and clear visit at the start of the effect | S |  |
| F9c-002 | Patient search can select a patient from the previous result list | Cancel stale requests, clear the list on typing, reset selectedRow on data change. | S |  |
| F9c-004 | Radiology report printed from the chart carries the viewer's signature | Store the reporting radiologist and print that person. | S |  |
| F9c-005 | Consent forms and bills print the signature of the first active staff member of a role | Print only the recorded signer, else leave a blank line. | S |  |

## Step 4

The 215 P2 and 52 P3 issues are in `19-all-issues.csv`.

## Shared fixes that close many issues

1. Version check on every update, returning 409 to old screens.
2. Permission on every route, denied by default.
3. One server transaction for a sale, refund or discharge, with a request key to stop duplicates.
4. Medicines matched by row or item code, never by partial name.
5. Lab results stored with their units, range and flag at the time of saving.
