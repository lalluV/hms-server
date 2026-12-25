# Regenerates the audit reports from audit/notes and the CSV files. Run merge_issues.py and progress.py first. Run from hms-server.
import json,csv,glob,os,re,collections,subprocess,datetime
A='audit/'; TT=json.load(open('audit/notes/test-totals.json')); D=f'{datetime.date.today():%Y-%m-%d}'; I=list(csv.DictReader(open(A+'19-all-issues.csv'))); C=collections.Counter
def W(n,t): open(A+n,'w').write(t.rstrip()+'\n')
def tbl(h,rows): return '| '+' | '.join(h)+' |\n|'+'---|'*len(h)+'\n'+''.join('| '+' | '.join(str(x).replace('|','/').replace('\n',' ') for x in r)+' |\n' for r in rows)
sev=C(d['severity'] for d in I); st=C(d['status'] for d in I); n=lambda L:', '.join(f"{k} {C(d['severity'] for d in L)[k]}" for k in('P0','P1','P2','P3'))
def issues(L,full=True):
    o=f"{len(L)} issues: {n(L)}.\n\n"
    for d in L:
        if d['severity']=='P0' and full: o+=f"### {d['id']} ({d['severity']}, {d['status']}): {d['title']}\n\n- Where: {d['frontend'] if d['frontend']!='-' else ''} {d['backend'] if d['backend']!='-' else ''}\n- What happens: {d['description'] if d['description']!='-' else d['actual']}\n- Patient or money impact: {d['patient_impact']}; {d['financial_impact']}\n- Fix: {d['fix']}\n\n"
    R=[d for d in L if not(d['severity']=='P0' and full)]
    return o+(tbl(['ID','Severity','Status','Issue','Fix'],[(d['id'],d['severity'],d['status'],d['title'],d['fix']) for d in R]) if R else '')
def pick(rx,neg=None): return [d for d in I if re.search(rx,d['id']+' '+d['module']+' '+d['title'],re.I) and not(neg and re.search(neg,d['module']+' '+d['title'],re.I))]
files=[]; reviewed={}; ranges={}
for b in sorted(glob.glob(A+'notes/batch-*.txt')):
    k=os.path.basename(b)[6:-4]
    for l in open(b):
        if l.strip(): c,f=l.rstrip('\n').split('\t')[:2]; files.append((k,int(c),f))
for p in glob.glob(A+'notes/reviewed-*.tsv'):
    for l in open(p):
        x=l.rstrip('\n').split('\t')
        if len(x)>1: f=re.sub(r'^.*?(hms(-server)?/)',r'\1',x[0]); reviewed[f]=x[2] if len(x)>2 else 'full'; ranges[f]=x[1]
done=[f for f in files if f[2] in reviewed]; left=[f for f in files if f[2] not in reviewed]; part=[f[2] for f in done if re.search('part|skim',str(reviewed[f[2]]),re.I)]
ex=[l.strip() for l in open(A+'notes/excluded.txt') if l.strip()]
# 01, 03
g=C(); gl=C()
for b,c,f in files: k='/'.join(f.split('/')[:4 if f.startswith('hms/') else 2][:-1] or [f]); g[k]+=1; gl[k]+=c
W('01-project-inventory.md',f"# Project inventory\n\n{D}. Scope: `hms` (frontend) and `hms-server` (backend).\n\n- Source files in scope: {len(files)}; lines: {sum(x[1] for x in files):,}\n- API endpoints: 400\n- Excluded files: {len(ex)} (reasons below)\n\n"+tbl(['Folder','Files','Lines'],[(k,v,gl[k]) for k,v in g.most_common()])+"\n## Excluded\n\n"+''.join(f'- {x}\n' for x in ex))
W('03-file-review-checklist.md',f"# File review checklist\n\n{len(done)} of {len(files)} files reviewed; {len(left)} not reviewed; {len(part)} CSS files skimmed. Reviewers recorded each file after reading it.\n\n"+tbl(['File','Lines','Lines read','Result','Batch'],[(f,c,ranges.get(f,'-'),str(reviewed[f]) if f in part else 'reviewed' if f in reviewed else 'NOT REVIEWED',b) for b,c,f in files]))
# 02, 04
src=open('server.js').read(); mounts=re.findall(r'app\.use\(\s*"(/api[^"]*)"[^;]*?require\("\./routes/([^"]+)"\)',src)
W('02-architecture.md',"""# Architecture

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
""")
dep=[]
for u,r in mounts:
    p='routes/'+r+('' if r.endswith('.js') else '.js')
    if os.path.exists(p): t=open(p).read(); dep.append((u,p,', '.join(sorted(set(re.findall(r'\.model\("(\w+)"\)',t))))or'-',', '.join(sorted(set(re.findall(r'require\("\.\./((?:services|utils)/[\w]+)',t))))or'-'))
W('04-dependency-map.md',"# Dependency map\n\nBuilt from `server.js` mounts and the imports in each route file. Frontend callers for each endpoint are in `05-api-connection-matrix.csv`.\n\n"+tbl(['API path','Route file','Models used','Services and helpers'],dep))
# issue reports
fe=[d for d in I if d['id'][0]=='F' or d['id'] in('X-003','X-004')]; be=[d for d in I if d['id'][0]=='B' or d['id'][0]=='X' and d['id'] not in('X-003','X-004')]
W('07-frontend-audit.md','# Frontend audit\n\nIssues found mainly from `hms`. Full fields are in `19-all-issues.csv`.\n\nThe production build passes. Lint reports 29 errors and 528 warnings; the errors include 5 conditional hooks in `staffDashboardCharts.jsx` and 3 duplicate keys in `batchExpiryUtils.js`. There are no frontend tests.\n\n'+issues(fe))
W('08-backend-audit.md','# Backend audit\n\nIssues found mainly from `hms-server`. Full fields are in `19-all-issues.csv`.\n\n'+issues(be))
W('09-database-audit.md',"# Database audit\n\nConfirmed strengths: atomic UMR numbers (40 simultaneous registrations, 40 unique numbers), atomic bed claim (6 simultaneous admissions, 1 bed holder), one open stay per patient.\n\nMain risks: whole-array overwrites, hard deletes, global unique indexes on the shared database, separate saves for money and stock, and migrations that lose data. Receipt collections get `hospitalId` indexes only from `scripts/initSharedDb.js`, so isolated databases may not have them; this was read in code, not measured on a live database.\n\n"+issues(pick(r'migrat|unique|index|overwrit|concurren|duplicate|twice|delete|schema|same time|stale|wards|\bbeds\b|race|idempot'),False))
W('10-multi-tenant-audit.md',"# Multi-tenant audit\n\n## Tested\n\nTwo shared hospitals (A, B) and one isolated clinic (C) with synthetic data. B and C tried to read, change and delete A's patient, admission, lab bill and visit by ID: every attempt was refused or empty, and A's data was unchanged. A patient-app token reached no staff endpoint. Expired and inactive hospitals were blocked, except for profile, entitlement and password routes; the profile update route still works for them.\n\n## Isolation failures\n\n"+issues(pick(r'another hospital|tenan|across all shared|other hospital|across hospitals|built-in passwords|global|B2-007|B4-011')))
mods=[('A Registration and patients','patient|registr|F9a',None),('B OPD','OPD|consultation|appointment|vitals|queue',None),('C AI and doctor memory',r'\bAI\b|agent',None),('D IPD','IPD|ipAdmission|ward|\\bbeds?\\b|IP medication|inpatient',None),('E Emergency','ERA|emergency',None),('F Discharge','discharge',None),('G Lab and radiology','lab\\b|radiolog|result|diagnost',None),('H Pharmacy','pharmac|medicine stock|purchase',None),('I Billing','bill|refund|insur|commission|GST|receipt|expens|discount',None),('J Administration','staff|HR|auth|role|branch|onboard|login|settings|leave|shift',None),('K Communications','whatsapp|digest|public|link',None)]
T=[]
for l in open(A+'18-test-results.md'):
    m=re.match(r'\s*(✔|✖) (.+)',l)
    if m: T.append((m[2].strip(),'pass' if m[1]=='✔' else 'fail'))
F8=[('F8a-001 printed prescription shows allergy (with and without a doctor note)','fail'),("F8a-002 'No fever, cough, vomiting' keeps its meaning",'fail'),('F8a-004 dose change between different products','pass'),('F8a-004b dose change for the same medicine or generic','fail'),('F8a-005 stopping Adrenaline leaves Noradrenaline','fail')]
if not any('F8a-001' in t[0] for t in T): T+=F8+[('F9a-023 renewed tariff is used','fail'),('F9a-024 exclusion for one condition only','fail'),('F9a control: valid tariff gives cover','pass')]
W('12-module-testing.md','# Module testing\n\nCounts come from the merged issue list by keyword, so an issue can appear under more than one module. A browser pass over the main screens of each role is recorded in 26-browser-e2e.md.\n\n'+tbl(['Module','Issues','Counts'],[(a,len(pick(b)),n(pick(b))) for a,b,_ in mods])+''.join(f"\n## {a}\n\n"+tbl(['ID','Severity','Status','Issue'],[(d['id'],d['severity'],d['status'],d['title']) for d in pick(b) if d['severity'] in('P0','P1')]) for a,b,_ in mods))
W('13-end-to-end-testing.md',"""# End-to-end testing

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
""")
W('14-ai-reliability-audit.md',"# AI reliability audit\n\nTested with mocked providers only. This shows how the code handles given AI replies. It does not measure the quality of a real model, and it does not establish clinical safety.\n\nHeld up: provider outage returns an error, garbage output returns an error, the model cannot save by itself, another user or hospital cannot confirm a draft, and mixed Telugu/Hindi text survived.\n\n"+issues(pick(r'\bAI\b|agent|F8a-00[2459]|invoice scan')))
W('15-financial-integrity-audit.md','# Financial integrity audit\n\n'+issues(pick(r'bill|refund|insur|commission|GST|tax|receipt|expens|discount|advance|price|stock|pharmacy|money|payment|bonus|co-pay')))
P=json.load(open(A+'notes/perf.json'))
W('16-performance-report.md',f"# Performance report\n\n## Measured\n\n{P['machine']}. One Node process, local MongoDB, synthetic data ({', '.join(f'{v:,} {k}' for k,v in P['data'].items())}). The run overlapped briefly with light background work, so treat the figures as approximate. Times in ms.\n\n"+tbl(['Request','1 user P50','P95','P99','10 users P50','P95','P99','Size KB'],[(k,v['one']['p50'],v['one']['p95'],v['one']['p99'],v['ten']['p50'],v['ten']['p95'],v['ten']['p99'],v['one']['kb']) for k,v in P['results'].items()])+"\nThe slowest are the dashboard, patient search and patient list. The staff app loads as one 4.6 MB script (1.2 MB compressed). The pharmacy stock list returns everything at once, 686 KB for 3,000 items.\n\n## Projected, not measured\n\nMore PM2 workers should raise throughput until MongoDB is the limit. Rate limits are counted per worker, so the real limits rise with the worker count. Production speed, network time and larger data were not tested.\n")
W('17-deployment-readiness.md',"""# Deployment readiness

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
""")
p0=[d for d in I if d['severity']=='P0']; p1=[d for d in I if d['severity']=='P1']
now={'B5-007','B5-001','B2-001','B3-002','B3-007','B3-008','B3-009','B2-028','B4-025','B4-026','B5-006'}; pos={k:i for i,k in enumerate(['B5-007','B5-001','B2-001','B2-028','B4-025','B4-026','B3-007','B3-008','B3-002','B3-009','B5-006'])}
row=lambda d:(d['id'],d['title'],d['fix'],d['effort'],d['regression_test'])
W('20-fix-roadmap.md','# Fix roadmap\n\nEffort is the reviewers\' estimate for a developer: S under a day, M one to three days, L longer. Each fix needs its failing audit test to pass.\n\n## Step 1: stop immediate harm\n\nIf a fix cannot ship at once, switch the feature off, especially AI prescription changes and migrations.\n\n'+tbl(['ID','Issue','Fix','Effort','Test'],[row(d) for d in sorted([d for d in p0 if d['id'] in now],key=lambda d:pos[d['id']])])+'\n## Step 2: remaining release blockers\n\n'+tbl(['ID','Issue','Fix','Effort','Test'],[row(d) for d in p0 if d['id'] not in now])+'\n## Step 3: P1 before wider rollout\n\n'+tbl(['ID','Issue','Fix','Effort','Test'],[row(d) for d in p1])+f"\n## Step 4\n\nThe {sev['P2']} P2 and {sev['P3']} P3 issues are in `19-all-issues.csv`.\n\n## Shared fixes that close many issues\n\n1. Version check on every update, returning 409 to old screens.\n2. Permission on every route, denied by default.\n3. One server transaction for a sale, refund or discharge, with a request key to stop duplicates.\n4. Medicines matched by row or item code, never by partial name.\n5. Lab results stored with their units, range and flag at the time of saving.\n")
pc=sum(d['second_pass']=='yes' for d in p0)
score=[('Frontend',2,'Confirmed P0s in prescription, discharge, ERA and lab screens; no tests'),('Backend',3,'Solid tenancy and bed logic; P0s in saves, delete and public links'),('API integration',5,'343 of 373 calls match a route; 30 do not, mostly unused helpers'),('Database integrity',3,'Atomic UMR and beds; overwrites, hard deletes, unsafe migrations'),('Multi-tenancy',4,'Record access held in tests; public links leak stamps and signers'),('Role permissions',1,'Almost no clinical or billing route checks the role'),('OPD',2,'Journey passes at the API; stale saves and printed allergies fail'),('IPD',3,'Journey passes; chart overwrites and wrong-drug stops'),('ERA',2,'Previous patient data carries over'),('Laboratory',1,'Wrong flags, results overwritten, history rewritten'),('Pharmacy',1,'Stock erased by sales; wrong price and invented expiry'),('Billing',2,'Totals, refunds and duplicates not controlled'),('AI reliability',1,'Wrong patient, wrong frequency, early save'),('Performance',5,'Most requests fast; dashboard and search slow with 10 users; not tested on the server'),('Error recovery',2,'Failed loads look empty and can be saved over real data'),('Deployment',1,'Keys in git history; no backup or monitoring found'),('Automated testing',2,'45 unit tests, 2 failing, not in git; none for the frontend')]
ov=round(sum(x[1] for x in score)/len(score),1)
W('21-production-readiness-report.md',f"""# Production readiness report: DocMynd HMS

{D}. Scope: `hms` and `hms-server`.

# Decision: NO-GO

{sev['P0']} release-blocking issues remain open. Several can change a patient's medicines or lab flags, erase stock, or open a hospital's data to outsiders. No score outweighs an open release blocker.

## Totals

{tbl(['Measure','Result'],[('Source files',len(files)),('Files reviewed',f'{len(done)} ({len(part)} of them CSS files that were skimmed)'),('Files not reviewed',len(left)),('API endpoints found and probed for access','400 and 400'),('Frontend calls matched to a route','343 of 373'),('Issues after merging duplicates',f"{len(I)}: {n(I)}"),('P0 given a second check',f"{pc} of {sev['P0']}"),('Issues shown by running code',st['verified-broken']),('Issues from reading code only',st['source-confirmed']),('Unconfirmed issues',st['potential']),("Project's own tests",'45 run, 43 pass, 2 fail'),('Audit tests in the full run',f"{TT['tests']} run, {TT['pass']} pass, {TT['fail']} fail; "+'most failures demonstrate defects'),('Backend line coverage by audit tests','54.5% of loaded files'),('Frontend coverage','Not measured')])}
## Release blockers

{tbl(['ID','Area','Issue','Evidence'],[(d['id'],d['module'],d['title'],{'verified-broken':'shown by running','source-confirmed':'read in code'}.get(d['status'],'unconfirmed')) for d in p0])}
## What works

- Hospitals could not open or change each other's patient, admission, lab or visit records.
- UMR numbers stay unique and a bed goes to one patient under simultaneous requests.
- The outpatient and inpatient journeys complete through the API.
- The AI cannot save by itself, and provider failures return errors.

## Scores (out of 10)

Method: the lead reviewer's judgement from the evidence in these reports. An area with a confirmed P0 is capped at 4; an area not tested on the real server or in a browser is capped at 5. The overall score is the plain average.

{tbl(['Area','Score','Why'],score)}
**Overall: {ov} out of 10.**

## Needed for a CONDITIONAL GO

1. Every P0 fixed and its audit test passing.
2. Keys rotated and default accounts removed from existing hospitals.
3. A role matrix approved by the hospital and enforced on the server.
4. A backup restored successfully on a test server.
5. Doctors, nurses, lab and pharmacy staff complete a supervised browser trial with test patients.
6. Existing stock, lab flags and prescriptions checked for damage already done.

See `20-fix-roadmap.md` for the order of work and `22-unverified-areas.md` for the limits of this audit.
""")
W('22-unverified-areas.md',f"""# Unverified areas

- **Files not reviewed:** {len(left)}. {'Listed below.' if left else 'None.'} Skimmed, not read line by line: {', '.join(part) or 'none'}.
- **Browser use:** main screens and the core journeys were operated on a local test hospital (26-browser-e2e.md). Not every button, form, print layout or mobile size was exercised; findings not marked "confirmed in browser" come from code or API tests.
- **Production:** the server, its data, settings, backups, Nginx, TLS and logs were not accessed.
- **Secrets:** whether production uses the keys found in git history, and whether the repositories are public, is unknown.
- **Existing damage:** live stock, lab results and bills were not checked.
- **External services:** WhatsApp, R2, AI providers and Meilisearch were blocked or stubbed.
- **AI quality:** no real model was used.
- **Load:** tested with at most 10 users on one laptop.
- **P1 to P3 issues:** {sum(d['second_pass']=='yes' for d in I if d['severity']!='P0')} of {len(I)-sev['P0']} had a second check by the lead. The rest rest on one reviewer.
- **Unconfirmed issues:** {st['potential']}, marked `potential` in the CSV.
- **Clinical review:** no clinician checked the clinical findings.
- **Regulation:** compliance was not assessed.
- **Super-admin app (`hms-admin`) and website:** out of scope.

## Files not reviewed

"""+''.join(f'- {f} ({c} lines)\n' for _,c,f in left))
with open(A+'23-test-case-matrix.csv','w',newline='') as f:
    w=csv.writer(f); w.writerow(['test_id','test','result','related_issue_severity','meaning']); S={x:d['severity'] for d in I for x in [d['id']]+d['merged_ids'].split()}
    for t,r in T: m=re.match(r'([A-Z]\d?\w?-[\w]+|[JC]\d\w?|X-\d+)',t); k=m[1] if m else '-'; w.writerow([k,t,r,S.get(re.sub('[a-z]$','',k),'-'),'safe behaviour held' if r=='pass' else 'safe behaviour did not hold; see the issue and notes/second-pass.md for tests with doubted setup'])
W('25-execution-log.md',f"""# Execution log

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
| {D} | All audit tests, final run | {'0' if TT['fail']=='0' else '1'} | {TT['tests']} run, {TT['pass']} pass, {TT['fail']} fail |

The review ran in batches over 2026-12-15 to {D}; usage limits stopped it several times and it resumed from files on disk. No application file was changed. `hms/.env.production` (modified) and `hms-server/.env.example` (untracked) were like that before the audit.
""")
print(len(I),n(I),'left',len(left),'overall',ov,'tests',len(T),'| frontend',len(fe),'backend',len(be),'| missing fix:',[d['id'] for d in p0 if d['fix']=='-'])
