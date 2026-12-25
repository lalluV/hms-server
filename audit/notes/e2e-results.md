# Browser end-to-end results (local lv-clinic-2919, synthetic data, 2026-12-20)

| Step | Role | Result | Issue |
|---|---|---|---|
| Sign in on subdomain | all | Pass | - |
| Register OP patient, UMR assigned | Receptionist | Pass | - |
| Dashboard shows revenue and net surplus to front desk | Receptionist | Fail | B5-003 (role checks) |
| Consultation bill, ₹100 discount on ₹0 | Receptionist | Fail: accepted, receipt shows Discount ₹-100, Paid | E2E-001 |
| New appointment form pre-fills patient name with staff's own name | Receptionist | Fail | E2E-002 |
| Submit stays disabled until Notes filled, though not marked required | Receptionist | Fail | E2E-003 |
| Confirm appointment dated 05/01/2027 | Receptionist | Fail: becomes 01/05/2027 | F9a-001 confirmed in browser |
| Register from appointment: Female shows as Male | Receptionist | Fail | E2E-004 |
| Check-in fee for doctor with no fee | Receptionist | Fail: ₹500 (OP billing shows ₹0) | F9a-004 confirmed in browser |
| Record penicillin allergy | Doctor | Pass | - |
| Add Augmentin to penicillin-allergic patient | Doctor | Fail: no warning | E2E-005 (see F1-006, F4-025) |
| Type dose 1/4 | Doctor | Fail: becomes 14 tablets, qty 70, saved | F9c-001 confirmed in browser |
| Printed prescription | Doctor | Fail: no allergy printed | F8a-001 confirmed in browser |
| Sell 1 unit with batches of 20 and 500 | Pharmacist | Fail: 19 left, the 500-unit batch deleted | B2-028 confirmed in browser |
| Public self-registration with age 1.5 | Public | Fail: stored as 15 | F9b-002 confirmed in browser |
| "Adult normal" button fills vitals nobody measured (BP, pulse, temp, SpO2, RR) | Doctor | Fail | E2E-006 |
| Emergency assessment and admit to bed 1 | Doctor | Pass; the 14-tablet Augmentin order carried into the inpatient chart despite penicillin allergy | F9c-001, E2E-005 |
| Discharge summary autofill with AI unavailable | Doctor | Pass: shows an error message | - |
| Discharge from summary screen | Doctor | Fail: bill set to 0, payment not_applicable; bed freed | F2-017 confirmed in browser |
| Lab sale, payment and receipt | Lab technician | Pass for a patient with a doctor; button stayed disabled for one without | E2E-010 (cause not confirmed) |
| Enter creatinine 1.105 against range 0.7-1.3 | Lab technician | Fail: flagged Abnormal | E2E-008 |
| Save BP 80/120, temperature 986, SpO2 150 | Nurse | Fail: accepted | E2E-009 |
| Shifts page first load | Admin | Fail: server errors from repeated setup calls | E2E-007 |
| Referral Management menu | Admin | Fail: blank page | E2E-011 |

## Screens that loaded (smoke check only: content shown, forms not all submitted)

| Role | Screens |
|---|---|
| Admin | patients, staff, employees, departments, leaves, shifts, user management, stamps, daily digest, settings |
| Doctor | home, patients, patient records, consultations, services, profile, department reports |
| Nurse | dashboard, OPD queue, profile, patient records, consultations, services |
| Accountant | expenses, three tax reports, four insurance screens, referral dashboard, settings |
| HR Manager | home, staff, employees, add employee, departments, leaves, shifts, user management, settings |
| Lab technician | home, lab sale, sale history, inventory, settings |
| Radiology technician | home, radiology sale, history, inventory, settings |
| Phlebotomist | home, lab sale, radiology sale, history, settings |
| Pharmacist | home, sale, sale return, internal transfer, purchase, purchase return, both histories, inventory, adjustments, settings |

## Second pass (same day, temporary database, outside services faked)

WhatsApp, AI and file storage were faked (audit/e2e/mocks.js) and Firebase was replaced in the browser (audit/e2e/webmock), so nothing left the machine. AI answers were placeholders, so AI accuracy is not assessed.

| Area | Result |
|---|---|
| SuperAdmin, MO, PRO, IT Support screens | Load |
| Insurance company, department, shift, stamp upload, leave date check, expense, service, employee with photo | Saved or correctly refused; see E2E-019, E2E-023, E2E-025, E2E-030 |
| Master-list-free medicine | Fail (E2E-012) |
| Pharmacy purchase, sale, internal transfer, adjustment, purchase return | Work; see E2E-014, 015, 018, 020, 021 |
| Pharmacy sale return twice | Fail (E2E-013) |
| GST sale report | Fail (E2E-024) |
| Lab result, scan upload, WhatsApp send | Work; see E2E-017 |
| Attendance and holidays (fake Firebase) | Save; see E2E-022 |
| Admission, insulin chart, outside report upload, discharge | Work; see E2E-026, 027, 028 |
| Mobile 375 px, 15 screens | No horizontal overflow; menu button covers headings |
| Dark mode | Not supported; see E2E-029 |

## Third pass (same setup)

| Area | Result |
|---|---|
| Insured registration, OP bill, interim bill, 20% co-pay maths | Works; see E2E-035, E2E-036 |
| Insured admission | Fail (E2E-031) |
| Lab stock item, lab purchase, expired batch refused | Works; see E2E-039 |
| Lab purchase return twice | Fail (E2E-032) |
| Lab sale return, then the same invoice again | Returned invoice is no longer listed |
| Lab package create and bill | Works; see E2E-038 |
| Referral assign and payout | Works; see E2E-037 |
| Consent form generate | Works; see E2E-034 |
| Signed consent upload | Fail (E2E-033) |
| Help desk chat (fake AI), prescription send (fake WhatsApp) | Works |
| Print buttons | Previews render; the test browser blocks the print dialog |

## Still not tested

- Insured inpatient interim bill and discharge: blocked because admission dropped the insurance. No claim submission or settlement screen was found in the Insurance menu.
- Voice dictation and ambient listening: the test browser blocks the microphone.
- Printed paper output.
- Real WhatsApp, AI, storage and Firebase behaviour.
- Coverage is by feature, not every field, role and screen combination.

