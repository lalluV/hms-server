# Execution log

All commands ran on this computer against a throwaway database on loopback. Outside network access was blocked in audit tests.

| Date | Command | Exit | Result |
|---|---|---|---|
| 2026-12-15 | `npm test` | 1 | 43 of 45 pass |
| 2026-12-15 | `node audit/tests/X-role-probe.js` | 0 | 400 endpoints, 14 roles |
| 2026-12-16 | `node audit/tests/make_api_matrix.js` | 0 | 373 calls, 343 matched |
| 2026-12-16 | `vite build` to a temporary folder | 0 | 4.6 MB main script |
| 2026-12-16 | `eslint . --ext js,jsx` in `hms` | 1 | 29 errors, 528 warnings |
| 2026-12-16 | `npm audit --omit=dev` in both | - | 4 critical, 13 high in total |
| 2026-12-19 | `node audit/tests/perf.js` | 0 | See 16 |
| 2026-12-19 | All audit tests with coverage | 1 | 255 run, 37 pass, 218 fail (expected, see 18) |
| 2026-12-19 | `npm test` files with a dead database address | 1 | 43 of 45 pass |
| 2026-12-19 | `node --test audit/tests/F8a-print-stop.test.js` | 1 | 2 pass, 6 fail |
| 2026-12-19 | `node --test audit/tests/F9a-insurance.test.js` | 1 | 1 pass (control), 2 fail |
| 2026-12-20 | All audit tests, final run | 1 | 268 run, 40 pass, 228 fail |

The review ran in batches over 2026-12-15 to 2026-12-20; usage limits stopped it several times and it resumed from files on disk. No application file was changed. `hms/.env.production` (modified) and `hms-server/.env.example` (untracked) were like that before the audit.
