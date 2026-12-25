# B4 summary: labs, catalogues, uploads, discharge, certificates, consents, public links, search, WhatsApp

All 40 batch files were read in full. 38 findings: 6 P0, 15 P1, 16 P2, 1 P3. 29 were shown by running tests, 9 are from source only.
Tests: `audit/tests/B4-labs-docs.test.js` (output in `B4-labs-docs.out.txt`) and `audit/tests/B4-result-flags.test.js`. Failing tests are the defects.

## How it works
- A hospital test links to hospital parameters. A bill stores results plus a copy of name, units and ranges, but each read replaces that copy with the current parameter.
- The normal/abnormal flag is worked out in the browser when a result is saved, and is stored.
- There is one discharge summary document per admission. Signing and revising change the same document.
- Files go to storage under a hospital prefix, and their permanent addresses are saved on records.
- Public links are signed tokens for lab report, prescription and discharge summary. They run before the tenant middleware, so each query must filter by hospital itself.

## Checked and working
- Public tokens cannot be forged by editing (tested on the lab token); all three use HMAC-SHA256.
- Hospital B got 404 for hospital A's parameter (read and edit) and discharge summary (tested).
- delete-file refuses another hospital's prefix (tested).
- A patient token gets 403 on the staff routes of this batch, and no token gets 401 (role-probe.json). Master catalogue changes need a platform admin.
- Hospital test search filters by hospital in the index and again after loading from the DB (read only).
- The lab scan service refuses to fill a value when the printed unit differs from the expected one (read only).

## Not tested
- Real storage, WhatsApp, AI and Meilisearch were not used. Storage, AI and WhatsApp calls were stubs; search behaviour is from source.
- Bucket settings and production environment values are unknown.
- B4-006 was shown by delaying one request on purpose.
- Frontend screens were read or run as functions, not used in a browser (B4-028, B4-033).
- The live master catalogue was not checked for wrong units (B4-020, B4-021). Curation files are not in the repository.

## Unused or orphan code
- `middleware/masterData.js`: no importer found.
- Certificates API: no screen calls it. Findings B4-011 to B4-013 are P2 for that reason; raise them if a screen is planned.
- `DischargeHospitalStayStep.jsx` is not imported, so `course-chat` has no live screen (B4-017).
- `GET /diagnostics/patient/:id` and `/doctor/:id` filter on fields the schema does not have.
- `auth.allowPatient`: no route uses it.

## Questions for a clinician
1. Should old reports keep the range and unit used on the day? The audit assumes yes.
2. Who may verify lab results, and who may sign or reopen a discharge summary (covering doctor, MO, Admin)?
3. Which newborn, infant and pregnancy ranges are needed? Is 12 years the right child limit?
4. Which results need an immediate critical alert?
5. How should a corrected report be marked for the patient?
