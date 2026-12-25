# AI reliability audit

Tested with mocked providers only. This shows how the code handles given AI replies. It does not measure the quality of a real model, and it does not establish clinical safety.

Held up: provider outage returns an error, garbage output returns an error, the model cannot save by itself, another user or hospital cannot confirm a draft, and mixed Telugu/Hindi text survived.

63 issues: P0 16, P1 27, P2 19, P3 1.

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

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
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
| B4-033 | P1 | source-confirmed | AI-written impression is saved on radiology reports without review | Store as a labelled suggestion; require acceptance |
| F1-002 | P1 | potential | applyPending reports applied:true after a failed save | Return the real save result and keep the draft when the save fails |
| F1-003 | P1 | potential | Save and voice errors are set in state but never rendered | Show save and voice errors in the panel |
| F1-004 | P1 | potential | Renaming a medicine keeps the old item_code/strength/dosage | Clear item code, strength and dosage when the name changes |
| F1-006 | P1 | verified-broken | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy | Check allergies against molecule and class data from the medicine master, on the server; normalise NKDA wording |
| F3-004 | P1 | source-confirmed | AI-drafted or imported medicines are saved to the visit on leaving even if the doctor never confirmed them | Persist drafts separately and require an explicit Save to write the prescription |
| F5-010 | P1 | source-confirmed | PDF text read by AI can land in a different study | Capture the study id and ignore late replies, as LabReportScan does; ask before replacing typed text |
| F6-003 | P1 | potential | AI scan can put stock under a different medicine | Require exact normalised match, otherwise ask; show printed and matched names together |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale | Merge tenant inventory search results into the picker |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills | Use the base without tax; store one rate per pack; render IGST total |
| F8a-007 | P1 | source-confirmed | Extracted test is replaced by the first search hit | Require exact name/code, otherwise show a picker |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart | Match by id/code; require staff to confirm any substitute |
| F8b-008 | P1 | source-confirmed | Removing a procedure suggestion can delete the note sections below it | End the skip on any known section header |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient | Track file-derived text and clear it with the file; check the delete response |
| F8b-011 | P1 | source-confirmed | Babies are sent to the discharge AI as '70 and above' | Parse age units; send the age in years, months or days |
| B3-019 | P2 | verified-broken | A stopped lab test is returned as a test to order | Keep stopped tests out of the order list |
| B3-027 | P2 | verified-broken | Removing a medicine that does not match is reported as done | Report unmatched changes |
| B3-028 | P2 | verified-broken | AI edits a long section after seeing only part of it | Send the full section |
| B3-029 | P2 | verified-broken | Patient name is sent to the AI provider for discharge summaries | Remove identifiers |
| B3-030 | P2 | verified-broken | Confirming twice creates two patients | Consume the draft atomically |
| B3-031 | P2 | potential | A nurse's agent prescription may be attributed to a doctor | Record the real actor |
| B3-033 | P2 | potential | A visit created by the agent may be missing from today's queue | Use the same date format as check-in |
| B3-034 | P2 | verified-broken | Agent summary shows bills of another patient with the same name | Match by UMR only |
| B4-017 | P2 | verified-broken | AI course-in-hospital prompt states normal findings when data is missing | Say 'not recorded' and tell the model to omit; or remove the endpoint |
| B4-032 | P2 | source-confirmed | Report upload waits for AI reading after the file is already stored | Return at once and extract separately |
| B4-034 | P2 | source-confirmed | Outside imaging reports without an impression are dropped | Return the item with a needs-review flag |
| E2E-016 | P2 | verified-broken | Scanner invents an invoice number and date when AI reads nothing | Leave unknown fields blank. |
| F1-001 | P2 | potential | Draft of previous persistKey is copied into the next visit's key |  |
| F1-005 | P2 | verified-broken | AI Write says a medicine was stopped while it is still on the chart | Build the reply from the changes actually applied |
| F6-025 | P2 | source-confirmed | Vendor details from an AI scan cannot be corrected, and checkout can stay disabled without a reason | Initialise the form from invoiceData; fix the vendor query |
| F8b-018 | P2 | source-confirmed | Microphone keeps recording after leaving the screen, and Muted can be shown while recording | Stop tracks on unmount; reset isMuted in start |
| F8b-019 | P2 | source-confirmed | App gives up on AI discharge writing before the server does | Set a longer timeout for AI calls, as the agent service does |
| F8b-020 | P2 | source-confirmed | Discharge AI request called 'anonymised' sends phone, email, address and UMR, and logs them | Send an allow-list of clinical fields; remove the logs |
| F9b-027 | P2 | source-confirmed | Voice instruction goes to the discharge AI without review | Put the transcript in the box and send on tap |
| B5-010 | P3 | source-confirmed | Clinical-case backfill targets the wrong database for shared hospitals | Use resolveTenantConnection |
