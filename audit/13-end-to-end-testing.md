# End-to-end testing

Run through the real API on a throwaway MongoDB with synthetic data: `node --test audit/tests/X-journeys.test.js`. The browser pass is recorded separately in 26-browser-e2e.md.

| Journey | Result |
|---|---|
| 1 Outpatient: register, check in, prescribe, lab bill, result, dispense | Pass at the API. The pharmacy stock step runs in the browser and fails (B2-028) |
| 1b Same-day second check-in | Pass, visit reused |
| 2 Inpatient: admit, chart, transfer, interim bill, discharge, bed freed, readmit | Pass when billing staff discharge. Discharge from the summary screen zeroes the bill (F2-017) |
| 3 Clinical-only hospital with its own UMR and IP numbers | Pass. No live external HMS was connected |
| 4 Cancellation and refund | Fail: excess and repeat refunds accepted (B2-005); refunded bills still earn commission (B2-017) |
| 5 Three hospitals at once | Pass for patient, admission, lab and visit records. Fail for public links (B2-001) |

| Concurrency check | Result |
|---|---|
| 40 simultaneous registrations | Pass, 40 unique UMR numbers |
| 6 simultaneous admissions to one bed | Pass, one holder |
| Admission submitted 4 times | Pass, one stay |
| Check-in submitted 3 times | Pass, one visit |
| New patient submitted twice | Fail, two patients (X-011) |
| Two staff saving one chart, visit or lab bill | Fail, one person's entry lost (B1-003, F3-001, B2-006) |
