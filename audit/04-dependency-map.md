# Dependency map

Built from `server.js` mounts and the imports in each route file. Frontend callers for each endpoint are in `05-api-connection-matrix.csv`.

| API path | Route file | Models used | Services and helpers |
|---|---|---|---|
| /api/pharmacy | routes/pharmacy.js | PharmacyInventory | services/pharmacyInvoiceAiService, utils/applyTenantEntitlements, utils/branchScope |
| /api/auth | routes/auth.js | Staff | services/entitlementsService, utils/auditLog, utils/branchScope, utils/jwt, utils/tenantRouter |
| /api/admin/auth | routes/adminAuth.js | - | utils/jwt |
| /api/patients | routes/patients.js | Action, AdvanceReceipt, Consultation, DiagnosticsReceipt, IPAdmission, InsuranceCompany, InsuranceExclusion, InsuranceSettings, InsuranceTariff, Patient, PharmacyReceipt, Prescription | utils/admitPatient, utils/applyTenantEntitlements, utils/clinicalMode, utils/clinicalStaffRoles, utils/doctorMemory, utils/doctorPatientAccess, utils/insuranceCalculation, utils/localDate, utils/patientFields, utils/publicOpRegistration, utils/syncHospitalIds, utils/tenantRouter, utils/visitReceiptScope |
| /api/prescriptions | routes/prescriptions.js | DischargeSummary, IPAdmission, Patient, Prescription, Staff, Stamp | utils/applyTenantEntitlements, utils/branchScope, utils/clinicalMode, utils/doctorPatientAccess, utils/localDate, utils/patientFields, utils/prescriptionToken, utils/publicLinks, utils/syncHospitalIds, utils/tenantRouter, utils/whatsappCloud |
| /api/ip-admissions | routes/ipAdmissions.js | DischargeSummary, IPAdmission, Patient, Ward | utils/admitPatient, utils/applyTenantEntitlements, utils/bedAllocation, utils/branchScope, utils/clinicalMode, utils/doctorPatientAccess, utils/localDate, utils/patientFields, utils/syncHospitalIds |
| /api/appointments | routes/appointments.js | Appointment | utils/applyTenantEntitlements, utils/branchScope, utils/localDate, utils/whatsappCloud |
| /api/staff | routes/staff.js | Staff | utils/applyTenantEntitlements, utils/auditLog, utils/branchScope |
| /api/branches | routes/branches.js | Staff | utils/applyTenantEntitlements, utils/auditLog, utils/branchScope |
| /api/diagnostics | routes/diagnostics.js | Diagnostic, Parameter | utils/applyTenantEntitlements, utils/hydrateDiagnosticParameters, utils/meilisearch, utils/reportDepartments |
| /api/expenses | routes/expenses.js | Expense | utils/applyTenantEntitlements, utils/branchScope |
| /api/adjustments | routes/adjustments.js | Adjustment | utils/applyTenantEntitlements |
| /api/leaves | routes/leaves.js | Leave, Staff | utils/applyTenantEntitlements, utils/enrichLeave |
| /api/holidays | routes/holidays.js | Holiday | utils/applyTenantEntitlements |
| /api/wards | routes/wards.js | Ward | utils/applyTenantEntitlements, utils/branchScope |
| /api/departments | routes/departments.js | Department | utils/applyTenantEntitlements |
| /api/shifts | routes/shifts.js | Shift | utils/applyTenantEntitlements |
| /api/nurse-desc | routes/nurseDesc.js | NurseDesc | utils/applyTenantEntitlements |
| /api/consultations | routes/consultations.js | Consultation | utils/applyTenantEntitlements |
| /api/actions | routes/actions.js | Action, Patient | utils/applyTenantEntitlements |
| /api/advance-receipts | routes/advanceReceipts.js | AdvanceReceipt | utils/applyTenantEntitlements, utils/branchScope, utils/clinicalMode |
| /api/parameters | routes/parameterRoutes.js | Diagnostic, Parameter | utils/applyTenantEntitlements, utils/hydrateDiagnosticParameters, utils/meilisearch |
| /api/vendors | routes/vendorRoutes.js | Vendor | utils/applyTenantEntitlements |
| /api/insurance-cases | routes/insuranceCases.js | IPAdmission, Patient, Prescription | utils/applyTenantEntitlements |
| /api/insurance-companies | routes/insuranceRoutes.js | InsuranceCompany | utils/applyTenantEntitlements |
| /api/insurance-tariffs | routes/insuranceTariffs.js | InsuranceTariff | utils/applyTenantEntitlements |
| /api/insurance-exclusions | routes/insuranceExclusions.js | InsuranceExclusion | utils/applyTenantEntitlements |
| /api/insurance-settings | routes/insuranceSettings.js | InsuranceSettings | utils/applyTenantEntitlements |
| /api/lab-inventory | routes/labInventoryRoutes.js | LabInventory | utils/applyTenantEntitlements, utils/branchScope |
| /api/indent-store | routes/indentStoreRoutes.js | IndentStore | utils/applyTenantEntitlements |
| /api/pharmacy-receipts | routes/pharmacyReceipts.js | PharmacyReceipt | utils/applyTenantEntitlements, utils/branchScope, utils/clinicalMode |
| /api/diagnostics-receipts | routes/diagnosticsReceipts.js | DiagnosticsReceipt, Parameter, Patient, Staff, Stamp | utils/applyTenantEntitlements, utils/branchScope, utils/clinicalMode, utils/hydrateDiagnosticParameters, utils/labReportToken, utils/publicLinks, utils/reportDepartments, utils/tenantRouter, utils/whatsappCloud |
| /api/discharge-summary | routes/dischargeSummary.js | - | utils/aiCompletionWithFallback, utils/applyTenantEntitlements |
| /api/discharge-draft | routes/dischargeDraft.js | DischargeSummary, IPAdmission, Patient | utils/applyTenantEntitlements, utils/dischargeSummaryToken, utils/publicLinks, utils/summaryAdmission, utils/tenantRouter, utils/whatsappCloud |
| /api/opd-ai | routes/opdAi.js | - | utils/aiCompletionWithFallback, utils/applyTenantEntitlements, utils/ipdAi |
| /api/ipd-ai | routes/ipdAi.js | - | utils/aiCompletionWithFallback, utils/applyTenantEntitlements |
| /api/era-ai | routes/ipdAi.js | - | utils/aiCompletionWithFallback, utils/applyTenantEntitlements |
| /api/discharge-ai | routes/dischargeAi.js | - | utils/aiCompletionWithFallback, utils/applyTenantEntitlements, utils/visitReceiptScope |
| /api/gemini-live | routes/geminiLive.js | - | utils/applyTenantEntitlements |
| /api/docmynd-agent | routes/docmyndAgent.js | - | utils/applyTenantEntitlements, utils/docmyndAgent, utils/docmyndAgentTools |
| /api/consents | routes/consentRoutes.js | Consent | utils/applyTenantEntitlements |
| /api/consent-templates | routes/consentTemplateRoutes.js | ConsentTemplate | utils/applyTenantEntitlements |
| /api/clinical-order-packages | routes/clinicalOrderPackageRoutes.js | ClinicalOrderPackage | utils/applyTenantEntitlements |
| /api/doctor-memory | routes/doctorMemory.js | - | utils/applyTenantEntitlements, utils/doctorMemory, utils/doctorPatientAccess |
| /api/stamps | routes/stamps.js | Stamp | utils/applyTenantEntitlements |
| /api/upload | routes/upload.js | - | services/labReportScanService, utils/applyTenantEntitlements, utils/fileMerger |
| /api/diagnostics-users | routes/diagnosticsUsers.js | DiagnosticsUser | utils/jwt |
| /api/dashboard | routes/dashboard.js | - | services/dailyDigestService, services/dashboardStats, services/digestScheduler, utils/applyTenantEntitlements |
| /api/certificates | routes/certificates.js | - | services/certificateService, utils/applyTenantEntitlements |
| /api/activity-logs | routes/activityLogs.js | ActivityLog | utils/applyTenantEntitlements |
| /api/commissions | routes/commissions.js | Action, AdvanceReceipt, Consultation, DiagnosticsReceipt, IPAdmission, Patient, PharmacyReceipt, Prescription | utils/applyTenantEntitlements |
| /api/hospitals | routes/hospitals.js | - | services/databaseProvisioner, services/tenancyMigrationService, utils/tenantDb, utils/tenantRouter |
| /api/master-medicines | routes/masterMedicines.js | - | utils/meilisearch |
| /api/master-parameters | routes/masterParameters.js | - | utils/meilisearch |
| /api/master-diagnostics | routes/masterDiagnostics.js | - | utils/meilisearch |
| /api/master-lab-items | routes/masterLabItems.js | - | utils/meilisearch |
| /api | routes/upload.js | - | services/labReportScanService, utils/applyTenantEntitlements, utils/fileMerger |
