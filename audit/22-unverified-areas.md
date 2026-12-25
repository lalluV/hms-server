# Unverified areas

- **Files not reviewed:** 0. None. Skimmed, not read line by line: hms/src/Pages/Pharmacy/TaxReports/purchaseReceipt.css, hms/src/Pages/Expenses/Expenses.css, hms/src/Pages/Appointments/AddAppointmentDialog.css, hms/src/Pages/Home/Home.css, hms/src/Pages/Login/Login.css, hms/src/Pages/Patients/Patients.css, hms/src/Pages/PublicDischargeSummary/PublicDischargeSummaryView.css, hms/src/Pages/PublicLabReport/PublicLabReportView.css, hms/src/Pages/PublicOpRegistration/PublicOpRegistration.css, hms/src/Pages/PublicPrescription/PublicPrescriptionView.css, hms/src/components/Receipts/printDocument.css.
- **Browser use:** main screens and the core journeys were operated on a local test hospital (26-browser-e2e.md). Not every button, form, print layout or mobile size was exercised; findings not marked "confirmed in browser" come from code or API tests.
- **Production:** the server, its data, settings, backups, Nginx, TLS and logs were not accessed.
- **Secrets:** whether production uses the keys found in git history, and whether the repositories are public, is unknown.
- **Existing damage:** live stock, lab results and bills were not checked.
- **External services:** WhatsApp, R2, AI providers and Meilisearch were blocked or stubbed.
- **AI quality:** no real model was used.
- **Load:** tested with at most 10 users on one laptop.
- **P1 to P3 issues:** 42 of 461 had a second check by the lead. The rest rest on one reviewer.
- **Unconfirmed issues:** 42, marked `potential` in the CSV.
- **Clinical review:** no clinician checked the clinical findings.
- **Regulation:** compliance was not assessed.
- **Super-admin app (`hms-admin`) and website:** out of scope.

## Files not reviewed
