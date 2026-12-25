# Frontend audit

Issues found mainly from `hms`. Full fields are in `19-all-issues.csv`.

The production build passes. Lint reports 29 errors and 528 warnings; the errors include 5 conditional hooks in `staffDashboardCharts.jsx` and 3 duplicate keys in `batchExpiryUtils.js`. There are no frontend tests.

326 issues: P0 20, P1 127, P2 141, P3 38.

### F2-001 (P0, source-confirmed): Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults

- Where: hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx:1330,1386,1441,1461,1626,1843 hms-server/routes/dischargeDraft.js:458-516
- What happens: getDischargeSummary catches every load error and returns null. The screen then sets draftLoadComplete and may run first-open AI autofill and save. Tab hide, unload, unmount or Close calls flushNow with force:true, which skips the hasContent check and POSTs every field, including an empty medicines list.
- Patient or money impact: Discharge medicines or warnings can vanish from the summary.; None direct
- Fix: Surface load errors and keep saves disabled until a load succeeds; add a version check (409) to POST.

### F2-002 (P0, verified-broken): Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits

- Where: hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx:1391,1441-1463,1465 hms-server/routes/dischargeDraft.js:435-524
- What happens: flushNow always passes force:true, so it saves even when nothing changed. It is not gated on documentOnly or edit rights. Hiding the tab or closing the screen therefore posts the whole document as it was when opened.
- Patient or money impact: An old dose or medicine list can return and then be signed.; None direct
- Fix: Save only when dirty and editable; send the loaded updatedAt and reject stale writes.

### F2-003 (P0, source-confirmed): Unrecorded allergy status prints as 'No known drug allergies'

- Where: hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx:3131-3134,3230 
- What happens: When allergiesHistory is empty, the generated document states 'No known drug allergies.' as fact.
- Patient or money impact: A later prescriber may rely on a false negative.; None direct
- Fix: Print 'Not recorded' for blank; require an explicit NKDA choice.

### F2-008 (P0, source-confirmed): One failed admissions request before a save wipes the stay's notes, vitals, treatment or orders

- Where: hms/src/Pages/DoctorApp/PatientRecordScreen.jsx:904-907,973-988,991-1000,1342-1390,1418-1522,1559-1566 hms-server/routes/ipAdmissions.js:675-767
- What happens: Every chart save first calls loadRecord for a fresh copy, but loadRecord turns a failed admissions request into an empty list. The snapshot then has empty arrays. saveAdmission still holds the old activeAdmissionId and PUTs an array containing only the new entry.
- Patient or money impact: Drug chart, notes and observations lost during care.; None direct
- Fix: Let snapshot errors throw, refuse to save without the matching admission, and append on the server with $push.

### F2-011 (P0, source-confirmed): If patient lookup fails in ERA, the previous patient's details are saved onto the newly selected patient

- Where: hms/src/Pages/DoctorApp/EmergencyAssessmentForm.jsx:829-868,658-660 hms-server/utils/admitPatient.js:255,321; hms-server/utils/patientFields.js:assignPersonEdits
- What happens: handlePatientFromDialog sets selectedPatientId to patient B before fetching B. If the fetch fails the error is only logged, and the form still holds patient A or typed details. Admit then sends B's UMR with A's name, phone, allergies and history.
- Patient or money impact: Wrong allergies and history on B.; None direct
- Fix: Set the UMR only after a successful load; show the error; have the server reject identity mismatch.

### F2-012 (P0, source-confirmed): Switching patient in ERA keeps the previous patient's ER note, vitals and exam

- Where: hms/src/Pages/DoctorApp/EmergencyAssessmentForm.jsx:829-864,931-942 hms-server/utils/admitPatient.js:stayPayload
- What happens: After choosing another patient only identity fields, treatment and investigations are replaced. ernote, eraVitals, GCS, pupils, consciousness, MLC number, height, weight, counselling, eraAiDraft, casualtyInvestigations and draftId stay. The current AI review chart is not cleared either.
- Patient or money impact: Treatment decisions based on another patient's findings.; None direct
- Fix: When a different patient was selected, start from createEraFormDefaults, clear the review chart and draft id.

### F2-013 (P0, source-confirmed): 'New person' in ERA keeps the previous patient's allergies, history and contacts

- Where: hms/src/Pages/DoctorApp/EmergencyAssessmentForm.jsx:1176-1185 hms-server/utils/admitPatient.js:pickPerson use; hms-server/utils/patientFields.js:PERSON_KEYS
- What happens: onUseNewPerson clears only sourceUmr, name, age and phone. Gender, address, emergency contact, allergies, past history, past medications and personal history stay and are stored on the new patient.
- Patient or money impact: False allergy and history on the new patient.; None direct
- Fix: Reset all person fields to defaults.

### F2-019 (P0, verified-broken): When a test is repeated on the same day, the summary prints the earliest result and hides the latest

- Where: hms/src/Pages/DoctorApp/DischargeSummaryScreen.jsx:2676-2762 hms-server/routes/diagnosticsReceipts.js:508
- What happens: Results are stored by panel, parameter and calendar date. The API returns receipts newest first, so each older receipt of the same day overwrites the newer one. Nothing on the page shows that a result was left out. Repeats between the first and last date are also dropped with no note.
- Patient or money impact: A late critical value is missing from the discharge summary.; None direct
- Fix: Key by date and time, or keep the newest per day, and state that interim results were omitted.

### F3-001 (P0, source-confirmed): Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription

- Where: hms/src/Pages/DoctorApp/PrescriptionScreen.jsx:1143-1155,1652-1689 hms-server/routes/prescriptions.js:1241-1305
- What happens: Back, unmount and pagehide all call the flush. It has no 'changed' check and sends the full medicine list, test list and notes held by that screen. Nurses can write visits (helpers/doctorPatientAccess.js:24) and use the same route (App.jsx:404-421). Adds the automatic trigger to B1-019.
- Patient or money impact: Prescribed medicines, tests and notes disappear without warning; None direct
- Fix: Track dirty fields per section, send only those, and add a version check on PUT

### F3-002 (P0, potential): A failed visit load is shown as an empty visit and can be saved over the real prescription on leaving

- Where: hms/src/Pages/DoctorApp/PrescriptionScreen.jsx:303-308,1652-1669 hms-server/routes/prescriptions.js:1241-1305
- What happens: Visit list and visit requests each catch errors and return null or []. If the patient loads but both visit requests fail, the screen opens as an empty writable visit and the leave flush PUTs empty arrays. Same pattern as F2-001 on a different screen.
- Patient or money impact: Whole prescription can be erased; None direct
- Fix: Keep a loadFailed state, block save and flush until the visit loads

### F5-002 (P0, source-confirmed): Saving one test of a package writes back old copies of the other tests in it

- Where: hms/src/Pages/Lab/SaleBills/LabResultManager.jsx:1101-1135; hms/src/services/mongoDiagnosticsReceiptsService.js:480-578 hms-server/routes/diagnosticsReceipts.js:577
- What happens: For a package child the client rebuilds includedTests from the receipt loaded when the screen opened. The service re-reads the bill but then replaces includedTests with that old copy. Results another technician saved meanwhile are erased, however long ago they were saved. This is wider than B2-006, which needs two requests at the same moment.
- Patient or money impact: Reported results disappear without a warning; 
- Fix: Server endpoint that updates one test or one parameter with a version check; never send sibling tests

### F5-009 (P0, verified-broken): Abnormal results print as normal when printed straight after entry

- Where: hms/src/Pages/Lab/SaleBills/LabResultManager.jsx:946-958,1211-1214,3330; hms/src/Pages/Lab/SaleBills/LabResultPrintPreview.jsx:66-88,415-420; hms/src/helpers/clinicalReportPrint.js:677 
- What happens: Typing a value sets isAbnormal false in the results map with the note 'will be calculated on save'. Save computes the flag for the stored copy but never updates the map. Print prefers the map, so the red and bold marking is missing until the bill is closed and opened again. Unsaved values can also be printed.
- Patient or money impact: Critical value handed over without a flag; 
- Fix: Print from the saved receipt only, or compute the flag in the print step with the patient's range

### F6-001 (P0, verified-broken): AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice)

- Where: hms/src/Pages/Pharmacy/Checkout.jsx:494-502; hms/src/Pages/Pharmacy/Sale/CreatePharmacySale.jsx:131 hms-server/services/pharmacyInvoiceAiService.js:221-222,289-290
- What happens: Manual purchase entry stores unitRate and unitMRP per PACK (ItemDetailsForm labels them Unit and computes the per-piece value by dividing by packSize). The AI scanner returns unitRate and unitMRP already divided by packSize. Checkout copies either value into batch.mrp with pack_size, and the sale screen divides batch.mrp by pack_size again.
- Patient or money impact: None direct; 90% revenue loss on pack-of-10 items, with purchase cost understated the same way
- Fix: Return per-pack unitRate/unitMRP from the scanner and name fields explicitly (mrpPerPack, mrpPerUnit); correct stock already loaded from scans

### F6-002 (P0, verified-broken): AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable

- Where: hms/src/components/Pharmacy/AiInvoiceScanModal.jsx:433-456; hms/src/Pages/Pharmacy/Purchase/PurchaseBill.jsx:197-215 hms-server/services/pharmacyInvoiceAiService.js:215,219,224,244-250,281
- What happens: A missing or unparseable expiry becomes today + 2 years, a missing batch becomes BAT-nnnn, a missing MRP becomes cost x 1.25, and GST 0% becomes 12%. Nothing marks these as invented. The modal only lets staff tick lines, and scanned lines skip the expiry and batch checks of the manual form.
- Patient or money impact: Expired or short-dated medicine can be dispensed as valid; Wrong MRP and GST
- Fix: Return null plus a needsReview flag; run scanned lines through the same validation as manual lines

### F8a-001 (P0, verified-broken): Printed OPD prescription drops Allergies and several history/diagnosis headings

- Where: hms/src/components/Prescription/PrescriptionPrintBody.jsx:76-104; hms/src/helpers/ipdClinicalNoteApply.js:1097-1177,1390-1408 
- What happens: The print body adds 'Allergies:' and then passes the note through cleanAndDeduplicateClinicalNote, whose composer only emits Complaints, History, Examination, Diagnosis and Advice. Chief complaints, Past history, Systemic examination, Provisional diagnosis and Procedures are not in its accepted keys either. Allergy line is removed; PublicPrescriptionView prints allergies separately (line 453-456) so only that page still shows them. Separate from B3-001 (server formatter)..
- Patient or money impact: Pharmacist or next doctor is not warned of a known allergy; Indirect or none
- Fix: Print allergies outside the cleaner and pass unknown sections through unchanged

### F8a-002 (P0, verified-broken): Comma splitting turns denied symptoms into present symptoms

- Where: hms/src/helpers/ipdClinicalNoteApply.js:1239-1283; hms/src/components/Prescription/PrescriptionPrintBody.jsx:76-104 
- What happens: splitClinicalFacts splits short lines on commas without carrying the negation. Bullets read 'No fever', 'cough', 'vomiting'.
- Patient or money impact: Record states symptoms the patient denied; Indirect or none
- Fix: Do not split a line that contains a negation; preserve the doctor's wording

### F8a-004 (P0, verified-broken): IPD AI Write dose change can stop the old dose and never chart the new one

- Where: hms/src/Pages/DoctorApp/PatientRecordScreen.jsx:1916-1950; hms/src/helpers/ipdClinicalNoteApply.js:782-792; hms/src/helpers/clinicalNoteMatcher.js:519-564 
- What happens: Stops are applied first, then appendIpdTreatment skips a new medicine that matches any existing row, including stopped rows and other strengths. The note still lists it as ordered. ERA (eraAiWriteApply.js:217) and packages (clinicalOrderPackageApply.js:324) share it. Telma 40 is stopped, Telma 80 is skipped with no warning.
- Patient or money impact: Missed doses while the note says the drug was ordered; Indirect or none
- Fix: Compare only with active rows and include strength, route and dose; warn on every skipped order

### F8a-005 (P0, verified-broken): AI stop/restart in the browser matches the wrong medicines

- Where: hms/src/helpers/ipdClinicalNoteApply.js:612-672,713-777; hms/src/helpers/clinicalNoteMatcher.js:478-512 
- What happens: isSameMedicine uses substring and alias matching, and every match is changed. Client copy of the fault in B3-003 (server). Noradrenaline, or every insulin, is also stopped.
- Patient or money impact: Life-supporting drug stopped, or wrong drug restarted; Indirect or none
- Fix: Stop by treatment row id chosen in review; require exact match otherwise

### F8b-001 (P0, source-confirmed): Two strengths of one medicine taken together are printed as a taper

- Where: hms/src/helpers/prescriptionDose.js:1069-1088,1091-1110; hms/src/components/Prescription/PrescriptionPrintBody.jsx:513; hms/src/Pages/DoctorApp/PrescriptionScreen.jsx:922 
- What happens: Adjacent rows with the same brand and different strengths are always treated as taper steps. The second row's directions are replaced with 'Then take ... for the next N days'. Applies to saved AI medicines and to OPD, ERA, discharge and public prints.
- Patient or money impact: Patient may take the second strength only after the first course ends, so the daily dose is wrong; -
- Fix: Group only on an explicit taper flag; never rewrite stored directions at print time

### F9c-001 (P0, verified-broken): Typing a fractional dose stores a much larger whole number

- Where: hms/src/components/PrescriptionDosageCell/PrescriptionDosageCell.jsx:27-42,76-81; hms/src/Pages/DoctorApp/PrescriptionForm.jsx:1028-1041 
- What happens: The dose cleaner strips slash and space and commits on each keystroke: 1/4 becomes 14, 3/4 becomes 34, 1 1/2 becomes 112. Quantity is recomputed from it. No upper cap seen in the code read.
- Patient or money impact: Overdose if the dose is not noticed; Wrong quantity billed
- Fix: Parse fractions or reject them with a message; add a dose cap.

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
| F1-002 | P1 | potential | applyPending reports applied:true after a failed save | Return the real save result and keep the draft when the save fails |
| F1-003 | P1 | potential | Save and voice errors are set in state but never rendered | Show save and voice errors in the panel |
| F1-004 | P1 | potential | Renaming a medicine keeps the old item_code/strength/dosage | Clear item code, strength and dosage when the name changes |
| F1-006 | P1 | verified-broken | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy | Check allergies against molecule and class data from the medicine master, on the server; normalise NKDA wording |
| F2-004 | P1 | source-confirmed | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print | Render stored HTML unchanged once approved. |
| F2-007 | P1 | source-confirmed | Custom headings with certain titles disappear from the discharge document without warning | Filter only at AI ingestion. |
| F2-010 | P1 | source-confirmed | Marking one sample as sent changes every investigation with the same code | Give each order an id and match on it. |
| F2-014 | P1 | source-confirmed | ERA drafts with the same name and no phone overwrite each other | De-duplicate by draftId only. |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill | Send billing fields only in clinical mode, and give settlement its own endpoint that works after discharge. |
| F2-018 | P1 | verified-broken | Discharging a patient changes the date, time and condition on a signed summary | Skip summary writes when approved; keep actual discharge time on the admission. |
| F2-020 | P1 | verified-broken | Lab reference ranges on the summary use the adult male range for women and children | Reuse the lab report's age and sex range selection. |
| F2-021 | P1 | source-confirmed | 'Continue inpatient' invents a 5-day course and drops the route | Copy route, leave unknown fields blank and block signing until they are filled. |
| F2-022 | P1 | source-confirmed | Pending tests and imaging without an impression are left out of the summary with no notice | Add a results-awaited list and a warning at signing. |
| F2-023 | P1 | verified-broken | Summary HTML is not properly sanitised on the public page | Sanitise with an allow-list library on save and render, and escape all values. |
| F3-003 | P1 | verified-broken | Saving changes the dose times the doctor chose: Morning+Night and Morning+Afternoon both become Morning+Evening | Only fill default times when the doctor gave none; never remap explicit slots |
| F3-004 | P1 | source-confirmed | AI-drafted or imported medicines are saved to the visit on leaving even if the doctor never confirmed them | Persist drafts separately and require an explicit Save to write the prescription |
| F3-005 | P1 | source-confirmed | On another doctor's visit the editor looks usable and says items were added, but nothing is saved | Pass readOnly to the panel and throw on refused saves |
| F3-006 | P1 | source-confirmed | Printing or sending an OPD prescription uses the older saved copy, without the edits on screen | Await a successful save, then print or send that returned version; block on failure |
| F3-007 | P1 | source-confirmed | If the save on leaving fails, the doctor is taken away with no warning and the work is lost | Stay on the page when the save fails; keep a per-visit draft; warn on tab close |
| F3-008 | P1 | source-confirmed | A nurse save permanently blanks older complaints and diagnosis on a visit without doctor notes | Do not send these fields unless migrated in the same save |
| F3-009 | P1 | source-confirmed | Continue Last Rx discards unsaved edits and imports last visit's weight and height as today's | Merge with live review state; leave weight/height unticked and dated; correct the message |
| F3-011 | P1 | verified-broken | Every OPD save drops generic name, route and special notes, resets quantity, and strips codes from tests | Merge edits onto the original item |
| F3-014 | P1 | potential | If the patient fails to load, the consultation screen says 'No known allergies documented.' | Show an error and never state allergy status without loaded data |
| F3-015 | P1 | source-confirmed | Doctor's Today queue silently stops at 100 visits | Page through the API or use server counts and paging |
| F3-016 | P1 | source-confirmed | Changing the queue tab from page 2 shows 'All Patients Attended' while patients are waiting | Set page 1 on tab change and clamp to totalPages |
| F3-022 | P1 | source-confirmed | One tap on a vitals template records a full set of unmeasured values and replaces typed ones | Remove value templates for vitals, or fill only blanks and require confirmation per value |
| F4-001 | P1 | source-confirmed | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run | Create the final receipt inside the discharge endpoint in one transaction with an idempotency key. |
| F4-002 | P1 | source-confirmed | Overpaid advances are hidden: no refund is shown or recorded at discharge | Show refund due and post a refund receipt with method and approver. |
| F4-003 | P1 | source-confirmed | Partly returned lab bills count the refunded money as still paid | Subtract refundAmount of lab returns from paid. |
| F4-004 | P1 | source-confirmed | Discharge bill ignores failed or unfinished loading and can settle with charges missing | Block actions and print until all queries succeed; compute the bill on the server. |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge | Use receipt totalAmount, with discount shown as a line. |
| F4-007 | P1 | source-confirmed | Opening an old final bill recalculates insurance and the balance from today's tariff | Store an immutable bill snapshot at discharge and render it. |
| F4-011 | P1 | source-confirmed | Vital signs window is always empty, and its logic would call low readings "Above the norm" | Read vitals from the selected stay; flag low, high and diastolic. |
| F4-018 | P1 | source-confirmed | Stopping, editing or giving one medicine changes every entry with the same item code | Give each order a unique lineId and match on it |
| F4-019 | P1 | source-confirmed | Failed dose or stop save ends with a success message | Rethrow from the inner handlers and apply local state only after the save |
| F4-020 | P1 | source-confirmed | The same dose can be recorded twice | Check the fresh row for doseTime and doseDate before saving, and enforce it on the server |
| F4-021 | P1 | source-confirmed | Late, missed, refused or after-midnight doses cannot be charted | Allow late entry with time and reason; add missed, refused and undo |
| F4-022 | P1 | source-confirmed | Nursing medicine table does not show route, strength or form | Show route, strength and frequency beside the name |
| F4-023 | P1 | source-confirmed | Drops default to the Topical route, which removes all dose times | Add Eye, Ear, Nasal and Inhaled routes and keep times for all routes |
| F4-025 | P1 | source-confirmed | No allergy or duplicate-drug warning when prescribing for an inpatient | Show allergies in the form and warn on a name or generic match; later use a drug database |
| F4-027 | P1 | source-confirmed | Lab, prescription and outside-report lists say "none found" when loading failed | Show a separate error state with Retry |
| F4-028 | P1 | source-confirmed | Adding a Specialist or Referral replaces the primary consultant | Only a Primary change should end the primary and change doctorId; refuse closed stays |
| F4-029 | P1 | source-confirmed | Admission and Treatment summary pages show the same invented clinical text for every patient | Remove both routes, both files and the redirect |
| F5-001 | P1 | verified-broken | Entering one value marks the whole test, and the bill, as completed | Complete only when every required parameter has a value or is marked not done; otherwise in-progress |
| F5-003 | P1 | source-confirmed | No record of who entered, approved or changed a result | Set user and time on the server from the token; keep result versions; add verify and amend states |
| F5-004 | P1 | source-confirmed | Printed lab report shows adult reference ranges for children | Pass the patient and use formatNormalRangeForPatient in every print and preview |
| F5-005 | P1 | source-confirmed | Reprinted reports carry today's date instead of the report date | Print collected and reported dates from the item; keep a separate Printed on line |
| F5-006 | P1 | source-confirmed | Reports are signed with the first technician or doctor in the staff list | Print only the stored verifier of that result |
| F5-008 | P1 | potential | Missing parameter names are matched by position, so a result can move to another parameter | Match by parameter id only; keep unmatched old rows |
| F5-010 | P1 | source-confirmed | PDF text read by AI can land in a different study | Capture the study id and ignore late replies, as LabReportScan does; ask before replacing typed text |
| F5-011 | P1 | source-confirmed | Remove deletes the stored report PDF instead of the newly chosen file | Clear the pending file first; confirm deletes; keep the old object for recovery |
| F5-012 | P1 | source-confirmed | An untouched blank template can be saved, marked Reported and sent | Compare with the template and require findings or impression, on the server too |
| F5-013 | P1 | source-confirmed | Imaging tests inside a package have no screen to report them | Expand packages in the radiology dialog and save to the child |
| F5-016 | P1 | source-confirmed | Lab receipt shows the price before discount, and returns reprint as a sale invoice | Print stored totals, discount, payment and status; take type from the receipt |
| F5-017 | P1 | source-confirmed | Returning one test from a discounted lab bill refunds its full price | Refund each line's share of the net amount, calculated on the server |
| F5-018 | P1 | source-confirmed | Processing a lab return can erase results entered after the invoice was opened | Server endpoint that marks lines returned inside one transaction with the refund |
| F5-019 | P1 | source-confirmed | A bill can be saved and then reported as failed, leading to a second bill | Remove the localStorage copy; treat follow-up failures as warnings; add an idempotency key |
| F5-023 | P1 | source-confirmed | Critical limits are entered for tests but never used | Check limits on entry, require acknowledgement, record who was informed, mark on the report |
| F5-024 | P1 | source-confirmed | Ranges typed for a master parameter are dropped when it already exists | Return 409 with the existing record and open it for editing; send name and units or lock them |
| F5-025 | P1 | source-confirmed | Opening a test for editing changes its code | Generate the code only for new tests, on the server, and keep it fixed |
| F5-026 | P1 | source-confirmed | Lab stock items cannot be edited or deleted | Send the edited fields directly to the server; show errors |
| F5-030 | P1 | source-confirmed | Lab purchase return: editing or deleting one batch affects all batches of the item | Match by item and batch. |
| F6-003 | P1 | potential | AI scan can put stock under a different medicine | Require exact normalised match, otherwise ask; show printed and matched names together |
| F6-004 | P1 | source-confirmed | The next purchase item opens with the previous item's batch number and expiry filled in | Reset to the initial state for each new item |
| F6-005 | P1 | source-confirmed | The pharmacy bill never stays on screen after a sale, and would be blank if it did | setSelectedReceipt(receiptData) and clear the patient only when the bill is closed |
| F6-006 | P1 | source-confirmed | Printed bill and history ignore the discount | Print subtotal, discount and stored totalAmount |
| F6-007 | P1 | verified-broken | GST on sales is worked out on the tax-inclusive price, so tax is overstated | Use one shared inclusive GST helper rounded to paise |
| F6-008 | P1 | source-confirmed | GST rate and HSN are guessed from words in the product name, with 12% as default | Store HSN and dated GST rate per medicine; take purchase rate from the bill |
| F6-009 | P1 | source-confirmed | Insurance sales are stored as UPI payments | Use checkoutData.paymentType in createSaleDoc |
| F6-010 | P1 | source-confirmed | A partial purchase return is not possible | Add a quantity input keyed by itemId and batchNo |
| F6-011 | P1 | source-confirmed | A purchase is shown as complete when stock was not added | Save receipt and stock together on the server |
| F6-012 | P1 | potential | After the sale is saved, a browser storage error tells staff to try again | Remove the cache; never fail a saved sale on a local write |
| F6-016 | P1 | verified-broken | Picking a medicine that is already in the cart dispenses two but bills one | Rebuild batches through updateQuantity for the new total |
| F6-017 | P1 | potential | Slow responses can restore an old cart, including another patient's medicines | Key the component by patient, use functional updates, ignore late replies, commit on blur |
| F6-018 | P1 | source-confirmed | Internal transfer removes stock from different batches than it records, and cannot write off expired stock | Server endpoint that deducts the named batches and writes receipt and expense together; allow expired batches for write-off |
| F6-019 | P1 | source-confirmed | A ward indent is closed even when some medicines were not dispensed | Track fulfilled quantity per line; close only when complete |
| F6-020 | P1 | verified-broken | Dispensing a ward indent ends in an error after the sale is saved | Remove the localStorage block and refetch the indents |
| F6-021 | P1 | source-confirmed | Stock page search shows every medicine as zero stock | Search inventory on the server and page the list |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale | Merge tenant inventory search results into the picker |
| F6-023 | P1 | source-confirmed | A failed or double-clicked stock adjustment is applied twice, and added stock can have no expiry or price | One server operation with a required batch and an idempotency key; void instead of delete |
| F6-024 | P1 | source-confirmed | Credit purchases are saved as fully paid with nothing due | Derive due from total minus paid; default paid by receipt type |
| F6-027 | P1 | verified-broken | The sale GST report always shows zero tax and zero taxable value | Save taxable, tax and net per line on the server and read those |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills | Use the base without tax; store one rate per pack; render IGST total |
| F6-030 | P1 | source-confirmed | GST report totals and Excel cover only the 50 rows on screen, miss part of the last day, and leave out sale returns | Server totals and full export; use day start and end; subtract returns |
| F7-001 | P1 | verified-broken | Commissions marked paid turn back to unpaid after a reload | Store settlements on the server keyed by earner + visit/receipt, with amount and user; make commissionId stable |
| F7-002 | P1 | source-confirmed | Nurse desk keeps the previous patient's items when the patient is changed | Give each tab key={patientData.UMRNo}; key LabCart by user and patient, or drop it |
| F7-003 | P1 | verified-broken | Editing any expense from the list always fails | Keep display text in a separate field such as modifiedByLabel |
| F7-004 | P1 | source-confirmed | Commission reports and PRO progress use the time the page was loaded, not the bill date | Filter on receiptDate |
| F7-005 | P1 | source-confirmed | GST report totals cover only the 50 rows on screen | Compute totals on the server for the full filter; export all rows |
| F7-008 | P1 | source-confirmed | A service bill can be saved while the screen keeps the cart and shows no error, so staff bill again | Do both in one server call with a client-generated id; show errors |
| F8a-003 | P1 | source-confirmed | Home medicines and test results are deleted from printed clinical notes | Remove only lines explicitly produced by the order section |
| F8a-006 | P1 | source-confirmed | Editing an old progress note repeats its orders | Edits change text only unless the doctor adds a new order |
| F8a-007 | P1 | source-confirmed | Extracted test is replaced by the first search hit | Require exact name/code, otherwise show a picker |
| F8a-008 | P1 | source-confirmed | Different tests are treated as duplicates | Compare catalogue id or code |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart | Match by id/code; require staff to confirm any substitute |
| F8a-010 | P1 | source-confirmed | Discharge bill ignores insurance exclusions and limits that the server applies | Use the server calculation as the only source at discharge |
| F8a-012 | P1 | source-confirmed | Every failed save is automatically sent a second time | Set mutations.retry to false; add idempotency keys to creates |
| F8a-013 | P1 | source-confirmed | Logout leaves the previous user's patient data in memory | Clear the query cache and reset Redux on login and logout |
| F8a-014 | P1 | source-confirmed | Two tabs with different logins mix users | Listen for token changes and force a reload |
| F8a-017 | P1 | source-confirmed | New antibiotic rows default to Sensitive | Start blank and block saving until S, I or R is chosen |
| F8a-019 | P1 | potential | Lab print pages insert unescaped text as HTML | Escape all values; sanitise rich text |
| F8b-002 | P1 | source-confirmed | Typed directions lose or change doses when turned into dose times | Parse amount before or after the slot; if any part is unparsed leave the grid empty |
| F8b-003 | P1 | source-confirmed | 'Once a week' in typed directions becomes a daily morning dose | Detect week/month/alternate-day wording first and set the unit |
| F8b-004 | P1 | source-confirmed | Dose units are lost and injections are then printed in IU | Keep the entered unit; never invent IU |
| F8b-005 | P1 | source-confirmed | Quantity multiplies IU, mg or ml as if they were packs | Calculate only for tablets, capsules and sachets; ask for quantity otherwise |
| F8b-006 | P1 | source-confirmed | Discharge page reuses cached bills for up to 30 minutes | Use staleTime 0 and refetchOnMount 'always' for billing; block settlement while fetching |
| F8b-007 | P1 | source-confirmed | Dictating a note on a computer repeats the words many times | Send only final results to onResult |
| F8b-008 | P1 | source-confirmed | Removing a procedure suggestion can delete the note sections below it | End the skip on any known section header |
| F8b-009 | P1 | source-confirmed | X-ray and MRI reports open with the wrong study template | Use word boundaries and fall back to the general template |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient | Track file-derived text and clear it with the file; check the delete response |
| F8b-011 | P1 | source-confirmed | Babies are sent to the discharge AI as '70 and above' | Parse age units; send the age in years, months or days |
| F8b-012 | P1 | potential | Printed documents can carry the signature of the first doctor in the staff list | Print no signature when the signer is unknown |
| F8b-024 | P1 | source-confirmed | Injections without a stored type print as 'Tab' | Keep the form word from the name when type is empty |
| F9a-001 | P1 | verified-broken | Changing an appointment's status overwrites its stored date with display text, then swaps day and month | Send only changed fields; keep display values in separate properties; validate slotDate as yyyy-MM-dd on the server; repair existing rows |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' | Convert on the server in one transaction keyed by appointment id; separate 'billed but not linked' from payment failure; stop storing bills in localStorage |
| F9a-004 | P1 | verified-broken | Doctors with no fee, or a fee of 0, are billed at 500 rupees | Use the saved fee including 0; block billing with a clear message when no fee exists |
| F9a-015 | P1 | source-confirmed | Dashboard Refresh loads all-time figures while the label still says Today | Use onClick={() => fetchDashboardData(timeframe)}; return 400 for an unknown timeframe |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections | Use totalAmount for billed revenue; report collections separately from payments |
| F9a-022 | P1 | source-confirmed | Any staff login can send the hospital's income report to any phone, or add itself to the nightly report | Limit these routes to SuperAdmin/Admin (Accountant read-only); log every change and send |
| F9a-023 | P1 | verified-broken | An expired tariff blocks the renewed tariff, so insurance cover becomes zero | Pick the tariff that matches both company and date, newest first. Reject overlapping dates on save. |
| F9a-024 | P1 | verified-broken | An exclusion for one condition removes the whole service for every patient of that insurer | Compare the condition with the stay diagnosis, or ask staff to confirm per bill. Until then say in the form that the whole service is excluded. |
| F9b-001 | P1 | source-confirmed | Consent PDF upload sends no login token, so the server rejects every upload | Send the token as mongoUploadOutsideReport does |
| F9b-002 | P1 | verified-broken | Public OP registration turns a decimal age into a different age | Reject non-integers, or accept years, months and days separately |
| F9b-003 | P1 | potential | Outside reports button can show and save the previous patient's reports on the next patient | Key the component by patient and visit, and clear visit at the start of the effect |
| F9c-002 | P1 | source-confirmed | Patient search can select a patient from the previous result list | Cancel stale requests, clear the list on typing, reset selectedRow on data change. |
| F9c-004 | P1 | source-confirmed | Radiology report printed from the chart carries the viewer's signature | Store the reporting radiologist and print that person. |
| F9c-005 | P1 | source-confirmed | Consent forms and bills print the signature of the first active staff member of a role | Print only the recorded signer, else leave a blank line. |
| F1-001 | P2 | potential | Draft of previous persistKey is copied into the next visit's key |  |
| F1-005 | P2 | verified-broken | AI Write says a medicine was stopped while it is still on the chart | Build the reply from the changes actually applied |
| F2-015 | P2 | source-confirmed | Saving an ER edit replaces the stay's whole consultant history | Do not send consultantHistory on edit; append on the server when doctorId changes. |
| F3-010 | P2 | verified-broken | A medicine with no duration, including 'only when needed', is saved with an invented 5-day course | Leave it blank and ask the doctor |
| F3-012 | P2 | source-confirmed | Blood sugar recorded in OPD never prints on the prescription | Use one field name and read the old one as fallback |
| F3-013 | P2 | source-confirmed | New visits created between midnight and 5:30 am are dated the previous day | Use the local date helper |
| F3-017 | P2 | source-confirmed | Queue and IPD list failures look like an empty list | Add an error state and keep the last good list |
| F3-018 | P2 | source-confirmed | Queue numbers change through the day because they are list positions, newest first | Store a daily token at check-in, or remove the # label |
| F3-019 | P2 | source-confirmed | A slow earlier search can replace the results of a newer search or ward filter | Abort the older request and debounce |
| F3-020 | P2 | source-confirmed | Opening the queue sends one full prescription-history request per patient | Return visit count in the queue response |
| F3-021 | P2 | source-confirmed | IPD patient list does not show allergies | Pass allergies and render the badge for IPD |
| F3-023 | P2 | source-confirmed | Vitals and insulin forms accept text in number fields, so low-sugar alerts can be missed | Validate numbers strictly, support LO/HI explicitly, leave type blank |
| F3-024 | P2 | source-confirmed | Dangerously low vitals are coloured the same as slightly abnormal ones in the IPD history | Use vitalsRanges.js everywhere after clinical approval |
| F3-025 | P2 | potential | Vitals Save can be pressed repeatedly and store duplicate readings | Await onSave and disable the button |
| F3-026 | P2 | source-confirmed | Entering the left pupil size also fills the right pupil | Offer an explicit 'both equal' button |
| F3-027 | P2 | source-confirmed | IPD note drafts are shared between users and admissions on the same device | Key by user, admission and patient; save dictation; clear on logout |
| F3-028 | P2 | source-confirmed | Note shortcut inserts temperature in Celsius although vitals are in Fahrenheit | Use the Fahrenheit label and include the reading time |
| F3-029 | P2 | source-confirmed | ER tab can label ward treatment as 'Given in ER' and show an empty table | Remove the fallback |
| F4-006 | P2 | source-confirmed | Due bills stay Due after the final bill has collected them | Settle included receipts in the discharge transaction. |
| F4-008 | P2 | source-confirmed | Payment method and cashier are not recorded for final bills and advances | Add paymentMethod, require it, set the user on the server. |
| F4-009 | P2 | source-confirmed | Discharge date, discount and insurance accept any value | Validate on the server; require a reason for discounts. |
| F4-010 | P2 | source-confirmed | Patient profile shows service and procedure charges as 0 | Filter by item category only. |
| F4-012 | P2 | potential | Slow response for the previous patient can replace the current profile | Ignore stale responses; key the page by id. |
| F4-013 | P2 | source-confirmed | Failed stay or visit loading is shown as no stay | Show an error state. |
| F4-014 | P2 | source-confirmed | Lab and pharmacy charge prints add returns instead of subtracting, and print GST percentages as rupees | Sign returns negative; compute tax amounts. |
| F4-015 | P2 | source-confirmed | Orphan bill page can discharge a patient as Paid with 0 and no receipt | Remove the three routes and the page. |
| F4-016 | P2 | source-confirmed | Bill number is the same for every stay in a year and changes when reprinted | Issue a sequential number at discharge. |
| F4-024 | P2 | source-confirmed | Medicines can be saved with no dose times, and frequency can disagree with the times | Require a time unless STAT or PRN; derive frequency from the times |
| F4-026 | P2 | source-confirmed | Inpatient medicine list stays in browser storage after leaving the patient | Remove the write; clear the key on logout |
| F4-030 | P2 | source-confirmed | Lab history loses repeat values in one bill and mixes culture with other results | Include the item index in the key, draw each row by its type, and show unit and range per date |
| F4-031 | P2 | source-confirmed | ERA print can use the wrong stay or an incomplete chart without warning | Require the exact stay, disable print until loaded, show errors, title medicines by status |
| F4-032 | P2 | source-confirmed | Discharge summary page opens another stay when the requested stay is missing | If admissionId was requested and not found, stop with an error |
| F4-033 | P2 | source-confirmed | Outside report upload duplicates files after a partial failure; removal leaves no trace | Drop each file from the list once saved; mark removed instead of deleting |
| F5-007 | P2 | source-confirmed | Typed results are lost when the staff list loads after the bill | Split the two effects; never reload over unsaved values |
| F5-014 | P2 | source-confirmed | Finishing only lab or only imaging marks the whole bill Reports Uploaded | Derive status on the server from all lines; never change Cancelled |
| F5-015 | P2 | source-confirmed | Changing study or closing the report editor drops unsaved text | Confirm, or keep a draft per study |
| F5-020 | P2 | source-confirmed | Refunded tests and return receipts stay open for result entry | Exclude returned lines; make cancelled and return receipts read only |
| F5-021 | P2 | source-confirmed | Tests billed as Due are marked Paid on the patient record | Use a Billed status and set Paid on payment; reset on return |
| F5-022 | P2 | source-confirmed | Sample collection time is never stored | Add collectedAt, collectedBy and action to the schema and print them |
| F5-027 | P2 | source-confirmed | Lab cannot share a culture-only report through the public link | Include culture results in the public payload and page |
| F5-028 | P2 | potential | A late order lookup can put the previous patient's tests in the cart | Ignore replies for a patient no longer selected |
| F5-031 | P2 | potential | Lab purchase return starts with the whole bill and does not recalculate tax amounts | Start at zero and recalculate each line. |
| F5-032 | P2 | source-confirmed | Lab return receipt prints GST percentage as rupees | Print amount fields and the item's unit. |
| F5-034 | P2 | source-confirmed | Lab indent list loads all indents and fetches patients one by one; load failure looks empty | Page on the server with patient names; show errors. |
| F5-035 | P2 | potential | Lab indent page can keep the previous patient for a new indent | Clear on change, ignore late replies, show errors. |
| F5-036 | P2 | source-confirmed | Lab purchase return search covers only the newest 100 bills | Search on the server. |
| F5-038 | P2 | potential | Saved lab purchase total ignores handling charges and invoice discount | Use one shared total function. |
| F6-013 | P2 | source-confirmed | Only the latest 100 bills can be chosen for a return | Search on the server |
| F6-014 | P2 | source-confirmed | Return bill prints a new made-up number and today's date each time it is opened | Use receiptId and createdAt |
| F6-015 | P2 | source-confirmed | Purchase return is stored with the vendor nested one level too deep and marked Paid | Pass invoiceData.vendorData and store originalReceiptId |
| F6-025 | P2 | source-confirmed | Vendor details from an AI scan cannot be corrected, and checkout can stay disabled without a reason | Initialise the form from invoiceData; fix the vendor query |
| F6-026 | P2 | source-confirmed | The same supplier invoice can be entered twice | Check hospital, vendor GST and invoice number on the server |
| F6-029 | P2 | verified-broken | Doctor pharmacy tab looks at 20 hospital-wide bills, not the doctor's bills | Filter by doctorData.id and type on the server and return totals |
| F7-006 | P2 | source-confirmed | GST report leaves out the last day of the chosen range | Send end of day in IST or use $lt next day |
| F7-007 | P2 | source-confirmed | GST purchase report adds tax twice for tax-inclusive purchases, and its vendor filter does nothing | Use the purchase's tax mode; pass vendor to the query; subtract returns |
| F7-010 | P2 | source-confirmed | Holidays page is always empty, and adding or editing writes to one Firebase document shared by every hospital | Use the /holidays API and hook, or remove the route |
| F7-011 | P2 | source-confirmed | Attendance is written to one Firebase document shared by all hospitals and never shown | Remove the route until an attendance API exists |
| F7-012 | P2 | source-confirmed | Service receipt closes as soon as the bill is paid | Clear the patient when the receipt dialog is closed |
| F7-013 | P2 | source-confirmed | Leave approvals are always recorded as approved by "Admin" | Set the approver on the server from the token |
| F7-015 | P2 | source-confirmed | Departments can be deleted with staff still in them when the staff list fails to load | Check on the server; rename in one server call |
| F7-017 | P2 | source-confirmed | Service history revenue cards show only the current 20 rows | Return totals from the server |
| F7-018 | P2 | source-confirmed | Nurse home shows 0 pending vitals when the queue fails to load | Show the error; do not show 0 |
| F7-021 | P2 | source-confirmed | User Management hides save failures | Show the server message; guard user.name |
| F8a-011 | P2 | potential | Ward days change with the admission clock time | Compare hospital-local calendar dates |
| F8a-015 | P2 | source-confirmed | No error screen and no page for unknown addresses | Add an error boundary and a not-found route |
| F8a-016 | P2 | source-confirmed | Idle reload discards unsaved work | Skip reload when a form is dirty |
| F8a-018 | P2 | source-confirmed | Unreadable or missing expiry dates count as not expired | Treat unknown expiry as blocked |
| F8a-020 | P2 | source-confirmed | Emergency form pre-fills invented patient details | Use blanks and require gender |
| F8a-021 | P2 | source-confirmed | Emergency completeness check marks vitals as done without values | Check structured numeric values |
| F8a-022 | P2 | source-confirmed | Emergency print shows every age in years | Use the stored age unit or date of birth |
| F8a-023 | P2 | source-confirmed | OP to emergency handoff clears insurance | Carry insurance and ask staff to confirm |
| F8a-024 | P2 | source-confirmed | Removing one lab test can remove a whole package and its receipt | Remove by row id and cancel rather than delete receipts |
| F8a-025 | P2 | source-confirmed | Cached bill print settings are not separated by hospital | Key by hospital id and clear at logout |
| F8a-026 | P2 | source-confirmed | Any non-consultant doctor, or a same-named doctor, can approve discharge on screen | Match by staff id and record a covering assignment |
| F8b-013 | P2 | source-confirmed | If marking items as billed fails, staff are not told and the items can be billed again | Set billed flags by line id on the server in the sale request |
| F8b-014 | P2 | source-confirmed | Missing quantities are estimated wrongly at the pharmacy | Reuse the dose quantity function |
| F8b-015 | P2 | source-confirmed | '1.5 months' is read as 5 months | Accept decimals and convert to days |
| F8b-016 | P2 | source-confirmed | A new OP bill is attached to the patient's last visit, however old | Use only today's visit; show lookup failures |
| F8b-017 | P2 | source-confirmed | Reset of a discharge draft looks successful when the server delete failed | Throw on failure and keep the draft on screen |
| F8b-018 | P2 | source-confirmed | Microphone keeps recording after leaving the screen, and Muted can be shown while recording | Stop tracks on unmount; reset isMuted in start |
| F8b-019 | P2 | source-confirmed | App gives up on AI discharge writing before the server does | Set a longer timeout for AI calls, as the agent service does |
| F8b-020 | P2 | source-confirmed | Discharge AI request called 'anonymised' sends phone, email, address and UMR, and logs them | Send an allow-list of clinical fields; remove the logs |
| F8b-021 | P2 | potential | Patient numbers containing '/' cannot be opened | Encode ids in the shared helpers |
| F8b-022 | P2 | source-confirmed | Children's vitals are coloured with adult limits | Choose ranges by age |
| F8b-023 | P2 | source-confirmed | A slow interim bill can replace the bill of the patient opened next | Ignore responses that are not from the latest request |
| F9a-003 | P2 | source-confirmed | A converted appointment can be set back to another status and billed again | Lock converted appointments; enforce allowed transitions on the server |
| F9a-005 | P2 | source-confirmed | Appointment Today filter also lists tomorrow, and This Week/This Month show only past dates | Send yyyy-MM-dd dates with the same start and end for Today; use calendar week and month including future days |
| F9a-006 | P2 | source-confirmed | Rescheduling leaves the original date in appointmentDate, so dashboard and digest count the wrong day | Keep one date field; exclude cancelled and no-show from counts |
| F9a-007 | P2 | source-confirmed | Appointments booked between midnight and 5:30 am default to the previous day | Format the date locally, for example dayjs(date).format('YYYY-MM-DD') |
| F9a-011 | P2 | source-confirmed | Consultation bill never appears after payment on the Consultations page | Hold the receipt in ConsultationsPage or clear the patient when the receipt is closed |
| F9a-012 | P2 | source-confirmed | A failed consultation bill closes the payment window with no message | Show the error and rethrow so the dialog stays open |
| F9a-013 | P2 | source-confirmed | Consultation History totals cover only the 20 rows on screen | Return filtered totals from the server and separate billed from collected |
| F9a-016 | P2 | source-confirmed | A slow dashboard reply can show one period's numbers under another period's label | Ignore replies whose timeframe differs from the current one |
| F9a-018 | P2 | source-confirmed | Services whose category lacks the word procedure or service are missing from revenue | Put unmatched lines in an Other group and include it in the total |
| F9a-021 | P2 | source-confirmed | Typing a test phone number on Daily Digest discards unsaved settings | Load once on mount and set the default test number separately |
| F9a-025 | P2 | source-confirmed | A service cannot be set to 0% cover | Store empty as null and respect a real 0. Show 'uses general rate' when empty. |
| F9a-026 | P2 | source-confirmed | Coverage percentages, limits and dates are not checked | Add min/max to the schema with runValidators, check dates, and cap fallback cover at the bill. |
| F9a-027 | P2 | source-confirmed | Deleting an insurance company leaves its tariffs, exclusions and patients without a match | Block delete when in use and offer Inactive instead. |
| F9a-028 | P2 | source-confirmed | Insurance bill failure shows no message | Render InsuranceToast on both pages and show an error state with Retry. |
| F9a-029 | P2 | source-confirmed | Insurance module has no claim tracking | Add a claim record with status, approved and received amounts, or state clearly that claims are handled outside the system. |
| F9a-030 | P2 | source-confirmed | Advance taken from an insurance patient is saved as Pending Insurance Payment | Save advances as Paid with the actual payment mode. |
| F9a-031 | P2 | potential | OP billing can use the previous patient's visit for a short time | Clear visitBilling and prescriptions at the start of the effect and block save until loaded. |
| F9a-032 | P2 | source-confirmed | Reprinted consultation receipt shows the doctor's current fee as paid | Load the real consultation receipt and hide the button when none exists. |
| F9a-033 | P2 | source-confirmed | Doctor profile revenue ignores returns, discounts and older bills | Add a server total per doctor and date range. |
| F9a-034 | P2 | source-confirmed | Doctor's lab tab misses most tests | Support doctorId on the server and return totals there. |
| F9a-036 | P2 | potential | Patient search can show results for an older search | Debounce, ignore stale replies and show an error with Retry. |
| F9b-004 | P2 | source-confirmed | Blood Transfusion Consent is offered but cannot be generated | Add the template, or hide types without one; reset the button in finally |
| F9b-005 | P2 | source-confirmed | Printed public lab report has no age, gender, UMR or doctor | Return the fields needed for a valid report |
| F9b-006 | P2 | source-confirmed | Public lab report marks a partly resulted test as Completed | Send the real status and list pending parameters |
| F9b-007 | P2 | source-confirmed | Public radiology report HTML is cleaned with a weak regular expression | Use an allow-list sanitiser on the server and the client |
| F9b-008 | P2 | source-confirmed | Public prints ignore the hospital print settings | Return the print settings and always show the name when there is no logo |
| F9b-009 | P2 | source-confirmed | Registration accepts impossible ages and cannot record months, days or unknown birth date | Store date of birth or age with unit plus an estimated flag; check 0-120 on the server |
| F9b-010 | P2 | source-confirmed | Registration does not warn when the same name and phone already exist | Return likely matches and ask staff to open one or continue |
| F9b-011 | P2 | source-confirmed | Patient registration reports success when the first visit was not saved | Save both in one transaction, or show the failure and offer a retry |
| F9b-012 | P2 | source-confirmed | Gender is preselected as Male in registration | Start empty, make it required, add Other |
| F9b-014 | P2 | potential | Patient form opened from an appointment can be wiped while typing | Build initialData with useMemo and prefill only when the form opens |
| F9b-015 | P2 | source-confirmed | Public registration limit is shared by everyone on the hospital Wi-Fi | Limit by hospital and phone, with a higher IP limit |
| F9b-016 | P2 | source-confirmed | Signed consent can be rewritten or permanently deleted | Allow void with reason only; never change patient or file after signing |
| F9b-017 | P2 | source-confirmed | Failed consent load looks like no consents | Show an error with retry and clear old rows |
| F9b-018 | P2 | potential | Consent form and upload keep the previous patient when the patient changes | Key the block by patientId and ignore late replies |
| F9b-019 | P2 | source-confirmed | Consent forms lack procedure, surgeon and guardian details | Add these fields and require a guardian for minors |
| F9b-020 | P2 | source-confirmed | Admin profile save writes back old copies of other fields | Send only the edited fields |
| F9b-024 | P2 | source-confirmed | Slow test search replies can replace newer ones | Ignore outdated replies and show the error |
| F9b-025 | P2 | source-confirmed | Rejected test order shows no message | Show the error and keep the selection |
| F9b-027 | P2 | source-confirmed | Voice instruction goes to the discharge AI without review | Put the transcript in the box and send on tap |
| F9b-028 | P2 | source-confirmed | Two users adding outside reports overwrite each other | Use add and remove endpoints like patients.js:835-850 |
| F9b-029 | P2 | source-confirmed | Interim insurance bill prints co-payment as an addition though it is deducted from the claim | Print co-pay as Less in the claim and Add only in the patient share |
| F9b-030 | P2 | potential | Public prescription PDF can cut a medicine row across two pages | Break between rows |
| F9b-031 | P2 | source-confirmed | An admin can sign a discharge summary and is recorded as Consultant In-Charge | Allow signing only for doctors with a registration number, also on the server |
| F9b-033 | P2 | source-confirmed | After a failed load, saving Daily Digest settings erases the recipients | Show the error and block saving until settings load |
| F9b-035 | P2 | source-confirmed | Deactivating a branch locks out staff assigned only to it, without warning | Confirm, show the staff affected, and refuse or ask for reassignment |
| F9b-036 | P2 | source-confirmed | With All branches selected, new records silently go to the main branch | Ask for a branch before creating records |
| F9c-003 | P2 | potential | Choosing a second patient while the first is loading: last reply wins | Disable the list while loading and ignore older replies. |
| F9c-006 | P2 | source-confirmed | Radiology print with no study date shows today's date | Print a dash. |
| F9c-007 | P2 | source-confirmed | Amount in words rounds paise to the rupee and drops the minus sign | Add paise and minus wording. |
| F9c-010 | P2 | source-confirmed | Reprints use the current hospital profile, stamps and signature | Snapshot print identity at issue. |
| F9c-012 | P2 | source-confirmed | Hospital name and GSTIN are off by default on prints | Default both on and require GSTIN on tax invoices. |
| F9c-015 | P2 | potential | MO sidebar has no IPD entry | Add an MO menu. |
| F9c-018 | P2 | potential | Staff radiology viewer renders report HTML without sanitising | Sanitise before render. |
| X-003 | P2 | source-confirmed | Removing an employee from a shift always fails | Call mongoApi.delete directly |
| X-004 | P2 | verified-broken | The whole staff app ships as one 4.6 MB script | React.lazy per route group; load xlsx, jspdf and recharts on demand |
| F3-030 | P3 | source-confirmed | Profile photo upload fails silently | Show the reason |
| F3-031 | P3 | potential | Profile edits can save a blank name, and nurses are addressed as Dr. | Validate name and phone; prefix only for doctors |
| F4-017 | P3 | source-confirmed | Emergency contact email is accepted but never saved | Add the field or remove the input; no default relationship. |
| F5-033 | P3 | source-confirmed | Lab purchase receipt lines do not add up to net | Show the pre-tax subtotal and signed round-off. |
| F5-037 | P3 | potential | Lab purchase and return carts share one localStorage key | Use separate keys and clear when empty. |
| F5-039 | P3 | source-confirmed | Lab item form has no lab units and changes the item code on each keystroke | Add lab units; generate the code once. |
| F6-031 | P3 | source-confirmed | Purchase bill print does not add up, and returns show wrong free quantity | Print stored totals |
| F7-014 | P3 | source-confirmed | People on their last day of leave, or on one-day leave, are not counted as on leave | Compare dates as YYYY-MM-DD in IST |
| F7-016 | P3 | source-confirmed | Delete service button does nothing but show a message | Wire delete; remove unsupported fields; min 0 |
| F7-019 | P3 | source-confirmed | Delete employee is shown to everyone but only a SuperAdmin can do it | Hide it using staff.delete |
| F7-020 | P3 | source-confirmed | Employee profile says the password is kept for admins to view, but it never is | Remove the password display; show a success message |
| F7-022 | P3 | source-confirmed | Shifts cannot be deleted, and two shifts with the same name mix up staff | Move by id; make names unique; add delete |
| F7-023 | P3 | source-confirmed | Expenses have no expense date, so a late entry falls in the wrong month | Add expenseDate, default today |
| F8b-025 | P3 | source-confirmed | Unused service functions call routes that do not exist or send unusable filters | Delete them |
| F9a-008 | P3 | source-confirmed | Booking accepts an end time before the start time and any text as a phone number | Validate times and phone in the form and on the server |
| F9a-009 | P3 | source-confirmed | Failed appointment WhatsApp messages are hidden from staff | Show 'saved, but message not sent' with a resend button |
| F9a-010 | P3 | source-confirmed | Old Add Appointment page saves bookings that never appear in date filters and can be submitted twice | Remove the page and route |
| F9a-014 | P3 | source-confirmed | Consultation receipt Download gives a raw data file instead of a bill | Download the printable bill as PDF |
| F9a-019 | P3 | source-confirmed | System Infrastructure panel always shows Healthy and Connected | Remove the panel or read /readyz |
| F9a-020 | P3 | source-confirmed | Recent activity on the dashboard never shows patient names, and two filters are always empty | Select name/fullName and add lab and billing events or remove the filters |
| F9a-035 | P3 | potential | Doctor consultation counts are always zero | Use the shared date parser and the visit type from the consultation. |
| F9a-037 | P3 | source-confirmed | Clicking back into the patient search clears it | Do not clear on focus; add a clear button. |
| F9a-038 | P3 | potential | Services overview reports services as low stock | Leave services out of stock counts and show only the number of services. |
| F9b-013 | P3 | source-confirmed | State and PIN default to Telangana and 506002 for every hospital | Take defaults from the hospital profile |
| F9b-021 | P3 | source-confirmed | Joining date change shows as saved but is dropped | Make it read-only for those roles |
| F9b-022 | P3 | source-confirmed | Password length rule differs between screens and server | Use one rule of at least 8 everywhere |
| F9b-023 | P3 | source-confirmed | Receipt footer note stops working after bill print settings are saved | Keep one footer setting |
| F9b-026 | P3 | source-confirmed | Frequently ordered tests are just the first 10 catalogue rows | Rename it or use real counts |
| F9b-032 | P3 | source-confirmed | Change request note is lost when sending fails | Wait for the result, then clear |
| F9b-034 | P3 | source-confirmed | A recipient typed but not added is dropped on save | Add or warn about the pending row; require a valid 10-digit mobile |
| F9b-037 | P3 | source-confirmed | Changing branch reloads the page and drops unsaved work | Ask before reloading when there are unsaved changes |
| F9c-008 | P3 | potential | Receipt line totals truncate quantity with parseInt, default 1 | Use Number with an explicit missing check. |
| F9c-009 | P3 | source-confirmed | Reprinted receipts carry no duplicate mark | Track prints and mark reprints. |
| F9c-011 | P3 | source-confirmed | Print is enabled while stamps and signature are loading | Disable print until assets load. |
| F9c-013 | P3 | source-confirmed | Print settings can hide total, due, receipt number and patient name | Lock mandatory fields. |
| F9c-014 | P3 | potential | Diagnostics inventory overview card has a broken link | Use .overview. |
| F9c-016 | P3 | source-confirmed | Sidebar shows every module when entitlements are missing | Show a loading or restricted menu. |
| F9c-017 | P3 | potential | Missing VITE_API_URL silently falls back to same-origin /api | Fail the production build. |
