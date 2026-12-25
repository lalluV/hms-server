# Test results

Audit tests assert the safe behaviour, so a failing audit test usually demonstrates a defect. Exit code 1 is expected for that suite. Tests whose setup is in doubt are listed in `notes/second-pass.md`.

| Suite | Command | Exit | Run | Pass | Fail | Cancelled | Skipped |
|---|---|---|---|---|---|---|---|
| Audit | `node --test --test-concurrency=2 audit/tests/*.test.js` | 1 | 268 | 40 | 228 | 0 | 0 |
| Project's own | `npm test` files, dead database address | 1 | 45 | 43 | 2 | 0 | 0 |

## Backend coverage

Measured on 2026-12-19, before the two last test files (F8a, F9a) were added.

```
services 64.9% of 3660 loaded lines
routes 46.6% of 22081 loaded lines
models 100.0% of 2148 loaded lines
config 96.0% of 396 loaded lines
utils 54.5% of 16150 loaded lines
middleware 69.1% of 1572 loaded lines
all 54.5% lines, 52.7% branches
```

## Audit tests, by result

```
✔ health and readiness respond
✔ login works only on own subdomain
✔ patient registration assigns an ID and is tenant scoped
✔ SOUND concurrent admissions to one bed: exactly one wins
✔ SOUND same patient admitted concurrently: one open stay
✔ SOUND discharge frees the bed and is idempotent
✔ SOUND hospital B cannot read or change hospital A's stay, patient or ward
✔ SOUND concurrent registrations get distinct UMR numbers
✖ B1-001 outside report saved on a patient can be read back
✖ B1-002 two shared hospitals can each have staff user ID 'reception1'
✖ B1-003 doctor and nurse saving vitals from the same loaded chart keeps both
✖ B1-003b stale treatment save does not erase another doctor's new medicine
✖ B1-004 general stay update cannot move a patient onto an occupied bed
✖ B1-005 ward edit from a form opened before an admission keeps the bed occupied
✖ B1-006 occupied ward cannot be deleted
✖ B1-009 a staff member demoted from Admin loses admin rights at once
✖ B1-012 patient with an open admission cannot be deleted
✖ B1-014 readmitted legacy patient with active:false stays on the inpatient list
✖ B1-018 public prescription never shows another hospital's stamp
✖ B1-019 pharmacy billed flag saved from a stale copy does not erase the doctor's medicine
✖ B1-020 receptionist cannot hard-delete a doctor's prescription
✖ B1-029 service price and service bill can be edited by the id the API returns
✖ B1-030 discharge without payment fields does not mark the stay settled
✔ SOUND control: a transfer on its own moves the bed, and an ordinary readmission is listed
✖ B1-031 transfer racing discharge or transfer never leaves a ghost bed
✖ B1-034 same doctor, date and time cannot be booked twice
✖ B1-036 two wards cannot share a wardId
✖ B1-037 doctor cannot change own consultation fee
✖ B1-038 final bill can still be recorded after a doctor discharges from the summary screen
✖ B1-024 a newly created isolated hospital has no account with a password from the source code
✖ B1-025/026 shared to isolated migration keeps legacy fields and certificates
✖ B1-027 failed isolated to shared migration does not lock the hospital out
✖ B1-039 PUT hospital cannot flip tenancy mode without moving data
✖ B1-010 staff on one hospital network are not blocked by their own successful logins
✖ B2-001 public lab report must not use another hospital's stamp/signature
✖ B2-002 two sales computed from the same stock read must both be deducted
✖ B2-003 server must reject negative stock
✖ B2-003 server must reject a bill whose total disagrees with items / expired / oversold
✖ B2-004 same pharmacy receipt submitted twice must create one bill
✖ B2-004 same advance submitted twice must create one receipt
✖ B2-005 refund larger than the bill and repeat refund must be rejected
✖ B2-006 two technicians saving different tests on one bill must keep both results
✖ B2-007 hospital B must be able to bill with a receiptId already used by hospital A
✖ B2-008 pharmacy receipt can be read/edited/deleted by id
✖ B2-009 advance receipt can be read/corrected by id and filtered by date
✖ B2-010 literal sub-routes are not shadowed by /:id
✖ B2-011 status/quantity updates that report 200 are stored
✖ B2-012 nurse/PRO must not reach finance writes and dashboard
✖ B2-013 branch sale by item_code must change that branch's stock
✖ B2-014 dashboard lab revenue equals net billed, and zero after a full refund
✖ B2-015 transfer day is charged to one ward only
✖ B2-016 discount is subtracted once from commission base
✖ B2-017 a refunded lab bill earns no commission
✖ B2-018 PRO bonus is paid once on the excess over the threshold
✖ B2-019 digest scheduled at the current IST minute fires on a UTC server
✔ control: digest fires when scheduledTime equals the server's own clock
✖ B2-020 an expired trial loses access
✖ B2-021 staff cannot approve their own leave
✖ B2-022 searching a medicine name with a bracket works
✖ B2-023 client cannot back-date a bill
✖ B2-024 stock received without a batch number is stored
✖ B2-025 moving an employee to a missing shift keeps the current shift
✖ B2-026 adjustment references stay unique after a delete
✖ B2-027 fixed co-pay never makes the patient pay more than the bill
✔ lab inventory paged search works (populate master)
✔ finance reads are tenant scoped
✖ B2-028 selling 1 unit keeps every other batch
✖ B2-028 a failed stock read must not erase stock
✖ B3-001 OPD follow-up keeps the Allergies section
✖ B3-001 IPD follow-up keeps the Allergies section
✖ B3-001 ERA follow-up keeps the Allergies section
✖ B3-017 family history is not rewritten as the patient's own history
✖ B3-017 provisional diagnosis stays provisional
✖ B3-017 text before the first heading survives
✖ B3-018 rewrite of a long note: model is given the whole note
✔ OK Telugu/Hindi mixed note survives an unrelated order
✖ B3-002 'do not stop all medicines' stops only Pantop
✖ B3-002 'stop all medicines except insulin' keeps insulin
✖ B3-003 exact name wins: stop 'Telma 40' does not stop 'Telma AM'
✖ B3-003 stop 'Pan 40' does not stop 'Pantop D'
✖ B3-003 removing the draft 'Wysolone 10mg' keeps 'Wysolone 20mg'
✖ B3-019 a stopped lab is not returned as a lab to order
✖ B3-020 dose change on an ongoing ward medicine also stops the old dose
✖ B3-021 allergies sent by the client reach the model
✔ OK IPD single exact stop works and leaves others alone
✖ B3-022 edit that omits dosages does not erase the existing dose schedule
✖ B3-023 truncated model JSON is retried, not silently shortened
✔ OK garbage output twice returns an error, not an empty chart
✔ OK provider outage returns 503 with no chart
✖ B3-024 receptionist cannot use the prescribing AI
✖ B3-004 discharge duration 'Continue' is preserved
✖ B3-004 discharge duration 'Lifelong' is preserved
✖ B3-004 discharge duration 'two weeks' is preserved
✖ B3-004 discharge duration 'Until review' is preserved
✔ B3-004 editing one medicine in the document leaves the others' duration alone
✖ B3-025 changed dosages do not keep the old instruction sentence
✖ B3-026 partial summarySections keep the sections not mentioned
✖ B3-027 unmatched removal is not reported as a change
✖ B3-028 long section: the model sees all the text it must rewrite
✖ B3-005 abnormal potassium after 20 normal values reaches the discharge prompt
✖ B3-005 no tests is not described as 'No abnormal labs'
✖ B3-029 patient name is not sent to the AI provider for discharge synthesis
✖ B3-009 frequency 'once weekly' is not daily
✖ B3-009 frequency 'TID' is 3/day
✖ B3-009 frequency 'thrice daily' is 3/day
✖ B3-009 frequency '1-1-1' is 3/day
✖ B3-009 frequency '0-0-1' is 1/day
✖ B3-009 frequency 'every 8 hours' is 3/day
✖ B3-010 duration '1 month' is 30 days
✖ B3-010 duration '10d' is 10 days
✖ B3-010 duration '3 months' is 90 days
✖ B3-011 adding Glimepiride+Metformin does not overwrite Metformin's code
✖ B3-011 dose change 500 to 650 does not keep the 500 item code
✖ B3-011 stopping 'insulin regular' leaves 'insulin glargine' alone when names differ
✖ B3-012 'Paracetamol 650' is not replaced by a 125 mg syrup
✖ B3-007 patient B's draft has none of patient A's medicines
✖ B3-008 'ok but change it' does not save the old draft
✖ B3-006 an edit saved between prepare and confirm is not lost
✖ B3-013 a confirmed agent note can be read back
✖ B3-030 double confirm creates one patient
✖ B3-031 a nurse's agent prescription is attributed to the nurse
✖ B3-032 confirmation card shows the dose
✖ B3-033 a visit created by the agent appears in today's OP list (control row with a plain date does)
✖ B3-034 summary does not show receipts of another patient with the same name
✔ OK model cannot execute a write itself, and injected note text cannot confirm
✔ OK another user or tenant cannot confirm the action
✔ OK tool use is refused for roles not listed
✖ B3-015 unreadable expiry is left blank for the user, not invented
✖ B3-015 unreadable MRP is not invented
✖ B3-016 zero-GST item stays at 0%
✔ OK no non-loopback traffic
✖ B4-001 public lab report must not carry another hospital's signature or stamp
✖ B4-001b a report must not be signed by an unrelated doctor of the same hospital
✖ B4-002 editing a parameter must not change units/range on an issued report
✖ B4-003 a result must keep its own analyte name when its catalogue entry is gone
✖ B4-003b unlinked result must not take the name of the test it belongs to
✖ B4-004 a receptionist must not be able to sign a discharge summary as a doctor
✖ B4-005 signed summary text must survive a revision
✖ B4-006 an autosave in flight must not undo a signature
✖ B4-007 a stale screen must not silently overwrite a newer summary save
✖ B4-008 an unsigned draft must not be readable or sendable on a public link
✖ B4-009 public links must expire
✖ B4-010 public discharge HTML must not keep event handlers
✖ B4-011 the second hospital must be able to issue its first certificate
✖ B4-012 IPD certificate prefill must find the admission
✖ B4-013 certificate update must not move it to another hospital or revive a cancelled one
✖ B4-014 consent template update must not move it to another hospital
✖ B4-015 only authorised roles may destroy signed consents and report files
✖ B4-016 merging must keep scan resolution and refuse files it cannot merge
✖ B4-016b merged A4 scan stays legible
✖ B4-017 AI course prompt must not assert findings that are not in the record
✖ B4-018 a template timeout must not cause a second message
✖ B4-019 an 11-digit mistyped Indian mobile must be rejected
✖ B4-020 unit inference for hemoglobin, albumin and HbA1c
✖ B4-021 urine creatinine must not inherit serum creatinine identity
✖ B4-022 test prices must not be negative
✖ B4-023 public master search must cap results and survive bad patterns
✖ B4-024 concurrent result entry on one receipt must keep both results
✖ B4-028 a signed summary can be sent using the screen's save-then-send sequence
✔ B4-OK tenant checks that should hold
✖ B4-025 three-decimal results keep their decimal point
✖ B4-026 one-sided and qualitative ranges are flagged
✖ B4-027 a 15-day-old written as 15d is a child
✖ F1-001 nurse leaving the visit screen must not erase what the doctor saved meanwhile
✖ F1-002 a once-weekly medicine keeps a weekly quantity
✖ F1-002 insulin pen quantity is not units x days
✖ F1-002 stat dose is not turned into a 5 day course
✖ F1-003 an AI edit that changes only duration keeps the dose schedule
✖ F1-004 a partial AI note must not delete other sections
✖ F1-005 AI must not report a medicine stopped when it is still on the chart
✖ F1-006 allergy check flags same-class and same-molecule medicines
✖ F1-006 'NKDA (No Known Allergies)' is not listed as an allergy
✖ F1-010 a ward lab the doctor stops is not handed back as a lab to order
✖ F1-011 'stop pan' on the ward does not remove a different drug
✖ F1-012 a doctor who does not own the visit, or a receptionist, cannot rewrite its medicines
✔ F1 control: prescriptions of another tenant cannot be read or changed
✔ F1 control: half tablet and BD for 5 days compute correctly
✖ F1-013 a ward dose change made in AI Write replaces the running order
✖ F1-013 a ward strength change does not leave both strengths running
✖ F1-013 stopping one strength and starting another leaves the new one running
✔ control: a plain save cannot change a signed summary
✖ F2-002 a stale save must not overwrite a newer summary
✖ F2-001 a blank save must not erase a populated draft
✖ F2-005 Receptionist must not sign a discharge summary
✖ F2-005 Pharmacist must not sign a discharge summary
✖ F2-005 Accountant must not sign a discharge summary
✖ F2-009 two overlapping chart saves must keep both entries
✖ F2-016 Receptionist must not rewrite treatment and doctor notes
✖ F2-016 a discharged stay's chart must be closed to ordinary edits
✖ F2-017 discharge from the summary screen must keep recorded bill values
✖ F2-017 the cashier's bill must be recorded after a doctor discharged from the summary screen
✖ F2-023 unquoted event handlers must not pass the public summary sanitiser
✖ F2-018 discharge must not change a signed summary
✖ F2-011 admitting with B's UMR and A's identity must be refused
✖ F2-015 ER edit form payload must keep consultant history
✖ F2-019 the latest same-day result must be printed
✖ F2-020 a female patient's range must not be the adult male range
✖ F3-003 morning+night stays morning+night after save
✖ F3-003 morning+afternoon stays morning+afternoon after save
✖ F3-003 insulin morning+night units keep their times
✔ F3-010 SOS medicine does not become a scheduled dose
✖ F3-011 item code, generic and typed quantity survive a re-save
✖ F5-009 an abnormal result stays flagged when printed right after entry and save
✖ F5-001 one of three parameters filled is not completed
✖ F6-001 ten tablets from an AI-scanned strip of MRP 130 sell for 130
✖ F6-002 unreadable expiry and batch are left blank for a person to fill
✖ F6-002b a 0% GST line stays 0%
✖ F6-007 GST inside 112.00 at 12% is 12.00
✖ F6-016 picking the same medicine twice bills every unit taken from stock
✖ F6-B2-028 selling 5 keeps every other batch
✖ F6-027 sale tax report shows the tax of a real sale
✖ F6-028 tax-inclusive purchase of 112 at 12% reports 100 + 12 = 112
✖ F6-028b AI purchase of 10 packs at 100 reports 1000 before tax
✖ F6-020 fulfilling an indent works in a browser that did not raise it
✖ F6-029 doctorId filter returns only that doctor's sales
✖ F7-001 a commission marked paid stays paid after the list is reloaded
✖ F7-003 an existing expense can be edited from the expenses list
✖ F8a-001 printed prescription shows the patient's allergy (doctor note present)
✖ F8a-001 printed prescription shows the patient's allergy (no doctor note)
✖ F8a-002 'No fever, cough, vomiting' does not print cough as present
✔ F8a-004 dose change stops the old strength and adds the new one
✖ F8a-005 stopping Adrenaline leaves Noradrenaline running
✔ control: stopping one unrelated medicine leaves the other alone
✖ F8a-004b same medicine, OD to BD: the replacement order is added
✖ F8a-004b new strength, same generic name: the replacement order is added
✔ control: a valid tariff gives cover
✖ F9a-023 a renewed tariff is used when the expired one is also on file
✖ F9a-024 an exclusion for one condition does not remove cover for another
✖ X-001 every route that looks a record up by `id` uses a model that has an `id` field
✖ X-002 AdvanceReceipt: a record can be read by the _id the list returns
✖ X-002 Holiday: a record can be read by the _id the list returns
✖ X-002 Action: a record can be read by the _id the list returns
✖ X-002 Shift: a record can be read by the _id the list returns
✔ X-002 Leave: a record can be read by the _id the list returns
✖ X-002 NurseDesc: a record can be read by the _id the list returns
✖ X-002 Stamp: a record can be read by the _id the list returns
✔ J1 outpatient: register, check in, prescribe, bill lab, enter result, dispense
✔ J1b a same-day second check-in reuses the visit
✔ J2 inpatient: admit to bed, chart, transfer, interim bill, discharge, bed freed, readmit
✔ J3 clinical-only hospital using its own HMS numbers
✔ J5 hospitals A, B and C cannot read or change each other's records by id
✔ C1 40 simultaneous registrations get unique UMR numbers
✔ C2 six simultaneous admissions to one bed: exactly one gets it
✔ C3 double-clicked admission creates one stay
✖ C4 double-clicked new-patient form creates one patient
✔ C5 simultaneous check-ins create one visit
✔ no real outbound traffic
✖ B1-012 a patient with an open admission cannot be deleted
✖ B1-018 public prescription carries no stamp from another hospital
✖ B1-019 a stale visit save does not remove another user's medicine
✖ B1-003 a stale admission save does not remove another user's vitals
✖ B1-025 shared to isolated migration keeps fields outside the current schema
✖ B1-001 a saved outside report is stored
✖ B1-004 an ordinary admission edit cannot take an occupied bed
✖ B1-005 editing a ward from an old screen keeps current occupancy
✖ B1-020 a nurse cannot permanently delete a billed visit
✖ B1-030 discharge without billing details is not marked settled
✖ B1-010 thirty different staff can sign in from one hospital network within 15 minutes
✖ B1-026 shared to isolated migration brings certificates
✖ B5-003a Nurse/PRO cannot delete a paid advance receipt
✖ B5-003b Receptionist cannot delete a paid lab bill
✖ B5-003c HR Manager cannot alter an expense or read patients
✖ B5-005 changing a user's role takes effect on the next request
✖ B5-006 rerunning the embedded-data migration does not overwrite a newer live admission
✖ B5-001 a newly provisioned isolated hospital has no accounts with built-in passwords
✖ B5-002 two shared hospitals can each have a staff user with the same login name
✖ B5-003 a receptionist cannot change the master price list or delete bills
✖ B5-004 GET /date-range on receipts is reachable
```
