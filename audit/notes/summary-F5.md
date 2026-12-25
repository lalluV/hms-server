# F5 laboratory review summary

Capped run. 24 of 34 files read in full, 1 in part. Source review plus 2 tests; no browser run.

## Most important
- F5-002 (P0, source-confirmed): saving one package test writes back old results of the other tests.
- F5-009 (P0, verified by test): an abnormal result prints as normal straight after entry and save.
- F5-001 (P1, verified by test): one entered value marks the test and bill completed.
- F5-023 (P1): critical limits are collected but never used.
- F5-004, 005, 006 (P1): wrong range for children, date and signatory on printed reports.
- F5-010, 011, 012, 013 (P1): radiology reports: wrong study text, deleted PDF, blank report, package gap.
- F5-017, 018 (P1): returns over-refund discounted bills and can erase new results.
- F5-024, 025, 026 (P1): ranges silently dropped, test codes change on edit, lab stock cannot be edited.

## Totals
28 findings, F5-001 to F5-028. F5-008 and F5-028 are potential.

## Tests
`audit/tests/F5-lab.test.js`: 2 tests, both fail on purpose and show F5-001 and F5-009. F5-002 has no test.

## Not read
In `hms/src/Pages/Lab/`:
- SaleBills/AddLabInventory.jsx lines 1-184 and 216-391
- SaleBills/LabIndentPage.jsx, LabPurchaseBill.jsx, LabPurchaseBillHistory.jsx, LabPurchaseReturn.jsx
- LabIndentsList.jsx
- LabPurchaseBills/LabPurchaseBillReceipt.jsx, LabPurchaseReturnReceipt.jsx
- TableComponents/TableComponent.css, TableComponentDiagnostics.jsx

Some long style strings were cut while reading LabSaleBillHistory, AddTestInventory, LabInventory and LabInventoryItem.
