# F6 summary: pharmacy sales, purchases, stock and reports

## Coverage
- 61 of 61 batch files recorded in reviewed-F6.tsv. 60 read in full, 1 CSS file skimmed. No lines remain unread.
- 31 findings: 2 P0, 22 P1, 6 P2, 1 P3. 8 verified by running code, 20 confirmed by reading both sides, 3 potential (F6-003, F6-012, F6-017).
- Test file: audit/tests/F6-pharmacy.test.js, 11 tests, all fail on current code for the expected reason. They run the real function text from the React files with network and state setters stubbed. F6-001 repeats the batch mapping of Checkout.jsx:494-502 by hand. F6-029 uses the loopback test server.

## How it works
- Stock is an array of batches on each inventory item. Quantity is in loose units; MRP and purchase price are per pack.
- The browser picks batches, works out prices and GST, saves the receipt, and sends back the whole batches array. The server stores what it is given.
- Sale: CreatePharmacySale -> Checkout -> updateInventory (not awaited) and createSaleDoc.
- Purchase: form or AI scan -> cart -> receipt -> one stock update per line.
- Adjustments, transfers, indents and returns follow the same read, change, overwrite pattern.

## B2-028 verdict
Not disproved. Confirmed from the frontend by running the real updateInventory code.
- Stock EARLY 50, LATE 200, OLD (expired) 7. After selling 5 the browser sends only EARLY 45, so 207 units disappear.
- CreatePharmacySale.jsx:164-188 returns only the batches it touched; 428-441 sends that as the full list. Indents use the same path.
- If the stock read fails, it sends an empty list.
- No loss when the medicine has a single valid batch and no expired ones.

## Checked and found correct
- The sale screen excludes expired batches and uses the earliest expiry first (its stock update then loses the others, B2-028).
- Unit price is MRP / pack size for manually entered purchases.
- Manual purchase maths for tax exclusive and inclusive bills is right in ItemDetailsForm; the report is what goes wrong (F6-028).
- Purchase history today, week and month filters use full local days.
- Vendor routes are limited to the hospital.

## Clusters
- AI invoice scan (F6-001, 002, 003, 025, 028): switch it off until prices, expiry and tax are fixed and each line must be confirmed.
- GST (F6-007, 008, 027, 028, 030): no pharmacy GST figure should be used for filing.
- After a sale (F6-005, 006, 012, 020): no bill on screen, discount missing from print, false errors.
- Cart and stock (F6-016, 017, 018, 019, 023): move stock changes to one server operation per sale.
- Purchases (F6-004, 010, 011, 024, 026).

## Smaller points, not raised as findings
- AI purchase lines store amount without GST, while manual exclusive lines include it, so purchase totals are not comparable.
- Returned stock is lost without a message if its batch is no longer in inventory.
- Round-off in the purchase form rejects negative values and is never worked out automatically.
- Purchase form dates use UTC, so before 05:30 IST today shows as yesterday.
- Sale history says it searches by patient name; the server does not search that field.
- Vendor form returns without a message when a required field is missing.

## Dead code
- Pages/Pharmacy/TaxReports: all four components are imported only by each other. They also multiply the first line by the number of lines. Delete them.
- localStorage keys pharmacyReceipts and IndentStore: leftovers that hold patient details and cause F6-012 and F6-020.

## Not tested
- No browser session: printing, dialogs, double clicks and slow networks were judged from code.
- No real AI scan was run, so how often the scanner misreads a bill is unknown.
- Existing production data was not checked. Stock already reduced by B2-028, and AI batches saved with per-tablet MRP, need a data check before any fix goes live.

## Questions for the pharmacist or clinician
1. How should expired stock be written off, and who approves it?
2. May one indent be part dispensed and stay open?
3. Are loose tablets always sold at MRP / pack size, and how is it rounded?
4. Should a near-expiry batch be blocked, or only warned about?
5. Who must confirm an AI-read batch, expiry and MRP before stock is added?
