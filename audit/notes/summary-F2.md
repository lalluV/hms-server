# F2 summary: inpatient record, emergency assessment, discharge

All 5 batch files were read in full. Details are in findings-F2.jsonl.

## How it works
- ERA: a 4-step form with drafts in localStorage. Admit creates or reuses the patient and opens one stay (utils/admitPatient.js).
- Patient record: notes, vitals, orders, treatment and insulin are arrays on IPAdmission. The browser reads an array, edits it and PUTs it back whole.
- Discharge summary: one DischargeSummary document per admission, autosaved through routes/dischargeDraft.js. States: draft, changes_requested, pending_approval, approved.
- Discharge itself is POST /ip-admissions/:id/discharge, which also carries bill amounts.

## Tests run
`node --test audit/tests/F2-discharge.test.js`: 17 tests, 1 passed, 16 failed. Each failure demonstrates a finding. Output: audit/notes/F2-test-output.txt.
- Passed: a plain save to a signed summary is refused with 409.
- F2-001, F2-011 and F2-015 stay source-confirmed: only their server half was executed.
- F2-019 and F2-020 run the lab table function cut from the screen source, with scope helpers stubbed.

## Looks sound (source reading, not tested)
- Unique open-admission index, matching-patient prompt and bed release when admit fails.
- ERA double-submit guard; an ERA edit leaves ward treatment and investigations alone.
- ERA date and time defaults use local-time helpers.
- MedicationForm fetches the latest treatment before each save, which shortens the F2-009 window but does not close it.
- A UMR change is copied to linked records (utils/syncHospitalIds.js).

## Not tested
- No browser run: autosave on close, patient switching, failed-request paths, print output.
- AI, WhatsApp and file storage calls.
- routes/dischargeAi.js and routes/patients.js were only searched, not read in full. They are partner files, not batch files.

## Suspicions not raised as findings
- Sign-off race: dischargeDraft.js checks status and then updates without status in the filter (460-523), so a save in flight could revert an approval.
- Patient record load has no cancellation; order cart state is not cleared when the id changes (PatientRecordScreen.jsx:1034-1064).
- MedicationForm matches by item_code. The same medicine added twice shares the code, so stopping or giving one would affect both.
- An ERA edit sends the ward and bed loaded at open, which could undo a transfer made meanwhile.
- ERA skips blank person fields, so an allergy cannot be cleared there.
- The localStorage discharge draft key has no admission id (DischargeSummaryScreen.jsx:1180).
- ERA drafts with patient data stay in localStorage for anyone using the device.
- A name spelling change with the same phone creates a new UMR without a warning.
- Unsigned summaries print without a draft mark.

## Dead code
- DischargeHospitalStayStep.jsx (845 lines) is not imported. It is the only UI for POST /discharge-summary/course-chat, which is still live and tells the AI to assume normal values when data is missing (dischargeSummary.js:292-299).

## Questions for clinicians
1. Should unidentified emergency patients be registrable without phone, GCS or full vitals? All are mandatory now.
2. Is first-and-last lab reporting acceptable, and should omitted interim results be stated?
3. Who may sign and unlock a summary: consultant only, or MO as well?
4. Must "allergy status not recorded" block signing?
5. May a patient be discharged before the summary is signed?
