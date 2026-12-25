# F4 summary: patient profile

All 43 batch files read in full (see reviewed-F4.tsv). 33 findings: no P0, the rest P1 to P3.
Findings come from reading the source; no screen, server or database was run for them.

## How it works
- The profile loads the person, then overlays one stay or visit picked in PatientEventHistory.
- Vitals, medicines, transfers and consultant history live on IPAdmission. Screens read the array, change it and send the whole array back.
- IP bill totals (ward, services, procedures, advances, insurance, discount) are worked out in the browser, in more than one screen.
- IP prescribing and dose charting is MedicationForm, opened from PatientRecordScreen.

## Works, from source
- Discharge is idempotent on the server; bed claim is atomic per bed.
- Receipts are scoped to the stay.
- MedicationForm reads the latest chart before most writes; its midnight reset no longer saves.
- Culture report HTML escapes typed text.
- Outside reports use $push and $pull, not a whole-array write.

## Most important
- Billing: F4-001, 002, 003, 004, 005, 007
- Medicines: F4-018, 019, 020, 021, 022, 023, 025
- Other clinical: F4-011 (vitals window empty), 027, 028, 029

## Extra evidence for other reviewers' findings (not repeated)
- B1-003 whole-array overwrite: MedicationForm (all saves), PatientConsultantHistory.jsx:130-152, WardDialog.
- B2-015 transfer day charged twice: DischargePatient.jsx:580-627, Overview.jsx:355-396, BIlls/PatientBill.jsx:218-260, helpers/wardDialogHelpers.js:52-116, helpers/insuranceCalculation.js:62-74.
- B2-009 advance endpoints that do nothing: Tabs/Advances.jsx.
- B4-025 and B4-026 wrong abnormal flags: also reach the doctor's view at Reports/LabReports.jsx:36-42. I ran the real validateTestResult in a scratch script: 0.875 with range 0.6-1.2 is flagged abnormal; 7.2 with range 0.270-4.20 is NOT flagged; 9 with "< 5.0" and "Reactive" are NOT flagged.
- Outside reports are reported elsewhere as missing from the tenant Patient schema, so they may not save at all. F4-033 matters once that is fixed.
- F2-008: MedicationForm falls back to the on-screen list when the latest chart is not an array (308, 355, 424, 566).

## Dead or unreachable code
- DichargeSummary/Discharge.jsx (old AI summary) and Reports/Radiology.jsx: no route. Radiology filters one page of all hospital receipts by patient in the browser, so do not reuse it.
- MedicationForm quick add, templates and drafts (about 708-1780): no control renders them. If revived, fix first: SOS/PRN becomes a scheduled morning dose, Q4H is capped at 4 a day, the first search match is used whatever the strength, and an emergency allergy template has no adrenaline.
- BIlls/PatientBill and PatientPaymentBillPage: routed, but no link found.

## Not tested or uncertain
- No browser run, no two-user race test, no print output check.
- F4-012 is marked potential.
- Not written as a finding (low confidence): older stays with a ward but no transfers may get a ward charge of 0 on the bill, while WardDialog shows an estimate.

## Questions for clinicians
1. What late-entry window and reasons should dose charting allow?
2. Should PRN doses be charted with time and reason?
3. Which allergy and interaction checks are required before an IP order is saved?
4. Is IM the right default for injections?
5. Does a referral doctor ever become the primary consultant automatically?
