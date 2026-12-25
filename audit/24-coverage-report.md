# Coverage report (measured 2026-12-19)

Measured while running `audit/tests/*.test.js` with Node's built-in coverage. It shows which lines ran, not that they are correct: most audit tests fail because they demonstrate defects.

- Backend, loaded files only: 54.5% of lines, 52.7% of branches
- Backend files never loaded by the audit tests, so not in those figures: 5 of 176
- Frontend (`hms`): no coverage measured. The project has no frontend tests; a few helpers were bundled and tested by the audit.
- The project's own 45 tests were run separately and are not included.

## Least covered backend files over 200 lines

| File | Lines | Covered |
|---|---|---|
| routes/masterLabItems.js | 408 | 12% |
| routes/masterDiagnostics.js | 396 | 12% |
| routes/masterParameters.js | 379 | 12% |
| services/labReportScanService.js | 278 | 13% |
| utils/publicOpRegistration.js | 313 | 15% |
| utils/aiCompletionWithFallback.js | 380 | 16% |
| routes/upload.js | 1234 | 19% |
| utils/doctorMemory.js | 1708 | 20% |
| routes/consultations.js | 254 | 20% |
| utils/syncHospitalIds.js | 365 | 20% |
| utils/meilisearch.js | 1219 | 21% |
| routes/diagnostics.js | 503 | 21% |
| utils/practiceSuggestLlm.js | 785 | 22% |
| routes/masterMedicines.js | 390 | 25% |
| routes/appointments.js | 307 | 25% |
| routes/actions.js | 291 | 27% |
| routes/auth.js | 776 | 28% |
| routes/diagnosticsUsers.js | 287 | 30% |
| routes/labInventoryRoutes.js | 317 | 30% |
| routes/shifts.js | 306 | 34% |
| routes/geminiLive.js | 296 | 37% |
| services/certificateService.js | 226 | 43% |
| routes/parameterRoutes.js | 383 | 44% |
| utils/ipdAi.js | 524 | 44% |
| routes/pharmacy.js | 628 | 45% |
| routes/commissions.js | 1055 | 47% |
| utils/docmyndAgentTools.js | 1524 | 48% |
| services/masterLabCatalogBuilder.js | 980 | 49% |
| routes/prescriptions.js | 1460 | 49% |
| routes/patients.js | 1645 | 49% |
| middleware/subdomain.js | 283 | 51% |
| routes/hospitals.js | 336 | 52% |
| routes/branches.js | 231 | 53% |
| routes/diagnosticsReceipts.js | 791 | 55% |
| utils/hydrateDiagnosticParameters.js | 672 | 55% |
| routes/staff.js | 455 | 59% |
| utils/whatsappCloud.js | 584 | 60% |
| utils/fileMerger.js | 201 | 61% |
| routes/dischargeSummary.js | 370 | 62% |
| routes/certificates.js | 254 | 64% |
| utils/docmyndAgentActions.js | 1970 | 65% |
| services/pharmacyInvoiceAiService.js | 359 | 65% |
| routes/ipAdmissions.js | 1006 | 66% |
| routes/pharmacyReceipts.js | 261 | 67% |
| routes/advanceReceipts.js | 209 | 68% |
| routes/dischargeAi.js | 1481 | 69% |
| routes/dischargeDraft.js | 679 | 69% |
| services/databaseProvisioner.js | 292 | 70% |
| routes/ipdAi.js | 1181 | 71% |
| routes/opdAi.js | 869 | 73% |
| utils/docmyndPrescriptionHelpers.js | 847 | 73% |
| utils/insuranceCalculation.js | 607 | 76% |
| utils/docmyndAgent.js | 656 | 77% |
| utils/tenantDb.js | 340 | 77% |
| utils/admitPatient.js | 638 | 78% |
| services/dashboardStats.js | 653 | 80% |
| utils/patientFields.js | 323 | 87% |
| utils/branchScope.js | 332 | 88% |
| utils/activityDiff.js | 235 | 94% |
| utils/tenantModels.js | 451 | 95% |
| middleware/activityLogger.js | 332 | 97% |
| services/dailyDigestService.js | 265 | 100% |

## Files never loaded

- middleware/masterData.js
- models/Patient.js
- services/masterLabCatalogValidator.js
- utils/clinicalNoteMatcher.js
- utils/dbHealth.js
