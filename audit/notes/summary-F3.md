# F3 summary: Doctor OPD screens

All 34 batch files read in full. 31 findings: 2 P0, 12 P1, 15 P2, 2 P3.

## How it works
- The OPD queue lists `Prescription` records by visit date. Registration or Follow-up check-in creates the visit.
- A visit opens `PrescriptionScreen`, which hosts `AIClinicalNotePanel`. Save, Back, leaving the page and closing the tab all PUT the whole visit.
- Print opens `FullPrescriptionPage`, which reads the saved record again.
- IPD screens append vitals, insulin and notes through `PatientRecordScreen`.

## What was executed
- `node --test audit/tests/F3-opd-rx.test.js`: 5 tests, 1 pass, 4 fail. The failures show F3-003 and F3-011; the printed output shows F3-010.
- Everything else is from reading code. No browser run was done.

## What looks right in the source
- Visits are opened by patient and visit id, not by list position.
- Check-in reuses today's visit for the same patient and doctor by default.
- Vitals history is append-only on OPD save.
- "Only when needed" medicines are not turned into scheduled doses.
- Failed IPD note saves keep the form open and the draft.

## Not tested or only partly traced
- Two-screen overwrite in a real browser (F3-001), network-drop case (F3-002, F3-014), double tap (F3-025).
- `patients.js` and `staff.js` read in part only; `appointments.js` and `opdAi.js` not read here.
- Whether local note drafts are cleared on logout.

## Dead or unused code
- `PrescriptionForm.jsx` and `EraInvestigationsTable.jsx`: no importer found.
- `OperationsScreen.jsx`: placeholder text, but `/operations` is routed in `App.jsx`.
- `PrescriptionScreen.jsx`: several handlers appear unused (saveNotes, persistPrescriptionItems, handleMedicinesChange, addToCartLab, handleImportPackage).
- `prescriptions.js` about 819-844: past symptoms are tested before being set, so old notes never convert (P3, not filed).

## Questions for a clinician
1. Should twice-a-day default to morning+evening or morning+night? Chosen times should never change either way.
2. Are vitals value templates acceptable at all?
3. Which low limits for SpO2, BP, pulse and RR should be red?
4. When an old visit is reprinted, should it show today's age and allergies or those from the visit date? It now uses today's.
5. Should the insulin form block doses above a set limit?
