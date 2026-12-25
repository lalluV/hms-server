# Merges duplicate findings under one root cause and writes audit/19-all-issues.csv. Run from hms-server.
import json,glob,csv,collections
G={ # primary: duplicates
'B2-001':['B4-001','B1-018'],'B5-001':['B1-024'],'B5-005':['B1-009'],'B5-002':['B1-002'],'F6-002':['B3-015'],'B4-029':['X-010'],
'B5-003':['B2-012','B4-004','F2-005','B4-015','B1-020','F2-016','F7-009'],'B1-003':['F2-009'],'F2-002':['B4-007'],'B2-006':['B4-024'],'X-002':['B2-009'],'B4-008':['F2-006'],'F3-001':['B1-019'],'B5-003':['B2-012','B4-004','F2-005','B4-015','B1-020','F2-016','F7-009','B3-024'],'F8a-005':['F8a-999']}
for a,b in (('F2-017','B1-038'),('X-002','X-001'),('B3-019','F1-010'),('B3-003','F1-011'),('B5-003','F1-012'),('B3-020','F1-013'),('B2-010','B5-004')): G.setdefault(a,[]).append(b)
R={}
for p in sorted(glob.glob('audit/notes/findings-*.jsonl')):
    for l in open(p):
        if l.strip(): d=json.loads(l); R[d['id']]=d
for i in 'B5-003 F9a-001 F9a-004 F9c-001 F8a-001 B2-028 F9b-002 F2-017'.split():
    if i in R: R[i]['status']='verified-broken'; R[i]['evidence']=f"{R[i]['evidence']} | confirmed in browser"
dup={x:a for a,v in G.items() for x in v}; O='P0 P1 P2 P3'.split(); out=[]
for i,d in R.items():
    if i in dup: continue
    d=dict(d); m=[R[x] for x in G.get(i,[]) if x in R]
    d['merged_ids']=' '.join(x['id'] for x in m); d['severity']=min([d['severity']]+[x['severity'] for x in m],key=O.index)
    for x in m: d['evidence']=f"{d['evidence']} | {x['id']}: {x['title']} ({x['evidence']})"
    d['second_pass']='yes' if 'second pass' in str(d['evidence']) or i in {'B2-028','B4-025','B4-026','B5-001','B5-003','B5-005','B5-006','B5-007','X-002','X-004','X-011','X-012','F6-001','B2-001','B4-002','B4-003','B4-005','F2-001','F2-002','F2-003','F2-008','F2-011','F2-012','F2-013','F2-019','F5-002','F6-002','B4-029'} else 'no'; out.append(d)
out.sort(key=lambda d:(O.index(d['severity']),d['id'])); K=['id','merged_ids','title','severity','confidence','status','second_pass']; K+=[k for k in out[0] if k not in K]
with open('audit/19-all-issues.csv','w',newline='') as f: w=csv.DictWriter(f,K,extrasaction='ignore',restval='-'); w.writeheader(); w.writerows(out)
c=collections.Counter(d['severity'] for d in out); print(len(R),'raw ->',len(out),'issues',dict(c),'| P0 second-checked',sum(d['second_pass']=='yes' for d in out if d['severity']=='P0'),'| not:',[d['id'] for d in out if d['severity']=='P0' and d['second_pass']=='no'])
