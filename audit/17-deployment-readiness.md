# Deployment readiness

The production server was not accessed. "Not found" means not found in the two repositories.

| Area | Finding |
|---|---|
| Frontend build | Passes |
| Backend start | Starts against an empty database; health and readiness respond |
| Secrets | JWT and R2 keys in the local `.env` equal values in git history (B5-007) |
| Default accounts | New isolated hospitals get 11 known logins (B5-001) |
| Backups and restore | Not found. No restore was tested |
| Nginx, TLS, firewall | Not found |
| Monitoring and alerts | Not found |
| CI and rollback | Not found. `test/` is excluded from git |
| Migrations | Three scripts can lose data (B1-025, B5-006, B5-008) |
| Server timezone | The daily digest follows the server clock (B2-019) |

## Dependencies with published advisories (`npm audit --omit=dev`, 2026-12-16)

| Project | Critical | High | Moderate | Main packages |
|---|---|---|---|---|
| `hms-server` | 2 | 3 | 6 | mongodb, mongoose, exceljs/unzipper, ws |
| `hms` | 2 | 10 | 9 | jspdf, websocket-driver, axios, dompurify, react-router, firebase, xlsx (no fix on npm) |

Whether each advisory can be reached in this app was not checked. Regulatory compliance was not assessed.
