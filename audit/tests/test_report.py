# Writes audit/18-test-results.md from a saved run: python3 audit/tests/test_report.py <output file>
import re,sys
t=open(sys.argv[1]).read(); old=open('audit/18-test-results.md').read()
m={k:re.findall(r'^ℹ '+k+r' (\d+)',t,re.M)[-1] for k in('tests','pass','fail','cancelled','skipped')}
seen=[]; [seen.append(x) for x in re.findall(r'^\s*([✔✖] .+?)(?: \([\d.]+ms\))?$',t.split('✖ failing tests:')[0],re.M) if x not in seen]
cov=re.search(r'(services [\d.]+%[\s\S]*?all [^\n]+)',old)[1]
open('audit/18-test-results.md','w').write(f"""# Test results

Audit tests assert the safe behaviour, so a failing audit test usually demonstrates a defect. Exit code 1 is expected for that suite. Tests whose setup is in doubt are listed in `notes/second-pass.md`.

| Suite | Command | Exit | Run | Pass | Fail | Cancelled | Skipped |
|---|---|---|---|---|---|---|---|
| Audit | `node --test --test-concurrency=2 audit/tests/*.test.js` | {'0' if m['fail']=='0' else '1'} | {m['tests']} | {m['pass']} | {m['fail']} | {m['cancelled']} | {m['skipped']} |
| Project's own | `npm test` files, dead database address | 1 | 45 | 43 | 2 | 0 | 0 |

## Backend coverage

Measured on 2026-12-19, before the two last test files (F8a, F9a) were added.

```
{cov}
```

## Audit tests, by result

```
"""+'\n'.join(seen)+'\n```\n'); print(m,len(seen))
import json; json.dump(m,open('audit/notes/test-totals.json','w'))
