# Financial integrity audit

167 issues: P0 7, P1 71, P2 76, P3 13.

### B2-028 (P0, verified-broken): Every pharmacy sale deletes all other batches of the medicine from stock

- Where: hms/src/Pages/Pharmacy/Sale/CreatePharmacySale.jsx:164-189,428-441 hms-server/routes/pharmacy.js:366
- What happens: selectBatchesForSale returns only the batches consumed by the sale: it breaks at the first batch that is large enough, and drops expired batches. The caller PUTs that list as the complete batches array. fetchProductBatches also returns [] when the GET fails, which makes the PUT erase all stock.
- Patient or money impact: Medicine shown out of stock while on the shelf; batch recall and expiry trace lost; Inventory value lost from the books on ordinary sales
- Fix: Deduct on the server per batch with an atomic conditional update; until then merge untouched batches back and abort if the read fails

### B3-012 (P0, verified-broken): Agent substitutes the first pharmacy item containing the drug name, changing strength, form or combination

- Where:  utils/docmyndPrescriptionHelpers.js:370-393,458-470; utils/docmyndAgentActions.js:1054-1064
- What happens: Syrup substituted
- Patient or money impact: Wrong form or strength; -
- Fix: Require strength and form match, else ask

### B5-003 (P0, verified-broken): Clinical, billing, stock and patient APIs have no role checks; any staff login can read or change them

- Where: src/helpers/rolePermissions.js config/rolePermissions.js:42; audit/11-role-permission-matrix.csv
- What happens: Of 400 endpoints probed with 14 roles, only staff, branch, activity log, hospital profile, logo, patient delete and commission-rule routes refuse any role. Menus hide screens but the server does not enforce it.
- Patient or money impact: Any staff can read or alter any record in their hospital; Paid bills can be removed by any staff member
- Fix: Define permissions per module and action, add requirePermission to every route, deny by default

### E2E-013 (P0, verified-broken): The same pharmacy sale can be returned and refunded twice

- Where: [] []
- What happens: Sell 1 unit, process its sale return, open the same invoice and return it again.
- Patient or money impact: None direct.; Repeat cash refunds and phantom stock.
- Fix: Track returned quantity per sale line on the server and reject excess.

### E2E-032 (P0, verified-broken): A lab purchase bill can be returned twice, leaving negative stock

- Where: [] []
- What happens: Return a lab purchase bill of 10 units, reopen the same bill and return it again.
- Patient or money impact: None direct.; Vendor credit is claimed twice and stock is false.
- Fix: Track returned quantity per bill line and refuse excess, on the server.

### F6-001 (P0, verified-broken): AI-scanned purchases are later sold at a fraction of MRP (divided by pack size twice)

- Where: hms/src/Pages/Pharmacy/Checkout.jsx:494-502; hms/src/Pages/Pharmacy/Sale/CreatePharmacySale.jsx:131 hms-server/services/pharmacyInvoiceAiService.js:221-222,289-290
- What happens: Manual purchase entry stores unitRate and unitMRP per PACK (ItemDetailsForm labels them Unit and computes the per-piece value by dividing by packSize). The AI scanner returns unitRate and unitMRP already divided by packSize. Checkout copies either value into batch.mrp with pack_size, and the sale screen divides batch.mrp by pack_size again.
- Patient or money impact: None direct; 90% revenue loss on pack-of-10 items, with purchase cost understated the same way
- Fix: Return per-pack unitRate/unitMRP from the scanner and name fields explicitly (mrpPerPack, mrpPerUnit); correct stock already loaded from scans

### F6-002 (P0, verified-broken): AI invoice scan invents expiry date, batch number, MRP and GST when they are unreadable

- Where: hms/src/components/Pharmacy/AiInvoiceScanModal.jsx:433-456; hms/src/Pages/Pharmacy/Purchase/PurchaseBill.jsx:197-215 hms-server/services/pharmacyInvoiceAiService.js:215,219,224,244-250,281
- What happens: A missing or unparseable expiry becomes today + 2 years, a missing batch becomes BAT-nnnn, a missing MRP becomes cost x 1.25, and GST 0% becomes 12%. Nothing marks these as invented. The modal only lets staff tick lines, and scanned lines skip the expiry and batch checks of the manual form.
- Patient or money impact: Expired or short-dated medicine can be dispensed as valid; Wrong MRP and GST
- Fix: Return null plus a needsReview flag; run scanned lines through the same validation as manual lines

| ID | Severity | Status | Issue | Fix |
|---|---|---|---|---|
| B1-030 | P1 | verified-broken | Discharge without billing fields marks the stay settled and resets discount and insurance to zero | Write money fields only when sent; derive paymentStatus from receipts |
| B2-002 | P1 | verified-broken | Concurrent stock changes overwrite each other | Server endpoint that does sale and stock in one transaction with $inc guarded by quantity >= n |
| B2-003 | P1 | verified-broken | Server accepts any bill total, negative amounts, expired or oversold items and negative stock | Recompute totals from items, validate sign, stock, expiry on the server |
| B2-004 | P1 | verified-broken | No duplicate protection on pharmacy bills and advance receipts | Unique index {hospitalId, receiptId}; generate one key per checkout and return the existing bill on repeat |
| B2-005 | P1 | verified-broken | Refunds are not checked against the original bill; pharmacy returns have no link to it | Server return endpoint keyed to the original bill, tracking quantity and amount already returned |
| B2-006 | P1 | verified-broken | Saving results for two tests on one lab bill loses the first result | Per-item endpoint with a positional update, or optimistic version check (409) |
| B2-013 | P1 | verified-broken | With branches, a sale at one branch changes another branch's stock | Use applyBranchFilter for item_code lookups; send _id from the UI |
| B2-014 | P1 | verified-broken | Dashboard and digest lab income ignores discounts and stays positive after a full refund | Use net totals everywhere; label billed and collected separately |
| B2-016 | P1 | verified-broken | Commission subtracts the discount twice | Use totalAmount as the base |
| B2-017 | P1 | verified-broken | Refunded lab bills earn commission twice | Subtract both return types |
| B2-018 | P1 | verified-broken | PRO bonus is paid on every visit instead of once on the excess | Compute once per PRO per month and store it |
| B2-029 | P1 | source-confirmed | Pharmacy return refunds full MRP and ignores the discount given on the sale | Prorate the original discount on the server |
| B2-030 | P1 | source-confirmed | A 100% discount is stored as a full-price paid bill | Use ?? as in consultationReceipts.js:30 |
| B2-031 | P1 | source-confirmed | Sale bill and stock update are separate calls; the stock call is not awaited | One server endpoint with a transaction |
| B3-016 | P1 | source-confirmed | Invoice scan turns 0% GST into 12% and matches items on the first two words | Keep a 0% GST value, and match on item code or the full name, else ask the user |
| E2E-012 | P1 | verified-broken | Adding a medicine that is not in the master list always fails with a server error | Omit medicineId when empty. |
| E2E-024 | P1 | verified-broken | Pharmacy GST report shows zero tax on taxed sales | Compute tax from the saved sale lines, or save the tax fields with the sale. |
| E2E-025 | P1 | verified-broken | A service with a negative rate can be saved and billed | Require rate >= 0 on client and server. |
| E2E-031 | P1 | verified-broken | Admitting an insured patient drops their insurance | Carry the visit insurance into the admission. |
| E2E-035 | P1 | verified-broken | Interim insurance bill shows an already paid amount as still payable | Subtract receipts already paid. |
| F2-004 | P1 | source-confirmed | Signed summary is not frozen: investigations are stripped and rebuilt from live receipts on every view and print | Render stored HTML unchanged once approved. |
| F2-017 | P1 | verified-broken | Discharging from the summary screen sets the bill to zero and blocks the cashier's later bill | Send billing fields only in clinical mode, and give settlement its own endpoint that works after discharge. |
| F4-001 | P1 | source-confirmed | Payment taken at discharge is lost if saving the final receipt fails; the retry path cannot run | Create the final receipt inside the discharge endpoint in one transaction with an idempotency key. |
| F4-002 | P1 | source-confirmed | Overpaid advances are hidden: no refund is shown or recorded at discharge | Show refund due and post a refund receipt with method and approver. |
| F4-003 | P1 | source-confirmed | Partly returned lab bills count the refunded money as still paid | Subtract refundAmount of lab returns from paid. |
| F4-004 | P1 | source-confirmed | Discharge bill ignores failed or unfinished loading and can settle with charges missing | Block actions and print until all queries succeed; compute the bill on the server. |
| F4-005 | P1 | source-confirmed | Discount given on an unpaid IP lab or pharmacy bill is charged back at discharge | Use receipt totalAmount, with discount shown as a line. |
| F4-007 | P1 | source-confirmed | Opening an old final bill recalculates insurance and the balance from today's tariff | Store an immutable bill snapshot at discharge and render it. |
| F5-001 | P1 | verified-broken | Entering one value marks the whole test, and the bill, as completed | Complete only when every required parameter has a value or is marked not done; otherwise in-progress |
| F5-016 | P1 | source-confirmed | Lab receipt shows the price before discount, and returns reprint as a sale invoice | Print stored totals, discount, payment and status; take type from the receipt |
| F5-017 | P1 | source-confirmed | Returning one test from a discounted lab bill refunds its full price | Refund each line's share of the net amount, calculated on the server |
| F5-018 | P1 | source-confirmed | Processing a lab return can erase results entered after the invoice was opened | Server endpoint that marks lines returned inside one transaction with the refund |
| F5-019 | P1 | source-confirmed | A bill can be saved and then reported as failed, leading to a second bill | Remove the localStorage copy; treat follow-up failures as warnings; add an idempotency key |
| F5-026 | P1 | source-confirmed | Lab stock items cannot be edited or deleted | Send the edited fields directly to the server; show errors |
| F6-003 | P1 | potential | AI scan can put stock under a different medicine | Require exact normalised match, otherwise ask; show printed and matched names together |
| F6-004 | P1 | source-confirmed | The next purchase item opens with the previous item's batch number and expiry filled in | Reset to the initial state for each new item |
| F6-005 | P1 | source-confirmed | The pharmacy bill never stays on screen after a sale, and would be blank if it did | setSelectedReceipt(receiptData) and clear the patient only when the bill is closed |
| F6-006 | P1 | source-confirmed | Printed bill and history ignore the discount | Print subtotal, discount and stored totalAmount |
| F6-007 | P1 | verified-broken | GST on sales is worked out on the tax-inclusive price, so tax is overstated | Use one shared inclusive GST helper rounded to paise |
| F6-008 | P1 | source-confirmed | GST rate and HSN are guessed from words in the product name, with 12% as default | Store HSN and dated GST rate per medicine; take purchase rate from the bill |
| F6-009 | P1 | source-confirmed | Insurance sales are stored as UPI payments | Use checkoutData.paymentType in createSaleDoc |
| F6-010 | P1 | source-confirmed | A partial purchase return is not possible | Add a quantity input keyed by itemId and batchNo |
| F6-011 | P1 | source-confirmed | A purchase is shown as complete when stock was not added | Save receipt and stock together on the server |
| F6-012 | P1 | potential | After the sale is saved, a browser storage error tells staff to try again | Remove the cache; never fail a saved sale on a local write |
| F6-016 | P1 | verified-broken | Picking a medicine that is already in the cart dispenses two but bills one | Rebuild batches through updateQuantity for the new total |
| F6-017 | P1 | potential | Slow responses can restore an old cart, including another patient's medicines | Key the component by patient, use functional updates, ignore late replies, commit on blur |
| F6-018 | P1 | source-confirmed | Internal transfer removes stock from different batches than it records, and cannot write off expired stock | Server endpoint that deducts the named batches and writes receipt and expense together; allow expired batches for write-off |
| F6-019 | P1 | source-confirmed | A ward indent is closed even when some medicines were not dispensed | Track fulfilled quantity per line; close only when complete |
| F6-020 | P1 | verified-broken | Dispensing a ward indent ends in an error after the sale is saved | Remove the localStorage block and refetch the indents |
| F6-021 | P1 | source-confirmed | Stock page search shows every medicine as zero stock | Search inventory on the server and page the list |
| F6-022 | P1 | source-confirmed | Medicines added by the hospital, or created by an unmatched AI scan, cannot be found for sale | Merge tenant inventory search results into the picker |
| F6-023 | P1 | source-confirmed | A failed or double-clicked stock adjustment is applied twice, and added stock can have no expiry or price | One server operation with a required batch and an idempotency key; void instead of delete |
| F6-024 | P1 | source-confirmed | Credit purchases are saved as fully paid with nothing due | Derive due from total minus paid; default paid by receipt type |
| F6-027 | P1 | verified-broken | The sale GST report always shows zero tax and zero taxable value | Save taxable, tax and net per line on the server and read those |
| F6-028 | P1 | verified-broken | The purchase GST report overstates tax-inclusive bills and understates AI-scanned bills | Use the base without tax; store one rate per pack; render IGST total |
| F6-030 | P1 | source-confirmed | GST report totals and Excel cover only the 50 rows on screen, miss part of the last day, and leave out sale returns | Server totals and full export; use day start and end; subtract returns |
| F7-001 | P1 | verified-broken | Commissions marked paid turn back to unpaid after a reload | Store settlements on the server keyed by earner + visit/receipt, with amount and user; make commissionId stable |
| F7-003 | P1 | verified-broken | Editing any expense from the list always fails | Keep display text in a separate field such as modifiedByLabel |
| F7-004 | P1 | source-confirmed | Commission reports and PRO progress use the time the page was loaded, not the bill date | Filter on receiptDate |
| F7-005 | P1 | source-confirmed | GST report totals cover only the 50 rows on screen | Compute totals on the server for the full filter; export all rows |
| F7-008 | P1 | source-confirmed | A service bill can be saved while the screen keeps the cart and shows no error, so staff bill again | Do both in one server call with a client-generated id; show errors |
| F8a-009 | P1 | source-confirmed | Billing puts a similar but wrong test or medicine in the cart | Match by id/code; require staff to confirm any substitute |
| F8a-010 | P1 | source-confirmed | Discharge bill ignores insurance exclusions and limits that the server applies | Use the server calculation as the only source at discharge |
| F8b-005 | P1 | source-confirmed | Quantity multiplies IU, mg or ml as if they were packs | Calculate only for tablets, capsules and sachets; ask for quantity otherwise |
| F8b-006 | P1 | source-confirmed | Discharge page reuses cached bills for up to 30 minutes | Use staleTime 0 and refetchOnMount 'always' for billing; block settlement while fetching |
| F9a-002 | P1 | source-confirmed | Check-in billing can charge twice: the bill is saved, then a later failure says 'Payment failed. Please try again' | Convert on the server in one transaction keyed by appointment id; separate 'billed but not linked' from payment failure; stop storing bills in localStorage |
| F9a-004 | P1 | verified-broken | Doctors with no fee, or a fee of 0, are billed at 500 rupees | Use the saved fee including 0; block billing with a clear message when no fee exists |
| F9a-017 | P1 | source-confirmed | Dashboard and digest count discounts and unpaid consultation bills as collections | Use totalAmount for billed revenue; report collections separately from payments |
| F9a-023 | P1 | verified-broken | An expired tariff blocks the renewed tariff, so insurance cover becomes zero | Pick the tariff that matches both company and date, newest first. Reject overlapping dates on save. |
| F9a-024 | P1 | verified-broken | An exclusion for one condition removes the whole service for every patient of that insurer | Compare the condition with the stay diagnosis, or ask staff to confirm per bill. Until then say in the form that the whole service is excluded. |
| F9c-005 | P1 | source-confirmed | Consent forms and bills print the signature of the first active staff member of a role | Print only the recorded signer, else leave a blank line. |
| B1-021 | P2 | source-confirmed | Billed flag is copied by medicine name, so a new line of the same medicine is marked already billed | Match on lineId, falling back to name only when neither has one |
| B1-029 | P2 | source-confirmed | Service bill and price-list edit/delete query a field that does not exist, so they always return 404 | Use _id |
| B2-007 | P2 | verified-broken | receiptId is unique across all shared hospitals | Unique {hospitalId, receiptId}; server counter for numbers |
| B2-008 | P2 | verified-broken | GET, PUT and DELETE /pharmacy-receipts/:id always fail | Use findOne with _id or receiptId plus hospitalId; void instead of delete |
| B2-015 | P2 | verified-broken | The transfer day is charged to both wards | Confirm the rule; end earlier segments the day before |
| B2-023 | P2 | verified-broken | Client can back-date bills | Ignore client timestamps; use a separate audited bill date |
| B2-024 | P2 | verified-broken | Pharmacy stock update accepts a quantity, replies success and stores nothing | Reject unknown fields, and require a batch for a quantity change |
| B2-027 | P2 | verified-broken | Fixed co-pay can make the patient pay more than the bill | Cap co-pay at the covered amount; apply co-pay and exclusions on the fallback |
| B2-032 | P2 | source-confirmed | Commissions are never stored, so history changes and nothing can be settled | Ledger with a snapshot and settlement |
| B2-033 | P2 | source-confirmed | Bills are hard-deleted with no void record | Void with reason and user; log expenses and stock |
| B3-034 | P2 | verified-broken | Agent summary shows bills of another patient with the same name | Match by UMR only |
| B4-022 | P2 | verified-broken | Test prices can be negative and any role can change them | min:0, role check, log price changes |
| E2E-001 | P2 | verified-broken | Discount larger than the bill is accepted and prints a negative discount | Cap discount at the bill amount on client and server. |
| E2E-011 | P2 | verified-broken | Referral Management in the admin menu opens a blank page | Add the route for Admin or remove the menu item. |
| E2E-014 | P2 | verified-broken | Purchase date of today is rejected as future before 05:30 IST | Compare date strings in local time, not UTC midnight. |
| E2E-015 | P2 | verified-broken | Purchase checkout is silently disabled without a vendor address that is not marked required | Mark address required or drop the condition; show why. |
| E2E-016 | P2 | verified-broken | Scanner invents an invoice number and date when AI reads nothing | Leave unknown fields blank. |
| E2E-018 | P2 | verified-broken | Wastage expense is booked at MRP instead of purchase cost | Use purchase price. |
| E2E-019 | P2 | verified-broken | Insurance tariff with end date before start date is saved | Validate the date range. |
| E2E-020 | P2 | verified-broken | New purchase bills are missing from Purchase Return until the page is reloaded | Invalidate the receipts query after saving. |
| E2E-021 | P2 | verified-broken | Purchase return dialog says stock will be added and money paid; receipt has no vendor or invoice details | Correct the text and pass vendor data to the receipt. |
| E2E-036 | P2 | verified-broken | Insurance tariff accepts negative coverage | Limit coverage to 0 to 100. |
| E2E-038 | P2 | verified-broken | Lab package selling price above MRP is accepted | Require selling price not above MRP. |
| E2E-039 | P2 | verified-broken | Lab stock item ignores the entered code and gets a default HSN and 12% GST | Keep the code and ask for HSN and GST. |
| F4-006 | P2 | source-confirmed | Due bills stay Due after the final bill has collected them | Settle included receipts in the discharge transaction. |
| F4-008 | P2 | source-confirmed | Payment method and cashier are not recorded for final bills and advances | Add paymentMethod, require it, set the user on the server. |
| F4-009 | P2 | source-confirmed | Discharge date, discount and insurance accept any value | Validate on the server; require a reason for discounts. |
| F4-010 | P2 | source-confirmed | Patient profile shows service and procedure charges as 0 | Filter by item category only. |
| F4-014 | P2 | source-confirmed | Lab and pharmacy charge prints add returns instead of subtracting, and print GST percentages as rupees | Sign returns negative; compute tax amounts. |
| F4-015 | P2 | source-confirmed | Orphan bill page can discharge a patient as Paid with 0 and no receipt | Remove the three routes and the page. |
| F4-016 | P2 | source-confirmed | Bill number is the same for every stay in a year and changes when reprinted | Issue a sequential number at discharge. |
| F4-030 | P2 | source-confirmed | Lab history loses repeat values in one bill and mixes culture with other results | Include the item index in the key, draw each row by its type, and show unit and range per date |
| F5-007 | P2 | source-confirmed | Typed results are lost when the staff list loads after the bill | Split the two effects; never reload over unsaved values |
| F5-014 | P2 | source-confirmed | Finishing only lab or only imaging marks the whole bill Reports Uploaded | Derive status on the server from all lines; never change Cancelled |
| F5-020 | P2 | source-confirmed | Refunded tests and return receipts stay open for result entry | Exclude returned lines; make cancelled and return receipts read only |
| F5-021 | P2 | source-confirmed | Tests billed as Due are marked Paid on the patient record | Use a Billed status and set Paid on payment; reset on return |
| F5-028 | P2 | potential | A late order lookup can put the previous patient's tests in the cart | Ignore replies for a patient no longer selected |
| F5-031 | P2 | potential | Lab purchase return starts with the whole bill and does not recalculate tax amounts | Start at zero and recalculate each line. |
| F5-032 | P2 | source-confirmed | Lab return receipt prints GST percentage as rupees | Print amount fields and the item's unit. |
| F5-036 | P2 | source-confirmed | Lab purchase return search covers only the newest 100 bills | Search on the server. |
| F5-038 | P2 | potential | Saved lab purchase total ignores handling charges and invoice discount | Use one shared total function. |
| F6-013 | P2 | source-confirmed | Only the latest 100 bills can be chosen for a return | Search on the server |
| F6-014 | P2 | source-confirmed | Return bill prints a new made-up number and today's date each time it is opened | Use receiptId and createdAt |
| F6-015 | P2 | source-confirmed | Purchase return is stored with the vendor nested one level too deep and marked Paid | Pass invoiceData.vendorData and store originalReceiptId |
| F6-025 | P2 | source-confirmed | Vendor details from an AI scan cannot be corrected, and checkout can stay disabled without a reason | Initialise the form from invoiceData; fix the vendor query |
| F6-026 | P2 | source-confirmed | The same supplier invoice can be entered twice | Check hospital, vendor GST and invoice number on the server |
| F6-029 | P2 | verified-broken | Doctor pharmacy tab looks at 20 hospital-wide bills, not the doctor's bills | Filter by doctorData.id and type on the server and return totals |
| F7-006 | P2 | source-confirmed | GST report leaves out the last day of the chosen range | Send end of day in IST or use $lt next day |
| F7-007 | P2 | source-confirmed | GST purchase report adds tax twice for tax-inclusive purchases, and its vendor filter does nothing | Use the purchase's tax mode; pass vendor to the query; subtract returns |
| F7-012 | P2 | source-confirmed | Service receipt closes as soon as the bill is paid | Clear the patient when the receipt dialog is closed |
| F8a-011 | P2 | potential | Ward days change with the admission clock time | Compare hospital-local calendar dates |
| F8a-018 | P2 | source-confirmed | Unreadable or missing expiry dates count as not expired | Treat unknown expiry as blocked |
| F8a-023 | P2 | source-confirmed | OP to emergency handoff clears insurance | Carry insurance and ask staff to confirm |
| F8a-024 | P2 | source-confirmed | Removing one lab test can remove a whole package and its receipt | Remove by row id and cancel rather than delete receipts |
| F8a-025 | P2 | source-confirmed | Cached bill print settings are not separated by hospital | Key by hospital id and clear at logout |
| F8b-013 | P2 | source-confirmed | If marking items as billed fails, staff are not told and the items can be billed again | Set billed flags by line id on the server in the sale request |
| F8b-014 | P2 | source-confirmed | Missing quantities are estimated wrongly at the pharmacy | Reuse the dose quantity function |
| F8b-016 | P2 | source-confirmed | A new OP bill is attached to the patient's last visit, however old | Use only today's visit; show lookup failures |
| F8b-023 | P2 | source-confirmed | A slow interim bill can replace the bill of the patient opened next | Ignore responses that are not from the latest request |
| F9a-003 | P2 | source-confirmed | A converted appointment can be set back to another status and billed again | Lock converted appointments; enforce allowed transitions on the server |
| F9a-011 | P2 | source-confirmed | Consultation bill never appears after payment on the Consultations page | Hold the receipt in ConsultationsPage or clear the patient when the receipt is closed |
| F9a-012 | P2 | source-confirmed | A failed consultation bill closes the payment window with no message | Show the error and rethrow so the dialog stays open |
| F9a-025 | P2 | source-confirmed | A service cannot be set to 0% cover | Store empty as null and respect a real 0. Show 'uses general rate' when empty. |
| F9a-026 | P2 | source-confirmed | Coverage percentages, limits and dates are not checked | Add min/max to the schema with runValidators, check dates, and cap fallback cover at the bill. |
| F9a-027 | P2 | source-confirmed | Deleting an insurance company leaves its tariffs, exclusions and patients without a match | Block delete when in use and offer Inactive instead. |
| F9a-028 | P2 | source-confirmed | Insurance bill failure shows no message | Render InsuranceToast on both pages and show an error state with Retry. |
| F9a-029 | P2 | source-confirmed | Insurance module has no claim tracking | Add a claim record with status, approved and received amounts, or state clearly that claims are handled outside the system. |
| F9a-030 | P2 | source-confirmed | Advance taken from an insurance patient is saved as Pending Insurance Payment | Save advances as Paid with the actual payment mode. |
| F9a-031 | P2 | potential | OP billing can use the previous patient's visit for a short time | Clear visitBilling and prescriptions at the start of the effect and block save until loaded. |
| F9a-032 | P2 | source-confirmed | Reprinted consultation receipt shows the doctor's current fee as paid | Load the real consultation receipt and hide the button when none exists. |
| F9a-033 | P2 | source-confirmed | Doctor profile revenue ignores returns, discounts and older bills | Add a server total per doctor and date range. |
| F9b-029 | P2 | source-confirmed | Interim insurance bill prints co-payment as an addition though it is deducted from the claim | Print co-pay as Less in the claim and Add only in the patient share |
| F9c-007 | P2 | source-confirmed | Amount in words rounds paise to the rupee and drops the minus sign | Add paise and minus wording. |
| F9c-010 | P2 | source-confirmed | Reprints use the current hospital profile, stamps and signature | Snapshot print identity at issue. |
| F9c-012 | P2 | source-confirmed | Hospital name and GSTIN are off by default on prints | Default both on and require GSTIN on tax invoices. |
| X-002 | P2 | verified-broken | Actions, holidays, nurse descriptions and advance receipts cannot be opened, edited or deleted by id | Query _id |
| B2-010 | P3 | verified-broken | Date-range and low-stock routes are shadowed by /:id | Move literal routes above /:id or delete them |
| B2-011 | P3 | verified-broken | Status and quantity updates return 200 but save nothing | Remove or implement |
| B2-026 | P3 | verified-broken | Adjustment numbers repeat after a delete | Use the per-hospital Counter |
| F5-033 | P3 | source-confirmed | Lab purchase receipt lines do not add up to net | Show the pre-tax subtotal and signed round-off. |
| F6-031 | P3 | source-confirmed | Purchase bill print does not add up, and returns show wrong free quantity | Print stored totals |
| F7-023 | P3 | source-confirmed | Expenses have no expense date, so a late entry falls in the wrong month | Add expenseDate, default today |
| F9a-014 | P3 | source-confirmed | Consultation receipt Download gives a raw data file instead of a bill | Download the printable bill as PDF |
| F9a-038 | P3 | potential | Services overview reports services as low stock | Leave services out of stock counts and show only the number of services. |
| F9b-023 | P3 | source-confirmed | Receipt footer note stops working after bill print settings are saved | Keep one footer setting |
| F9c-008 | P3 | potential | Receipt line totals truncate quantity with parseInt, default 1 | Use Number with an explicit missing check. |
| F9c-009 | P3 | source-confirmed | Reprinted receipts carry no duplicate mark | Track prints and mark reprints. |
| F9c-011 | P3 | source-confirmed | Print is enabled while stamps and signature are loading | Disable print until assets load. |
| F9c-013 | P3 | source-confirmed | Print settings can hide total, due, receipt number and patient name | Lock mandatory fields. |
