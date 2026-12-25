# F8a: frontend config, routing, store, helpers A-L

Method: source reading and text searches only. No tests, build or app run, so nothing is marked verified-broken.

## How it works
- App.jsx sets up React Query and routes; the login token is in localStorage and read on every request.
- AI Write for OPD, IPD and emergency goes through ipdClinicalNoteApply.js and clinicalNoteMatcher.js, which match medicines and tests by similar names.
- Insurance is calculated twice: in the browser at discharge and on the server for interim figures. The two differ.

## Looks sound on reading
amountInWords, dischargeTextFormat, investigationsEdit, dischargeAutofillMerge, labPackageResults.

## Not tested
All findings need a runtime check. Least certain: F8a-011 (stored date format), F8a-019 (name validation in public registration).

## Possibly unused code
applyDoctorNoteFromAI, updateBedStatus, formatSignatureHtml, parseFrequency and parseDuration in ipdClinicalNoteApply, reportWebVitals, setupTests, deprecated store selectors.

## Minor, not filed
- leaveHelpers calculateLeaveDays accepts reversed dates.
- Emergency handoff data in sessionStorage is not cleared at logout.
- dischargeAiWriteApply.js:163-167 may replace earlier discharge medicines; needs a runtime check.

## Questions for clinicians
- Are pre-filled normal findings in IPD note templates ("Vitals stable", "Abdomen soft") acceptable?
- Are the insulin thresholds in insulinData correct for this hospital?
- Who may approve a discharge as covering doctor?
