# Architecture

| Layer | What it is |
|---|---|
| `hms` | React 18 and Vite 4 app. Redux Toolkit for session and carts, React Query 4 for server data, axios and fetch for API calls |
| `hms-server` | Express 5 and Mongoose 8. Logic is in `routes/`, with `services/` and `utils/`. There is no controller layer |
| Database | MongoDB. A master database for hospitals, plus `hms_shared` for shared hospitals or `hms_hospital_<id>` for isolated ones |
| External services | Cloudflare R2 files, WhatsApp Cloud API, Gemini/OpenAI/DeepSeek, Meilisearch. All were blocked or stubbed in this audit |

## Request path

1. Login finds the hospital from the web address. Later requests use the `x-auth-token` JWT (HS256).
2. Middleware order: auth, plan entitlements, active subscription, module check, tenant database, branch (`x-branch-id`), activity log.
3. `utils/tenantContext.js` adds `hospitalId` to queries on the shared database during a signed-in request.
4. The route reads or writes through `req.tenantDb`.

## Design points that cause most findings

- Public links run outside step 3, so queries there must add `hospitalId` themselves. Some do not (B2-001).
- Screens send whole arrays and records back. The server has no version check, so old screens overwrite newer data (B1-003, F3-001, F2-002).
- `config/rolePermissions.js` covers only staff, self, branches and activity, so clinical and billing routes have no role check (B5-003).
- Bills, stock and discharge are saved by separate calls from the browser, with no transaction (B2-031, B2-004, F4-001).
- Medicines are matched by partial name in several AI helpers (B3-003, F8a-005).
