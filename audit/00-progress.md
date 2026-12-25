# Audit progress

Updated: 2026-12-20 04:21. Scope: `hms` and `hms-server` only.

- Current phase: complete; all files reviewed and reports written
- Completed: 1 discovery, 2 frontend review, 3 backend review, 4 API matrix (static), 5 database, 6 tenancy, 7 role probe, 8 and 9 module tests and journeys through the API, 10 AI with mocked providers, 11 edge cases (partly), 12 performance (approximate), 13 deployment (repositories only), 14 automated tests, 15 second check of P0s (F3-002 is unconfirmed)
- Source files: 809 total, 809 reviewed, 0 remaining
- Reviewed line ranges: `audit/notes/reviewed-*.tsv`
- API endpoints: 400 discovered, 400 probed for access control; 278 have a static caller in `hms`
- Existing test suite: 45 run, 43 passed, 2 failed. Audit tests: 268 run, 40 passed, 228 failed, 0 cancelled (blocked) (most failures demonstrate defects); see 18-test-results.md
- Raw findings before merging: 536 (P0 55, P1 210, P2 218, P3 53)
- By status: source-confirmed 309, potential 42, verified-broken 185
- After merging duplicates: 508 issues (P0 47, P1 194, P2 215, P3 52)
- Blockers: no access to production or real external services; see 22-unverified-areas.md

| Batch | Files | Reviewed | Lines |
|---|---|---|---|
| B1 | 71 | 71 | 14464 |
| B2 | 46 | 46 | 7669 |
| B3 | 19 | 19 | 13628 |
| B4 | 40 | 40 | 11180 |
| B5 | 26 | 26 | 3675 |
| F1 | 7 | 7 | 15800 |
| F2 | 5 | 5 | 11652 |
| F3 | 34 | 34 | 16340 |
| F4 | 43 | 43 | 15115 |
| F5 | 34 | 34 | 16734 |
| F6 | 61 | 61 | 18309 |
| F7 | 92 | 92 | 19146 |
| F8a | 65 | 65 | 13586 |
| F8b | 107 | 107 | 13373 |
| F9a | 39 | 39 | 13085 |
| F9b | 62 | 62 | 13279 |
| F9c | 58 | 58 | 12449 |

## Next exact action
Start the fixes in 20-fix-roadmap.md, step 1. Rerun the audit tests after each fix.

## Resume commands (from hms-server)
```
python3 audit/tests/progress.py
node audit/tests/make_api_matrix.js && python3 audit/tests/enrich_matrix.py
python3 audit/tests/merge_issues.py
python3 audit/tests/write_reports.py
node --test --test-concurrency=2 audit/tests/*.test.js
```
Do not rerun `audit/tests/make_inventory.py`; it resets the batch files.
