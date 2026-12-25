# F7 summary: staff, HR, expenses, commission, services, nurse desk, wards

Coverage: 92-file batch, see reviewed-F7.tsv. All files read in full except Expenses.css (skimmed).
23 findings: 0 P0, 7 P1, 10 P2, 6 P3. F7-001 and F7-003 were executed (audit/tests/F7-money.test.js); the rest come from reading source.

## How it works
- Commission: worked out from visits and receipts on every GET; nothing is stored. "Paid" lives in the browser only.
- Expenses: simple CRUD. GST reports read diagnostics receipts page by page.
- Nurse desk: choose a patient, then bill consultation or service, or send a pharmacy or lab indent.
- Wards: CRUD with beds inside the ward. Occupancy is set by admission, transfer and discharge.
- HR: staff, departments, leave and shifts use the API. Holidays and attendance still use Firebase.
- There is no salary or payroll calculation anywhere in this batch, so salary maths could not be checked.

## Looks correct (source read, not executed)
- Ward form blocks renaming or removing occupied beds and duplicate bed names. The ward delete dialog blocks occupied wards. The server does neither (B1-005, B1-006).
- Role changes and password resets are checked on the server as well as in the UI.
- Passwords are never returned or stored in plain text.
- Leave day count is inclusive and is recalculated on the server.
- Service prices are copied onto the bill, so later price edits do not change past bills.
- CreateService clears its cart when the patient changes; the nurse desk tabs do not.

## Already reported by others, not repeated
B2-016 double discount, B2-017 refunds, B2-018 PRO bonus, B2-032 commissions not stored, B1-029 and X-002 service edit 404, X-003 shift removal, B2-021 self-approved leave, B1-005/006 wards, B1-037 doctor fees, B5-003 no role checks.

## Not tested or out of reach
- Nothing was run in a browser. The wrong-patient cart (F7-002) deserves a manual check.
- Firebase was not contacted, so whether its rules still allow writes is unknown.
- Medication administration, vitals entry and insulin charting screens are not in this batch; only the nurse home and tab shells are.

## Dead or orphan code
- Shifts/: AddEmployeeToShift.jsx, ExpandEmpList.jsx, DropHere.jsx, addEmployeesChangedShift.js are not imported. StaffHome.jsx is imported by App.jsx.
- NurseDesc/ActionReceiptDialog.jsx and LabIndentReceiptDialog.jsx are 2-line re-exports.
- /staff/attendance and /staff/holidays are hidden from the menu but still routed.
- Commission /summary on the server handles dates correctly but the UI does not use it.

## Questions for the hospital
1. Should a nurse be able to send an indent without confirming patient name and UMR at the final step?
2. Who may change commission rates, service prices and ward charges?
3. Is commission due on unpaid bills, and on advances before the final bill?
4. Should attendance and holidays be finished or removed?
