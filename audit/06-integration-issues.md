# Frontend to backend integration issues

Source: `05-api-connection-matrix.csv`, built from the syntax tree of `hms/src` and the live route table of `hms-server`. URL and method were matched for every call. Request and response shapes were checked by reviewers or tests only where a finding says so. Wrapper functions and URLs built at run time can make a used call look unused.

- Frontend calls found: 373
- Calls with no matching backend route: 30
- Backend routes with no caller found in `hms`: 122 (some serve the `hms-admin` app, the patient app or public links)

## Confirmed mismatches

| ID | Severity | Status | Problem |
|---|---|---|---|
| X-002 | P2 | verified-broken | Actions, holidays, nurse descriptions and advance receipts cannot be opened, edited or deleted by id |
| X-003 | P2 | source-confirmed | Removing an employee from a shift always fails |
| B2-008 | P2 | verified-broken | GET, PUT and DELETE /pharmacy-receipts/:id always fail |
| B2-010 | P3 | verified-broken | Date-range and low-stock routes are shadowed by /:id |
| B2-011 | P3 | verified-broken | Status and quantity updates return 200 but save nothing |
| F7-003 | P1 | verified-broken | Editing any expense from the list always fails |
| B1-001 | P1 | verified-broken | Tenant Patient schema has no outsideReports field, so saved outside reports are silently dropped |
| F6-021 | P1 | source-confirmed | Stock page search shows every medicine as zero stock |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale |
| B4-028 | P1 | verified-broken | A signed discharge summary cannot be sent on WhatsApp |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill |
| F3-011 | P1 | verified-broken | Every OPD save drops generic name, route and special notes, resets quantity, and strips codes from tests |
| F4-001 | P1 | source-confirmed | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run |

## Frontend calls with no matching backend route

`Users` is how many other files mention the function. 0 means likely dead code; `?` means it could not be traced.

| Call | Where | Function | Users |
|---|---|---|---|
| POST /api:endpoint | src/Pages/Settings/Settings.jsx:306 | uploadFile | 0 |
| PUT /api/actions/:id/status/:id | src/services/mongoActionService.js:45 | mongoUpdateActionStatus | 0 |
| PUT /api/advance-receipts/:id/status/:id | src/services/mongoAdvanceReceiptService.js:51 | mongoUpdateAdvanceReceiptStatus | 0 |
| GET /api/attendance | src/services/mongoAttendanceService.js:13 | mongoGetAttendance | 0 |
| GET /api/attendance/:id | src/services/mongoAttendanceService.js:17 | mongoGetAttendanceById | 0 |
| POST /api/attendance | src/services/mongoAttendanceService.js:21 | mongoCreateAttendance | 0 |
| PUT /api/attendance/:id | src/services/mongoAttendanceService.js:25 | mongoUpdateAttendance | 0 |
| DELETE /api/attendance/:id | src/services/mongoAttendanceService.js:29 | mongoDeleteAttendance | 0 |
| GET /api/attendance/staff/:staffId | src/services/mongoAttendanceService.js:33 | mongoGetAttendanceByStaff | 0 |
| GET /api/attendance/date/:date | src/services/mongoAttendanceService.js:37 | mongoGetAttendanceByDate | 0 |
| GET /api/attendance | src/services/mongoAttendanceService.js:41 | mongoGetAttendanceByDateRange | 0 |
| GET /api/attendance/status/:status | src/services/mongoAttendanceService.js:45 | mongoGetAttendanceByStatus | 0 |
| GET /api/attendance/staff/:staffId/date/:date | src/services/mongoAttendanceService.js:49 | mongoGetAttendanceByStaffAndDate | 0 |
| GET /api/attendance | src/services/mongoAttendanceService.js:59 | mongoGetAttendanceByStaffAndDateRange | 0 |
| PUT /api/consultations/:id/status/:id | src/services/mongoConsultationService.js:52 | mongoUpdateConsultationStatus | 0 |
| PUT /api/departments/:id/status/:id | src/services/mongoDepartmentService.js:45 | mongoUpdateDepartmentStatus | 0 |
| GET /api/diagnostics/status/:status | src/services/mongoDiagnosticService.js:63 | mongoGetDiagnosticsByStatus | 0 |
| GET /api/upload/extract-text | src/services/mongoDiagnosticsReceiptsService.js:106 | mongoGetDiagnosticsReceiptsWithPagination | 1 |
| POST /api/upload/:path | src/services/mongoDiagnosticsReceiptsService.js:200 | postUploadForm | 0 |
| PUT /api/leaves/:id/status/:id | src/services/mongoLeaveService.js:45 | mongoUpdateLeaveStatus | 0 |
| GET /api/nurse-desc/ward/:wardId | src/services/mongoNurseDescService.js:33 | mongoGetNurseDescsByWard | 0 |
| GET /api/nurse-desc/shift/:shiftId | src/services/mongoNurseDescService.js:37 | mongoGetNurseDescsByShift | 0 |
| GET /api/nurse-desc/status/:status | src/services/mongoNurseDescService.js:45 | mongoGetNurseDescsByStatus | 0 |
| PUT /api/patients/:patientId/medical-history/:historyId/:id | src/services/mongoPatientService.js:46 | mongoUpdateMedicalHistory | 0 |
| PUT /api/pharmacy-receipts/:id/status/:id | src/services/mongoPharmacyReceiptService.js:57 | mongoUpdatePharmacyReceiptStatus | 0 |
| GET /api/prescriptions/doctor/:doctorId | src/services/mongoPrescriptionService.js:53 | mongoGetPrescriptionsByDoctor | 0 |
| GET /api/prescriptions/status/:status | src/services/mongoPrescriptionService.js:57 | mongoGetPrescriptionsByStatus | 0 |
| DELETE /api/shifts/:shiftId/remove-employee/:employeeId/:id | src/services/mongoShiftService.js:63 | mongoRemoveEmployeeFromShift | 1 |
| PUT /api/staff/:id/status/:id | src/services/mongoStaffService.js:64 | mongoUpdateStaffStatus | 0 |
| PUT /api/wards/:id/status/:id | src/services/mongoWardService.js:45 | mongoUpdateWardStatus | 0 |

Three rows are limits of the static match, not confirmed faults: the uploads in `Settings.jsx` and `mongoDiagnosticsReceiptsService.js:200` build their URL at run time, and `mongoDiagnosticsReceiptsService.js:106` resolves to the wrong constant.

## Backend routes with no caller found in hms, by module

| Module | Routes |
|---|---|
| diagnostics-users | 10 |
| upload | 7 |
| certificates | 7 |
| hospitals | 7 |
| master-medicines | 6 |
| master-parameters | 6 |
| master-diagnostics | 6 |
| master-lab-items | 6 |
| shifts | 4 |
| diagnostics-receipts | 4 |
| pharmacy | 3 |
| admin | 3 |
| nurse-desc | 3 |
| actions | 3 |
| lab-inventory | 3 |
| indent-store | 3 |
| patients | 2 |
| departments | 2 |
| vendors | 2 |
| insurance-companies | 2 |
| pharmacy-receipts | 2 |
| era-ai | 2 |
| consent-templates | 2 |
| auth | 1 |
| staff | 1 |
| branches | 1 |
| holidays | 1 |
| consultations | 1 |
| advance-receipts | 1 |
| parameters | 1 |
| insurance-tariffs | 1 |
| insurance-exclusions | 1 |
| consents | 1 |
| stamps | 1 |
| commissions | 1 |
| signature | 1 |
| photo | 1 |
| hospital-logo | 1 |
| stamp | 1 |
| upload-report | 1 |
| report | 1 |
| outside-report | 1 |
| extract-impression-from-file | 1 |
| extract-outside-reports-from-file | 1 |
| extract-impression | 1 |
| scan-lab-report | 1 |
| extract-text | 1 |
| extract-report-text | 1 |
| delete-file | 1 |
| upload-single | 1 |
