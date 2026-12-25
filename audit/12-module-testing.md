# Module testing

Counts come from the merged issue list by keyword, so an issue can appear under more than one module. A browser pass over the main screens of each role is recorded in 26-browser-e2e.md.

| Module | Issues | Counts |
|---|---|---|
| A Registration and patients | 115 | P0 6, P1 33, P2 60, P3 16 |
| B OPD | 66 | P0 6, P1 25, P2 29, P3 6 |
| C AI and doctor memory | 61 | P0 15, P1 26, P2 19, P3 1 |
| D IPD | 59 | P0 12, P1 29, P2 17, P3 1 |
| E Emergency | 27 | P0 6, P1 3, P2 16, P3 2 |
| F Discharge | 53 | P0 6, P1 27, P2 18, P3 2 |
| G Lab and radiology | 90 | P0 9, P1 43, P2 33, P3 5 |
| H Pharmacy | 70 | P0 6, P1 35, P2 24, P3 5 |
| I Billing | 131 | P0 4, P1 53, P2 65, P3 9 |
| J Administration | 74 | P0 4, P1 24, P2 34, P3 12 |
| K Communications | 32 | P0 2, P1 9, P2 18, P3 3 |

## A Registration and patients

| ID | Severity | Status | Issue |
|---|---|---|---|
| B1-012 | P0 | verified-broken | Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed |
| B3-007 | P0 | verified-broken | Agent draft carries medicines, note and diagnosis from the previous patient into the next patient's prescription |
| B5-003 | P0 | verified-broken | Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them |
| F2-011 | P0 | source-confirmed | If patient lookup fails in ERA, the previous patient's details are saved onto the newly selected patient |
| F2-012 | P0 | source-confirmed | Switching patient in ERA keeps the previous patient's ER note, vitals and exam |
| F2-013 | P0 | source-confirmed | 'New person' in ERA keeps the previous patient's allergies, history and contacts |
| B1-001 | P1 | verified-broken | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped |
| B1-014 | P1 | source-confirmed | Legacy patients marked inactive/discharged vanish from the inpatient roster after readmission |
| B1-028 | P1 | source-confirmed | UMR change rolls back only the patient when the cascade fails part-way |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it |
| B3-017 | P1 | verified-broken | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped |
| B4-008 | P1 | verified-broken | Unsigned discharge drafts can be sent to and read by patients |
| B4-030 | P1 | source-confirmed | No verification step before lab results reach patients |
| B4-031 | P1 | source-confirmed | Patient documents use permanent public file addresses |
| B5-008 | P1 | source-confirmed | Hospital-to-own-database script copies only patients and staff, then reports success |
| E2E-004 | P1 | verified-broken | Registering from an appointment pre-fills gender as Male for a female patient |
| E2E-031 | P1 | verified-broken | Admitting an insured patient drops their insurance |
| F2-018 | P1 | verified-broken | Discharging a patient changes the date, time and condition on a signed summary |
| F2-021 | P1 | source-confirmed | 'Continue inpatient' invents a 5-day course and drops the route |
| F3-014 | P1 | potential | If the patient fails to load, the consultation screen says 'No known allergies documented.' |
| F3-016 | P1 | source-confirmed | Changing the queue tab from page 2 shows 'All Patients Attended' while patients are waiting |
| F4-025 | P1 | source-confirmed | No allergy or duplicate-drug warning when prescribing for an inpatient |
| F4-027 | P1 | source-confirmed | Lab, prescription and outside-report lists say "none found" when loading failed |
| F4-029 | P1 | source-confirmed | Admission and Treatment summary pages show the same invented clinical text for every patient |
| F6-017 | P1 | potential | Slow responses can restore an old cart, including another patient's medicines |
| F7-002 | P1 | source-confirmed | Nurse desk keeps the previous patient's items when the patient is changed |
| F8a-013 | P1 | source-confirmed | Logout leaves the previous user's patient data in memory |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient |
| F9a-001 | P1 | verified-broken | Changing an appointment's status overwrites its stored date with display text, then swaps day and month |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' |
| F9a-004 | P1 | verified-broken | Doctors with no fee, or a fee of 0, are billed at 500 rupees |
| F9a-015 | P1 | source-confirmed | Dashboard Refresh loads all-time figures while the label still says Today |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections |
| F9a-022 | P1 | source-confirmed | Any staff login can send the hospital's income report to any phone, or add itself to the nightly report |
| F9a-023 | P1 | verified-broken | An expired tariff blocks the renewed tariff, so insurance cover becomes zero |
| F9a-024 | P1 | verified-broken | An exclusion for one condition removes the whole service for every patient of that insurer |
| F9b-002 | P1 | verified-broken | Public OP registration turns a decimal age into a different age |
| F9b-003 | P1 | potential | Outside reports button can show and save the previous patient's reports on the next patient |
| F9c-002 | P1 | source-confirmed | Patient search can select a patient from the previous result list |

## B OPD

| ID | Severity | Status | Issue |
|---|---|---|---|
| B3-001 | P0 | verified-broken | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes |
| F2-008 | P0 | source-confirmed | One failed admissions request before a save wipes the stay's notes, vitals, treatment or orders |
| F2-012 | P0 | source-confirmed | Switching patient in ERA keeps the previous patient's ER note, vitals and exam |
| F3-001 | P0 | source-confirmed | Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription |
| F3-002 | P0 | potential | A failed visit load is shown as an empty visit and can be saved over the real prescription on leaving |
| F8a-001 | P0 | verified-broken | Printed OPD prescription drops Allergies and several history/diagnosis headings |
| B3-017 | P1 | verified-broken | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped |
| B3-018 | P1 | verified-broken | Rewriting a long note sends only part of it to the model |
| B3-022 | P1 | verified-broken | An AI edit that omits dose times erases the existing schedule |
| B3-023 | P1 | verified-broken | Cut-off AI replies are accepted and silently shortened |
| E2E-004 | P1 | verified-broken | Registering from an appointment pre-fills gender as Male for a female patient |
| E2E-006 | P1 | verified-broken | One click on "Adult normal" records vitals nobody measured |
| F1-006 | P1 | verified-broken | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy |
| F3-003 | P1 | verified-broken | Saving changes the dose times the doctor chose: Morning+Night and Morning+Afternoon both become Morning+Evening |
| F3-004 | P1 | source-confirmed | AI-drafted or imported medicines are saved to the visit on leaving even if the doctor never confirmed them |
| F3-005 | P1 | source-confirmed | On another doctor's visit the editor looks usable and says items were added, but nothing is saved |
| F3-006 | P1 | source-confirmed | Printing or sending an OPD prescription uses the older saved copy, without the edits on screen |
| F3-007 | P1 | source-confirmed | If the save on leaving fails, the doctor is taken away with no warning and the work is lost |
| F3-008 | P1 | source-confirmed | A nurse save permanently blanks older complaints and diagnosis on a visit without doctor notes |
| F3-009 | P1 | source-confirmed | Continue Last Rx discards unsaved edits and imports last visit's weight and height as today's |
| F3-011 | P1 | verified-broken | Every OPD save drops generic name, route and special notes, resets quantity, and strips codes from tests |
| F3-014 | P1 | potential | If the patient fails to load, the consultation screen says 'No known allergies documented.' |
| F3-015 | P1 | source-confirmed | Doctor's Today queue silently stops at 100 visits |
| F3-016 | P1 | source-confirmed | Changing the queue tab from page 2 shows 'All Patients Attended' while patients are waiting |
| F3-022 | P1 | source-confirmed | One tap on a vitals template records a full set of unmeasured values and replaces typed ones |
| F4-011 | P1 | source-confirmed | Vital signs window is always empty, and its logic would call low readings "Above the norm" |
| F8b-008 | P1 | source-confirmed | Removing a procedure suggestion can delete the note sections below it |
| F9a-001 | P1 | verified-broken | Changing an appointment's status overwrites its stored date with display text, then swaps day and month |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' |
| F9a-004 | P1 | verified-broken | Doctors with no fee, or a fee of 0, are billed at 500 rupees |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections |

## C AI and doctor memory

| ID | Severity | Status | Issue |
|---|---|---|---|
| B3-001 | P0 | verified-broken | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes |
| B3-002 | P0 | verified-broken | 'Do not stop all medicines' stops every ward medicine |
| B3-003 | P0 | verified-broken | IPD fuzzy substring medicine matching stops or removes the wrong drug |
| B3-004 | P0 | verified-broken | Discharge AI replaces non-numeric durations (Continue, Lifelong, two weeks) with 5 days |
| B3-006 | P0 | verified-broken | Agent confirm overwrites whole prescription arrays with a stale prepare-time snapshot |
| B3-007 | P0 | verified-broken | Agent draft carries medicines, note and diagnosis from the previous patient into the next patient's prescription |
| B3-008 | P0 | verified-broken | 'Ok, but change the dose' commits the old draft: any reply starting with ok/yes/sure counts as confirmation |
| B3-009 | P0 | verified-broken | Agent frequency parser turns weekly into daily, and TID/thrice/1-1-1 into wrong doses |
| B3-011 | P0 | verified-broken | Agent treats different drugs as the same and overwrites or stops them; new name keeps the old item_code |
| B3-012 | P0 | verified-broken | Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination |
| B3-013 | P0 | verified-broken | Agent says a clinical note was saved, but the note is discarded |
| F6-001 | P0 | verified-broken | AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice) |
| F6-002 | P0 | verified-broken | AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable |
| F8a-004 | P0 | verified-broken | IPD AI Write dose change can stop the old dose and never chart the new one |
| F8a-005 | P0 | verified-broken | AI stop/restart in the browser matches the wrong medicines |
| B3-005 | P1 | source-confirmed | Discharge synthesis sends only the first 20 lab lines; later abnormal results are silently lost |
| B3-010 | P1 | source-confirmed | Agent duration parser turns 1 month / 10d into 5 days |
| B3-016 | P1 | source-confirmed | Invoice scan turns 0% GST into 12% and matches items on the first two words |
| B3-017 | P1 | verified-broken | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped |
| B3-018 | P1 | verified-broken | Rewriting a long note sends only part of it to the model |
| B3-020 | P1 | verified-broken | Changing a ward medicine's dose by AI does not stop the old dose |
| B3-021 | P1 | verified-broken | Allergies sent with the request do not reach the AI |
| B3-022 | P1 | verified-broken | An AI edit that omits dose times erases the existing schedule |
| B3-023 | P1 | verified-broken | Cut-off AI replies are accepted and silently shortened |
| B3-025 | P1 | verified-broken | Changing a discharge dose keeps the old instruction sentence |
| B3-026 | P1 | verified-broken | A partial AI reply removes discharge sections it did not mention |
| B3-032 | P1 | verified-broken | The confirmation card does not show the dose |
| B4-033 | P1 | source-confirmed | AI-written impression is saved on radiology reports without review |
| F1-002 | P1 | potential | applyPending reports applied:true after a failed save |
| F1-003 | P1 | potential | Save and voice errors are set in state but never rendered |
| F1-004 | P1 | potential | Renaming a medicine keeps the old item_code/strength/dosage |
| F1-006 | P1 | verified-broken | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy |
| F3-004 | P1 | source-confirmed | AI-drafted or imported medicines are saved to the visit on leaving even if the doctor never confirmed them |
| F5-010 | P1 | source-confirmed | PDF text read by AI can land in a different study |
| F6-003 | P1 | potential | AI scan can put stock under a different medicine |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills |
| F8a-007 | P1 | source-confirmed | Extracted test is replaced by the first search hit |
| F8b-008 | P1 | source-confirmed | Removing a procedure suggestion can delete the note sections below it |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient |
| F8b-011 | P1 | source-confirmed | Babies are sent to the discharge AI as '70 and above' |

## D IPD

| ID | Severity | Status | Issue |
|---|---|---|---|
| B1-003 | P0 | verified-broken | PUT ip-admissions overwrites whole clinical arrays with no version check |
| B1-012 | P0 | verified-broken | Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed |
| B3-001 | P0 | verified-broken | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes |
| B3-002 | P0 | verified-broken | 'Do not stop all medicines' stops every ward medicine |
| B3-003 | P0 | verified-broken | IPD fuzzy substring medicine matching stops or removes the wrong drug |
| F2-001 | P0 | source-confirmed | Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults |
| F2-002 | P0 | verified-broken | Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits |
| F2-003 | P0 | source-confirmed | Unrecorded allergy status prints as 'No known drug allergies' |
| F2-008 | P0 | source-confirmed | One failed admissions request before a save wipes the stay's notes, vitals, treatment or orders |
| F2-019 | P0 | verified-broken | When a test is repeated on the same day, the summary prints the earliest result and hides the latest |
| F8a-004 | P0 | verified-broken | IPD AI Write dose change can stop the old dose and never chart the new one |
| F8a-005 | P0 | verified-broken | AI stop/restart in the browser matches the wrong medicines |
| B1-004 | P1 | verified-broken | PUT ip-admissions accepts wardId/selectedBed directly and bypasses bed allocation |
| B1-005 | P1 | verified-broken | PUT ward replaces the whole beds array and can wipe live occupancy |
| B1-014 | P1 | source-confirmed | Legacy patients marked inactive/discharged vanish from the inpatient roster after readmission |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it |
| B3-017 | P1 | verified-broken | AI rewrites history and diagnosis: family history becomes the patient's own, provisional becomes confirmed, text before the first heading is dropped |
| B3-018 | P1 | verified-broken | Rewriting a long note sends only part of it to the model |
| B3-020 | P1 | verified-broken | Changing a ward medicine's dose by AI does not stop the old dose |
| B3-021 | P1 | verified-broken | Allergies sent with the request do not reach the AI |
| F1-006 | P1 | verified-broken | AI Write allergy check misses drug classes and brand names, and lists "NKDA" as an allergy |
| F2-004 | P1 | source-confirmed | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print |
| F2-007 | P1 | source-confirmed | Custom headings with certain titles disappear from the discharge document without warning |
| F2-010 | P1 | source-confirmed | Marking one sample as sent changes every investigation with the same code |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill |
| F2-018 | P1 | verified-broken | Discharging a patient changes the date, time and condition on a signed summary |
| F2-020 | P1 | verified-broken | Lab reference ranges on the summary use the adult male range for women and children |
| F2-021 | P1 | source-confirmed | 'Continue inpatient' invents a 5-day course and drops the route |
| F2-022 | P1 | source-confirmed | Pending tests and imaging without an impression are left out of the summary with no notice |
| F2-023 | P1 | verified-broken | Summary HTML is not properly sanitised on the public page |
| F4-018 | P1 | source-confirmed | Stopping, editing or giving one medicine changes every entry with the same item code |
| F4-019 | P1 | source-confirmed | Failed dose or stop save ends with a success message |
| F4-020 | P1 | source-confirmed | The same dose can be recorded twice |
| F4-021 | P1 | source-confirmed | Late, missed, refused or after-midnight doses cannot be charted |
| F4-022 | P1 | source-confirmed | Nursing medicine table does not show route, strength or form |
| F4-023 | P1 | source-confirmed | Drops default to the Topical route, which removes all dose times |
| F4-025 | P1 | source-confirmed | No allergy or duplicate-drug warning when prescribing for an inpatient |
| F6-019 | P1 | source-confirmed | A ward indent is closed even when some medicines were not dispensed |
| F6-020 | P1 | verified-broken | Dispensing a ward indent ends in an error after the sale is saved |
| F8a-006 | P1 | source-confirmed | Editing an old progress note repeats its orders |
| F8b-007 | P1 | source-confirmed | Dictating a note on a computer repeats the words many times |

## E Emergency

| ID | Severity | Status | Issue |
|---|---|---|---|
| B3-001 | P0 | verified-broken | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes |
| F2-011 | P0 | source-confirmed | If patient lookup fails in ERA, the previous patient's details are saved onto the newly selected patient |
| F2-012 | P0 | source-confirmed | Switching patient in ERA keeps the previous patient's ER note, vitals and exam |
| F2-013 | P0 | source-confirmed | 'New person' in ERA keeps the previous patient's allergies, history and contacts |
| F3-001 | P0 | source-confirmed | Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription |
| F8a-001 | P0 | verified-broken | Printed OPD prescription drops Allergies and several history/diagnosis headings |
| B3-022 | P1 | verified-broken | An AI edit that omits dose times erases the existing schedule |
| F2-014 | P1 | source-confirmed | ERA drafts with the same name and no phone overwrite each other |
| F5-018 | P1 | source-confirmed | Processing a lab return can erase results entered after the invoice was opened |

## F Discharge

| ID | Severity | Status | Issue |
|---|---|---|---|
| B3-004 | P0 | verified-broken | Discharge AI replaces non-numeric durations (Continue, Lifelong, two weeks) with 5 days |
| B4-005 | P0 | verified-broken | Revising a signed discharge summary destroys the signed version |
| F2-001 | P0 | source-confirmed | Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults |
| F2-002 | P0 | verified-broken | Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits |
| F2-003 | P0 | source-confirmed | Unrecorded allergy status prints as 'No known drug allergies' |
| F2-019 | P0 | verified-broken | When a test is repeated on the same day, the summary prints the earliest result and hides the latest |
| B1-014 | P1 | source-confirmed | Legacy patients marked inactive/discharged vanish from the inpatient roster after readmission |
| B1-030 | P1 | verified-broken | Discharge without billing fields marks the stay settled and resets discount and insurance to zero |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it |
| B3-005 | P1 | source-confirmed | Discharge synthesis sends only the first 20 lab lines; later abnormal results are silently lost |
| B3-025 | P1 | verified-broken | Changing a discharge dose keeps the old instruction sentence |
| B3-026 | P1 | verified-broken | A partial AI reply removes discharge sections it did not mention |
| B4-006 | P1 | verified-broken | An autosave in flight can undo a doctor's signature |
| B4-008 | P1 | verified-broken | Unsigned discharge drafts can be sent to and read by patients |
| B4-009 | P1 | verified-broken | Public report, prescription and discharge links never expire and cannot be revoked |
| B4-028 | P1 | verified-broken | A signed discharge summary cannot be sent on WhatsApp |
| E2E-027 | P1 | verified-broken | Discharge summary states "No known drug allergies" when allergies were never recorded |
| F2-004 | P1 | source-confirmed | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print |
| F2-007 | P1 | source-confirmed | Custom headings with certain titles disappear from the discharge document without warning |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill |
| F2-018 | P1 | verified-broken | Discharging a patient changes the date, time and condition on a signed summary |
| F2-020 | P1 | verified-broken | Lab reference ranges on the summary use the adult male range for women and children |
| F2-021 | P1 | source-confirmed | 'Continue inpatient' invents a 5-day course and drops the route |
| F2-022 | P1 | source-confirmed | Pending tests and imaging without an impression are left out of the summary with no notice |
| F2-023 | P1 | verified-broken | Summary HTML is not properly sanitised on the public page |
| F4-001 | P1 | source-confirmed | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run |
| F4-002 | P1 | source-confirmed | Overpaid advances are hidden: no refund is shown or recorded at discharge |
| F4-004 | P1 | source-confirmed | Discharge bill ignores failed or unfinished loading and can settle with charges missing |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge |
| F4-029 | P1 | source-confirmed | Admission and Treatment summary pages show the same invented clinical text for every patient |
| F8a-010 | P1 | source-confirmed | Discharge bill ignores insurance exclusions and limits that the server applies |
| F8b-006 | P1 | source-confirmed | Discharge page reuses cached bills for up to 30 minutes |
| F8b-011 | P1 | source-confirmed | Babies are sent to the discharge AI as '70 and above' |

## G Lab and radiology

| ID | Severity | Status | Issue |
|---|---|---|---|
| B2-001 | P0 | verified-broken | Public lab report can show another hospital's stamp, signature and signer name |
| B4-002 | P0 | verified-broken | Editing a lab parameter rewrites units and ranges on already issued reports |
| B4-003 | P0 | verified-broken | Result is relabelled as a different test when its parameter is deleted or unlinked |
| B4-025 | P0 | verified-broken | Results with three decimals lose the decimal point when flagged |
| B4-026 | P0 | verified-broken | Reactive, Positive and one-sided range results are labelled Normal |
| E2E-032 | P0 | verified-broken | A lab purchase bill can be returned twice, leaving negative stock |
| F2-019 | P0 | verified-broken | When a test is repeated on the same day, the summary prints the earliest result and hides the latest |
| F5-002 | P0 | source-confirmed | Saving one test of a package writes back old copies of the other tests in it |
| F5-009 | P0 | verified-broken | Abnormal results print as normal when printed straight after entry |
| B2-003 | P1 | verified-broken | Server accepts any bill total, negative amounts, expired or oversold items and negative stock |
| B2-006 | P1 | verified-broken | Saving results for two tests on one lab bill loses the first result |
| B2-014 | P1 | verified-broken | Dashboard and digest lab income ignores discounts and stays positive after a full refund |
| B2-017 | P1 | verified-broken | Refunded lab bills earn commission twice |
| B2-030 | P1 | source-confirmed | A 100% discount is stored as a full-price paid bill |
| B3-005 | P1 | source-confirmed | Discharge synthesis sends only the first 20 lab lines; later abnormal results are silently lost |
| B4-027 | P1 | verified-broken | Infant ages such as 15d are treated as 15 years |
| B4-029 | P1 | verified-broken | Report is signed by any staff member who has a signature on file |
| B4-030 | P1 | source-confirmed | No verification step before lab results reach patients |
| B4-033 | P1 | source-confirmed | AI-written impression is saved on radiology reports without review |
| E2E-008 | P1 | verified-broken | Lab results with three decimal places are read as thousands, so abnormal flags are wrong |
| E2E-017 | P1 | verified-broken | Text lab results such as Reactive are shown as Normal |
| F2-020 | P1 | verified-broken | Lab reference ranges on the summary use the adult male range for women and children |
| F4-003 | P1 | source-confirmed | Partly returned lab bills count the refunded money as still paid |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge |
| F4-027 | P1 | source-confirmed | Lab, prescription and outside-report lists say "none found" when loading failed |
| F5-001 | P1 | verified-broken | Entering one value marks the whole test, and the bill, as completed |
| F5-003 | P1 | source-confirmed | No record of who entered, approved or changed a result |
| F5-004 | P1 | source-confirmed | Printed lab report shows adult reference ranges for children |
| F5-005 | P1 | source-confirmed | Reprinted reports carry today's date instead of the report date |
| F5-006 | P1 | source-confirmed | Reports are signed with the first technician or doctor in the staff list |
| F5-008 | P1 | potential | Missing parameter names are matched by position, so a result can move to another parameter |
| F5-010 | P1 | source-confirmed | PDF text read by AI can land in a different study |
| F5-011 | P1 | source-confirmed | Remove deletes the stored report PDF instead of the newly chosen file |
| F5-012 | P1 | source-confirmed | An untouched blank template can be saved, marked Reported and sent |
| F5-013 | P1 | source-confirmed | Imaging tests inside a package have no screen to report them |
| F5-016 | P1 | source-confirmed | Lab receipt shows the price before discount, and returns reprint as a sale invoice |
| F5-017 | P1 | source-confirmed | Returning one test from a discounted lab bill refunds its full price |
| F5-018 | P1 | source-confirmed | Processing a lab return can erase results entered after the invoice was opened |
| F5-019 | P1 | source-confirmed | A bill can be saved and then reported as failed, leading to a second bill |
| F5-023 | P1 | source-confirmed | Critical limits are entered for tests but never used |
| F5-024 | P1 | source-confirmed | Ranges typed for a master parameter are dropped when it already exists |
| F5-025 | P1 | source-confirmed | Opening a test for editing changes its code |
| F5-026 | P1 | source-confirmed | Lab stock items cannot be edited or deleted |
| F5-030 | P1 | source-confirmed | Lab purchase return: editing or deleting one batch affects all batches of the item |
| F8a-003 | P1 | source-confirmed | Home medicines and test results are deleted from printed clinical notes |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart |
| F8a-017 | P1 | source-confirmed | New antibiotic rows default to Sensitive |
| F8a-019 | P1 | potential | Lab print pages insert unescaped text as HTML |
| F8b-009 | P1 | source-confirmed | X-ray and MRI reports open with the wrong study template |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient |
| F9c-002 | P1 | source-confirmed | Patient search can select a patient from the previous result list |
| F9c-004 | P1 | source-confirmed | Radiology report printed from the chart carries the viewer's signature |

## H Pharmacy

| ID | Severity | Status | Issue |
|---|---|---|---|
| B2-028 | P0 | verified-broken | Every pharmacy sale deletes all other batches of the medicine from stock |
| B3-012 | P0 | verified-broken | Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination |
| E2E-013 | P0 | verified-broken | The same pharmacy sale can be returned and refunded twice |
| E2E-032 | P0 | verified-broken | A lab purchase bill can be returned twice, leaving negative stock |
| F6-001 | P0 | verified-broken | AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice) |
| F6-002 | P0 | verified-broken | AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable |
| B2-002 | P1 | verified-broken | Concurrent stock changes overwrite each other |
| B2-003 | P1 | verified-broken | Server accepts any bill total, negative amounts, expired or oversold items and negative stock |
| B2-004 | P1 | verified-broken | No duplicate protection on pharmacy bills and advance receipts |
| B2-005 | P1 | verified-broken | Refunds are not checked against the original bill; pharmacy returns have no link to it |
| B2-013 | P1 | verified-broken | With branches, a sale at one branch changes another branch's stock |
| B2-029 | P1 | source-confirmed | Pharmacy return refunds full MRP and ignores the discount given on the sale |
| B2-030 | P1 | source-confirmed | A 100% discount is stored as a full-price paid bill |
| B2-031 | P1 | source-confirmed | Sale bill and stock update are separate calls; the stock call is not awaited |
| B3-016 | P1 | source-confirmed | Invoice scan turns 0% GST into 12% and matches items on the first two words |
| E2E-012 | P1 | verified-broken | Adding a medicine that is not in the master list always fails with a server error |
| E2E-024 | P1 | verified-broken | Pharmacy GST report shows zero tax on taxed sales |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge |
| F5-030 | P1 | source-confirmed | Lab purchase return: editing or deleting one batch affects all batches of the item |
| F6-003 | P1 | potential | AI scan can put stock under a different medicine |
| F6-004 | P1 | source-confirmed | The next purchase item opens with the previous item's batch number and expiry filled in |
| F6-005 | P1 | source-confirmed | The pharmacy bill never stays on screen after a sale, and would be blank if it did |
| F6-006 | P1 | source-confirmed | Printed bill and history ignore the discount |
| F6-007 | P1 | verified-broken | GST on sales is worked out on the tax-inclusive price, so tax is overstated |
| F6-008 | P1 | source-confirmed | GST rate and HSN are guessed from words in the product name, with 12% as default |
| F6-009 | P1 | source-confirmed | Insurance sales are stored as UPI payments |
| F6-010 | P1 | source-confirmed | A partial purchase return is not possible |
| F6-011 | P1 | source-confirmed | A purchase is shown as complete when stock was not added |
| F6-012 | P1 | potential | After the sale is saved, a browser storage error tells staff to try again |
| F6-016 | P1 | verified-broken | Picking a medicine that is already in the cart dispenses two but bills one |
| F6-017 | P1 | potential | Slow responses can restore an old cart, including another patient's medicines |
| F6-018 | P1 | source-confirmed | Internal transfer removes stock from different batches than it records, and cannot write off expired stock |
| F6-019 | P1 | source-confirmed | A ward indent is closed even when some medicines were not dispensed |
| F6-020 | P1 | verified-broken | Dispensing a ward indent ends in an error after the sale is saved |
| F6-021 | P1 | source-confirmed | Stock page search shows every medicine as zero stock |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale |
| F6-023 | P1 | source-confirmed | A failed or double-clicked stock adjustment is applied twice, and added stock can have no expiry or price |
| F6-024 | P1 | source-confirmed | Credit purchases are saved as fully paid with nothing due |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart |
| F8b-005 | P1 | source-confirmed | Quantity multiplies IU, mg or ml as if they were packs |

## I Billing

| ID | Severity | Status | Issue |
|---|---|---|---|
| B5-003 | P0 | verified-broken | Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them |
| E2E-013 | P0 | verified-broken | The same pharmacy sale can be returned and refunded twice |
| E2E-032 | P0 | verified-broken | A lab purchase bill can be returned twice, leaving negative stock |
| F6-002 | P0 | verified-broken | AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable |
| B1-030 | P1 | verified-broken | Discharge without billing fields marks the stay settled and resets discount and insurance to zero |
| B2-003 | P1 | verified-broken | Server accepts any bill total, negative amounts, expired or oversold items and negative stock |
| B2-004 | P1 | verified-broken | No duplicate protection on pharmacy bills and advance receipts |
| B2-005 | P1 | verified-broken | Refunds are not checked against the original bill; pharmacy returns have no link to it |
| B2-006 | P1 | verified-broken | Saving results for two tests on one lab bill loses the first result |
| B2-014 | P1 | verified-broken | Dashboard and digest lab income ignores discounts and stays positive after a full refund |
| B2-016 | P1 | verified-broken | Commission subtracts the discount twice |
| B2-017 | P1 | verified-broken | Refunded lab bills earn commission twice |
| B2-018 | P1 | verified-broken | PRO bonus is paid on every visit instead of once on the excess |
| B2-029 | P1 | source-confirmed | Pharmacy return refunds full MRP and ignores the discount given on the sale |
| B2-030 | P1 | source-confirmed | A 100% discount is stored as a full-price paid bill |
| B2-031 | P1 | source-confirmed | Sale bill and stock update are separate calls; the stock call is not awaited |
| B3-016 | P1 | source-confirmed | Invoice scan turns 0% GST into 12% and matches items on the first two words |
| E2E-024 | P1 | verified-broken | Pharmacy GST report shows zero tax on taxed sales |
| E2E-025 | P1 | verified-broken | A service with a negative rate can be saved and billed |
| E2E-031 | P1 | verified-broken | Admitting an insured patient drops their insurance |
| E2E-035 | P1 | verified-broken | Interim insurance bill shows an already paid amount as still payable |
| F2-004 | P1 | source-confirmed | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill |
| F4-001 | P1 | source-confirmed | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run |
| F4-002 | P1 | source-confirmed | Overpaid advances are hidden: no refund is shown or recorded at discharge |
| F4-003 | P1 | source-confirmed | Partly returned lab bills count the refunded money as still paid |
| F4-004 | P1 | source-confirmed | Discharge bill ignores failed or unfinished loading and can settle with charges missing |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge |
| F4-007 | P1 | source-confirmed | Opening an old final bill recalculates insurance and the balance from today's tariff |
| F5-001 | P1 | verified-broken | Entering one value marks the whole test, and the bill, as completed |
| F5-016 | P1 | source-confirmed | Lab receipt shows the price before discount, and returns reprint as a sale invoice |
| F5-017 | P1 | source-confirmed | Returning one test from a discounted lab bill refunds its full price |
| F5-018 | P1 | source-confirmed | Processing a lab return can erase results entered after the invoice was opened |
| F5-019 | P1 | source-confirmed | A bill can be saved and then reported as failed, leading to a second bill |
| F6-005 | P1 | source-confirmed | The pharmacy bill never stays on screen after a sale, and would be blank if it did |
| F6-006 | P1 | source-confirmed | Printed bill and history ignore the discount |
| F6-007 | P1 | verified-broken | GST on sales is worked out on the tax-inclusive price, so tax is overstated |
| F6-008 | P1 | source-confirmed | GST rate and HSN are guessed from words in the product name, with 12% as default |
| F6-009 | P1 | source-confirmed | Insurance sales are stored as UPI payments |
| F6-016 | P1 | verified-broken | Picking a medicine that is already in the cart dispenses two but bills one |
| F6-027 | P1 | verified-broken | The sale GST report always shows zero tax and zero taxable value |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills |
| F6-030 | P1 | source-confirmed | GST report totals and Excel cover only the 50 rows on screen, miss part of the last day, and leave out sale returns |
| F7-001 | P1 | verified-broken | Commissions marked paid turn back to unpaid after a reload |
| F7-003 | P1 | verified-broken | Editing any expense from the list always fails |
| F7-004 | P1 | source-confirmed | Commission reports and PRO progress use the time the page was loaded, not the bill date |
| F7-005 | P1 | source-confirmed | GST report totals cover only the 50 rows on screen |
| F7-008 | P1 | source-confirmed | A service bill can be saved while the screen keeps the cart and shows no error, so staff bill again |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart |
| F8a-010 | P1 | source-confirmed | Discharge bill ignores insurance exclusions and limits that the server applies |
| F8b-006 | P1 | source-confirmed | Discharge page reuses cached bills for up to 30 minutes |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' |
| F9a-004 | P1 | verified-broken | Doctors with no fee, or a fee of 0, are billed at 500 rupees |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections |
| F9a-023 | P1 | verified-broken | An expired tariff blocks the renewed tariff, so insurance cover becomes zero |
| F9a-024 | P1 | verified-broken | An exclusion for one condition removes the whole service for every patient of that insurer |
| F9c-005 | P1 | source-confirmed | Consent forms and bills print the signature of the first active staff member of a role |

## J Administration

| ID | Severity | Status | Issue |
|---|---|---|---|
| B3-009 | P0 | verified-broken | Agent frequency parser turns weekly into daily, and TID/thrice/1-1-1 into wrong doses |
| B4-025 | P0 | verified-broken | Results with three decimals lose the decimal point when flagged |
| B5-001 | P0 | verified-broken | Every newly provisioned isolated hospital gets 11 working accounts with built-in passwords, including Admin |
| B5-003 | P0 | verified-broken | Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them |
| B1-010 | P1 | verified-broken | Login limiter counts successful logins per IP, so a hospital behind one NAT can be locked out at shift change |
| B1-026 | P1 | verified-broken | Shared to isolated migration leaves certificates behind |
| B1-027 | P1 | source-confirmed | A failed migration leaves the hospital split across databases or unable to log in |
| B1-031 | P1 | potential | Concurrent transfer/transfer or transfer/discharge can leave a bed occupied with no patient in it |
| B2-013 | P1 | verified-broken | With branches, a sale at one branch changes another branch's stock |
| B4-016 | P1 | verified-broken | Merging uploads shrinks scans to 424x600 pixels and drops unsupported pages |
| B4-029 | P1 | verified-broken | Report is signed by any staff member who has a signature on file |
| B5-002 | P1 | verified-broken | Staff login names and employee IDs must be unique across all shared hospitals |
| B5-005 | P1 | verified-broken | Role changes do not apply until the user's token expires |
| B5-008 | P1 | source-confirmed | Hospital-to-own-database script copies only patients and staff, then reports success |
| B5-009 | P1 | source-confirmed | npm run seed creates a platform super admin with a fixed, logged password |
| E2E-008 | P1 | verified-broken | Lab results with three decimal places are read as thousands, so abnormal flags are wrong |
| E2E-022 | P1 | verified-broken | Attendance and holidays are stored in one Firebase document shared by all hospitals |
| F5-006 | P1 | source-confirmed | Reports are signed with the first technician or doctor in the staff list |
| F6-012 | P1 | potential | After the sale is saved, a browser storage error tells staff to try again |
| F6-030 | P1 | source-confirmed | GST report totals and Excel cover only the 50 rows on screen, miss part of the last day, and leave out sale returns |
| F7-008 | P1 | source-confirmed | A service bill can be saved while the screen keeps the cart and shows no error, so staff bill again |
| F8a-013 | P1 | source-confirmed | Logout leaves the previous user's patient data in memory |
| F8a-014 | P1 | source-confirmed | Two tabs with different logins mix users |
| F8b-010 | P1 | source-confirmed | Deleting a wrongly uploaded report leaves its AI text and impression on the patient |
| F8b-012 | P1 | potential | Printed documents can carry the signature of the first doctor in the staff list |
| F9a-022 | P1 | source-confirmed | Any staff login can send the hospital's income report to any phone, or add itself to the nightly report |
| F9b-001 | P1 | source-confirmed | Consent PDF upload sends no login token, so the server rejects every upload |
| F9c-005 | P1 | source-confirmed | Consent forms and bills print the signature of the first active staff member of a role |

## K Communications

| ID | Severity | Status | Issue |
|---|---|---|---|
| B2-001 | P0 | verified-broken | Public lab report can show another hospital's stamp, signature and signer name |
| B4-003 | P0 | verified-broken | Result is relabelled as a different test when its parameter is deleted or unlinked |
| B2-005 | P1 | verified-broken | Refunds are not checked against the original bill; pharmacy returns have no link to it |
| B2-014 | P1 | verified-broken | Dashboard and digest lab income ignores discounts and stays positive after a full refund |
| B4-009 | P1 | verified-broken | Public report, prescription and discharge links never expire and cannot be revoked |
| B4-028 | P1 | verified-broken | A signed discharge summary cannot be sent on WhatsApp |
| B4-031 | P1 | source-confirmed | Patient documents use permanent public file addresses |
| F2-023 | P1 | verified-broken | Summary HTML is not properly sanitised on the public page |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections |
| F9a-022 | P1 | source-confirmed | Any staff login can send the hospital's income report to any phone, or add itself to the nightly report |
| F9b-002 | P1 | verified-broken | Public OP registration turns a decimal age into a different age |
