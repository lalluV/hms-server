# Rebuilds audit/00-progress.md from the notes on disk. Run from hms-server.
import json,glob,os,collections,datetime
tot=rev=tl=0; rows=[]; seen=set()
for b in sorted(glob.glob('audit/notes/batch-*.txt')):
    n=os.path.basename(b)[6:-4]; L=[l.rstrip('\n').split('\t') for l in open(b) if l.strip()]
    r='audit/notes/reviewed-%s.tsv'%n; R={l.split('\t')[0] for l in open(r) if l.strip()} if os.path.exists(r) else set()
    tot+=len(L); rev+=len(R); rows.append((n,len(L),len(R),sum(int(x[0]) for x in L)))
sev=collections.Counter(); st=collections.Counter(); f=0
for p in glob.glob('audit/notes/findings-*.jsonl'):
    for l in open(p):
        if l.strip(): d=json.loads(l); f+=1; sev[d['severity']]+=1; st[d['status']]+=1
import csv
T=json.load(open('audit/notes/test-totals.json')); C=collections.Counter(d['severity'] for d in csv.DictReader(open('audit/19-all-issues.csv'))); M=f"{sum(C.values())} issues ("+', '.join(f'{k} {C[k]}' for k in sorted(C))+')'
o=f"""# Audit progress

Updated: {datetime.datetime.now():%Y-%m-%d %H:%M}. Scope: `hms` and `hms-server` only.

- Current phase: {'complete; all files reviewed and reports written' if tot==rev else '2 (frontend source review)'}
- Completed: 1 discovery, 2 frontend review{'' if tot==rev else ' (partly)'}, 3 backend review, 4 API matrix (static), 5 database, 6 tenancy, 7 role probe, 8 and 9 module tests and journeys through the API, 10 AI with mocked providers, 11 edge cases (partly), 12 performance (approximate), 13 deployment (repositories only), 14 automated tests, 15 second check of P0s (F3-002 is unconfirmed)
- Source files: {tot} total, {rev} reviewed, {tot-rev} remaining
- Reviewed line ranges: `audit/notes/reviewed-*.tsv`
- API endpoints: 400 discovered, 400 probed for access control; 278 have a static caller in `hms`
- Existing test suite: 45 run, 43 passed, 2 failed. Audit tests: {T['tests']} run, {T['pass']} passed, {T['fail']} failed, {T['cancelled']} cancelled (blocked) (most failures demonstrate defects); see 18-test-results.md
- Raw findings before merging: {f} ({', '.join(f'{k} {sev[k]}' for k in sorted(sev))})
- By status: {', '.join(f'{k} {v}' for k,v in st.items())}
- After merging duplicates: {M}
- Blockers: no access to production or real external services; see 22-unverified-areas.md

| Batch | Files | Reviewed | Lines |
|---|---|---|---|
"""+''.join(f'| {a} | {b} | {c} | {d} |\n' for a,b,c,d in rows)+f"""
## Next exact action
{'Start the fixes in 20-fix-roadmap.md, step 1. Rerun the audit tests after each fix.' if tot==rev else 'Review the files still missing in the batches above.'}

## Resume commands (from hms-server)
```
python3 audit/tests/progress.py
node audit/tests/make_api_matrix.js && python3 audit/tests/enrich_matrix.py
python3 audit/tests/merge_issues.py
python3 audit/tests/write_reports.py
node --test --test-concurrency=2 audit/tests/*.test.js
```
Do not rerun `audit/tests/make_inventory.py`; it resets the batch files.
"""
open('audit/00-progress.md','w').write(o); print(o)
