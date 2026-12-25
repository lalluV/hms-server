# B2 summary - backend finance

All 46 batch files were read in full (see reviewed-B2.tsv). Tests: `audit/tests/B2-finance.test.js` (32 tests: 3 pass, 29 fail by design, each failure shows a defect) and `audit/tests/B2-stockwipe.test.js` (2 fail by design).

## How it works
- Receipts, stock, advances and expenses are plain CRUD routes that store `req.body`. Totals, receipt ids, stock deduction and returns are computed in the browser.
- Stock is a Mixed `batches` array, always replaced whole. There is no stock ledger and no transaction in the batch.
- Commissions are recalculated from all bills on each request and never stored.
- The digest reuses the dashboard "today" calculation, so both share the same errors.
- Insurance is calculated by `utils/insuranceCalculation.js`, called from `routes/patients.js`. Discharge has its own browser copy.

## Verified working
- List reads of all six finance endpoints tested are tenant scoped in the shared DB (B saw none of A's rows).
- IST day boundary in `dashboardStats`: 23:59 IST and 00:15 IST bills fall on the right days. Pharmacy net of returns (800) and expenses (50) matched hand totals.
- Insurance with deductible, percentage cover and percentage co-pay: cover 640, payable 424, matched by hand.
- Paged lab inventory list returns 200.
- Commission threshold change is limited to SuperAdmin, Admin and Accountant (read, not executed).

## Role probe follow-up
- `/api/pharmacy-receipts/:id` 500s: `findById*` is given an object instead of an id (B2-008). PUT fails the same way with 400.
- `/date-range` is shadowed on pharmacy-receipts, indent-store, advance-receipts, holidays and shifts; `/low-stock` on pharmacy (B2-010).
- Frontend: wrappers exist, but no screen calls them. The date-range wrappers use the list endpoint. No live screen breaks. The practical gap is that a pharmacy bill or advance cannot be corrected.

## Not tested or limited
- Frontend callers were read only where needed to trace an API; B2-029, B2-030 and B2-031 were not run in a browser.
- Production server timezone is unknown (B2-019).
- Real WhatsApp, AI invoice scan and `/process-invoice` were not run. `/process-invoice` sends a local file path to the AI provider, so it cannot work as written; no caller was checked.
- Purchase stock updates and lab stock were read, not executed. Stock without a batch number is dropped by the schema, but the purchase form requires a batch number.
- No load test of commissions or dashboard on large data.

## Dead or orphan code
- Filters on fields that are not in the schemas: pharmacy `category`/`status`, insurance company `type`, holiday `type`/`date`/`id`, indent `status`/`department`, shift `staffId`/`type`/`date`, lab inventory `stock`/`status`, vendor `type`.
- Holiday GET/PUT/DELETE by id query a missing `id` field; no screen calls them.
- `PatientCommissionLink` has no reader in the batch.

## Questions for the owner or clinicians
1. Is the transfer day meant to be charged in both wards? (B2-015)
2. Should "Gross collections" mean billed or received? It includes unpaid and ward charges now.
3. Should trials stop at expiry? (B2-020)
4. Who may edit or void a paid bill, approve leave and see revenue?
5. Should the dashboard follow the selected branch?
6. Pharmacy stock needs a physical count before correction: past sales have probably removed untouched batches (B2-028).
