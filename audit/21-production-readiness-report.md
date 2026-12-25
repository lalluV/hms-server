# Production readiness report: DocMynd HMS

2026-12-20. Scope: `hms` and `hms-server`.

# Decision: NO-GO

47 release-blocking issues remain open. Several can change a patient's medicines or lab flags, erase stock, or open a hospital's data to outsiders. No score outweighs an open release blocker.

## Totals

| Measure | Result |
|---|---|
| Source files | 809 |
| Files reviewed | 809 (11 of them CSS files that were skimmed) |
| Files not reviewed | 0 |
| API endpoints found and probed for access | 400 and 400 |
| Frontend calls matched to a route | 343 of 373 |
| Issues after merging duplicates | 508: P0 47, P1 194, P2 215, P3 52 |
| P0 given a second check | 44 of 47 |
| Issues shown by running code | 167 |
| Issues from reading code only | 299 |
| Unconfirmed issues | 42 |
| Project's own tests | 45 run, 43 pass, 2 fail |
| Audit tests in the full run | 268 run, 40 pass, 228 fail; most failures demonstrate defects |
| Backend line coverage by audit tests | 54.5% of loaded files |
| Frontend coverage | Not measured |

## Release blockers

| ID | Area | Issue | Evidence |
|---|---|---|---|
| B1-003 | ipAdmissions | PUT ip-admissions overwrites whole clinical arrays with no version check | shown by running |
| B1-012 | patients | Patient can be deleted during an open admission, orphaning the stay, prescriptions and occupied bed | shown by running |
| B1-025 | tenancy migration | Tenancy migration drops fields outside the current schema, then deletes the source | shown by running |
| B2-001 | lab / public link | Public lab report can show another hospital's stamp, signature and signer name | shown by running |
| B2-028 | pharmacy | Every pharmacy sale deletes all other batches of the medicine from stock | shown by running |
| B3-001 | OPD/IPD/ERA AI | AI note formatter deletes the Allergies section from OPD/IPD/ERA notes | shown by running |
| B3-002 | IPD AI | 'Do not stop all medicines' stops every ward medicine | shown by running |
| B3-003 | IPD AI | IPD fuzzy substring medicine matching stops or removes the wrong drug | shown by running |
| B3-004 | Discharge AI | Discharge AI replaces non-numeric durations (Continue, Lifelong, two weeks) with 5 days | shown by running |
| B3-006 | DocMynd agent | Agent confirm overwrites whole prescription arrays with a stale prepare-time snapshot | shown by running |
| B3-007 | DocMynd agent | Agent draft carries medicines, note and diagnosis from the previous patient into the next patient's prescription | shown by running |
| B3-008 | DocMynd agent | 'Ok, but change the dose' commits the old draft: any reply starting with ok/yes/sure counts as confirmation | shown by running |
| B3-009 | DocMynd agent | Agent frequency parser turns weekly into daily, and TID/thrice/1-1-1 into wrong doses | shown by running |
| B3-011 | DocMynd agent | Agent treats different drugs as the same and overwrites or stops them; new name keeps the old item_code | shown by running |
| B3-012 | DocMynd agent | Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination | shown by running |
| B3-013 | DocMynd agent | Agent says a clinical note was saved, but the note is discarded | shown by running |
| B4-002 | Lab | Editing a lab parameter rewrites units and ranges on already issued reports | shown by running |
| B4-003 | Lab | Result is relabelled as a different test when its parameter is deleted or unlinked | shown by running |
| B4-005 | Discharge summary | Revising a signed discharge summary destroys the signed version | shown by running |
| B4-025 | Lab | Results with three decimals lose the decimal point when flagged | shown by running |
| B4-026 | Lab | Reactive, Positive and one-sided range results are labelled Normal | shown by running |
| B5-001 | Onboarding | Every newly provisioned isolated hospital gets 11 working accounts with built-in passwords, including Admin | shown by running |
| B5-003 | Authorization | Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them | shown by running |
| B5-006 | Migration | Rerunning the embedded-data migration overwrites live admissions with old data | shown by running |
| B5-007 | Secrets | Current JWT secret and file storage keys are committed in git history | read in code |
| E2E-013 | Pharmacy | The same pharmacy sale can be returned and refunded twice | shown by running |
| E2E-032 | Inventory | A lab purchase bill can be returned twice, leaving negative stock | shown by running |
| F2-001 | IPD discharge | Failed draft load is treated as 'no draft', then closing the screen overwrites the saved discharge summary with defaults | read in code |
| F2-002 | IPD discharge | Viewing a discharge summary writes it back: stale tabs silently overwrite another user's newer edits | shown by running |
| F2-003 | IPD discharge | Unrecorded allergy status prints as 'No known drug allergies' | read in code |
| F2-008 | IPD record | One failed admissions request before a save wipes the stay's notes, vitals, treatment or orders | read in code |
| F2-011 | ERA | If patient lookup fails in ERA, the previous patient's details are saved onto the newly selected patient | read in code |
| F2-012 | ERA | Switching patient in ERA keeps the previous patient's ER note, vitals and exam | read in code |
| F2-013 | ERA | 'New person' in ERA keeps the previous patient's allergies, history and contacts | read in code |
| F2-019 | IPD discharge | When a test is repeated on the same day, the summary prints the earliest result and hides the latest | shown by running |
| F3-001 | OPD prescription | Opening and leaving an OPD visit re-saves the whole prescription, so a stale screen erases another user's newer prescription | read in code |
| F3-002 | OPD prescription | A failed visit load is shown as an empty visit and can be saved over the real prescription on leaving | unconfirmed |
| F5-002 | Lab | Saving one test of a package writes back old copies of the other tests in it | read in code |
| F5-009 | Lab | Abnormal results print as normal when printed straight after entry | shown by running |
| F6-001 | pharmacy | AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice) | shown by running |
| F6-002 | pharmacy | AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable | shown by running |
| F8a-001 | OPD prescription print | Printed OPD prescription drops Allergies and several history/diagnosis headings | shown by running |
| F8a-002 | Clinical notes / prescription print | Comma splitting turns denied symptoms into present symptoms | shown by running |
| F8a-004 | IPD AI Write | IPD AI Write dose change can stop the old dose and never chart the new one | shown by running |
| F8a-005 | IPD AI Write | AI stop/restart in the browser matches the wrong medicines | shown by running |
| F8b-001 | prescription | Two strengths of one medicine taken together are printed as a taper | read in code |
| F9c-001 | Prescription | Typing a fractional dose stores a much larger whole number | shown by running |

## What works

- Hospitals could not open or change each other's patient, admission, lab or visit records.
- UMR numbers stay unique and a bed goes to one patient under simultaneous requests.
- The outpatient and inpatient journeys complete through the API.
- The AI cannot save by itself, and provider failures return errors.

## Scores (out of 10)

Method: the lead reviewer's judgement from the evidence in these reports. An area with a confirmed P0 is capped at 4; an area not tested on the real server or in a browser is capped at 5. The overall score is the plain average.

| Area | Score | Why |
|---|---|---|
| Frontend | 2 | Confirmed P0s in prescription, discharge, ERA and lab screens; no tests |
| Backend | 3 | Solid tenancy and bed logic; P0s in saves, delete and public links |
| API integration | 5 | 343 of 373 calls match a route; 30 do not, mostly unused helpers |
| Database integrity | 3 | Atomic UMR and beds; overwrites, hard deletes, unsafe migrations |
| Multi-tenancy | 4 | Record access held in tests; public links leak stamps and signers |
| Role permissions | 1 | Almost no clinical or billing route checks the role |
| OPD | 2 | Journey passes at the API; stale saves and printed allergies fail |
| IPD | 3 | Journey passes; chart overwrites and wrong-drug stops |
| ERA | 2 | Previous patient data carries over |
| Laboratory | 1 | Wrong flags, results overwritten, history rewritten |
| Pharmacy | 1 | Stock erased by sales; wrong price and invented expiry |
| Billing | 2 | Totals, refunds and duplicates not controlled |
| AI reliability | 1 | Wrong patient, wrong frequency, early save |
| Performance | 5 | Most requests fast; dashboard and search slow with 10 users; not tested on the server |
| Error recovery | 2 | Failed loads look empty and can be saved over real data |
| Deployment | 1 | Keys in git history; no backup or monitoring found |
| Automated testing | 2 | 45 unit tests, 2 failing, not in git; none for the frontend |

**Overall: 2.4 out of 10.**

## Needed for a CONDITIONAL GO

1. Every P0 fixed and its audit test passing.
2. Keys rotated and default accounts removed from existing hospitals.
3. A role matrix approved by the hospital and enforced on the server.
4. A backup restored successfully on a test server.
5. Doctors, nurses, lab and pharmacy staff complete a supervised browser trial with test patients.
6. Existing stock, lab flags and prescriptions checked for damage already done.

See `20-fix-roadmap.md` for the order of work and `22-unverified-areas.md` for the limits of this audit.
