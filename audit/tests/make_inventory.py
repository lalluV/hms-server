import os,re,json
ROOT='/Users/lalluvemula/Documents/srichakradiagnostics'
SKIP={'node_modules','.git','dist','build','uploads','audit','tmp'}
EXT=('.js','.jsx','.cjs','.mjs','.ts','.tsx','.css','.html','.json')
files=[];excluded=[]
for top in('hms','hms-server'):
  for d,ds,fs in os.walk(f'{ROOT}/{top}'):
    ds[:]=sorted(x for x in ds if x not in SKIP)
    for f in sorted(fs):
      p=os.path.relpath(f'{d}/{f}',ROOT)
      if f.startswith('.env') or f=='package-lock.json' or not f.endswith(EXT): excluded.append(p);continue
      data=open(f'{ROOT}/{p}',encoding='utf8',errors='replace').read()
      files.append((p,data.count('\n')+1,len(data)))
def batch(p):
  q=p.split('/',1)[1]
  if p.startswith('hms-server/'):
    if q.startswith('scripts/data') : return 'DATA'
    if re.match(r'(test|scripts)/',q) or q in('package.json','seed.js','ecosystem.config.js','server.js'): return 'B5'
    n=q.split('/')[-1]
    if re.search(r'Ai|ai[A-Z]|gemini|docmynd|doctorMemory|practiceSuggest|clinicalNote|LlM|prompt|openai',n,re.I) and not re.search(r'email',n): return 'B3'
    if re.search(r'receipt|pharmacy|commission|expense|insurance|adjust|vendor|indent|labInventory|billing|entitle|dashboard|digest|shift|leave|holiday',n,re.I): return 'B2'
    if re.search(r'diagnos|parameter|lab|upload|discharge|certificate|master|meili|whatsapp|fileMerger|report|Token|publicLink|stamp|consent',n,re.I): return 'B4'
    return 'B1'
  if 'AIClinicalNoteModal' in q or 'DocMyndAgent' in q or 'ClinicalPackages' in q: return 'F1'
  if 'Pages/DoctorApp' in q:
    return 'F2' if re.search(r'Discharge|PatientRecord|Emergency|Ward|IPD|Nurse',q) else 'F3'
  if 'PatientProfile' in q: return 'F4'
  if 'Pages/Lab' in q or 'components/Lab' in q: return 'F5'
  if 'harmacy' in q or 'components/Checkout' in q: return 'F6'
  if re.search(r'StaffMan|Pages/Expenses|CommissionM|commission|components/Staff|Services/|NurseDesc|NurseApp|Pages/Ward',q): return 'F7'
  if q.startswith('src/helpers') or q.startswith('src/services') or q.startswith('src/hooks') or q.startswith('src/utils') or q.startswith('src/api') or q.startswith('src/context') or q.count('/')<=1: return 'F8'
  return 'F9'
B={}
for p,l,c in files: B.setdefault(batch(p),[]).append((p,l,c))
os.makedirs(f'{ROOT}/hms-server/audit/notes',exist_ok=True)
for b,v in sorted(B.items()):
  open(f'{ROOT}/hms-server/audit/notes/batch-{b}.txt','w').write('\n'.join(f'{l}\t{p}' for p,l,c in v)+'\n')
  print(b,len(v),'files',sum(x[1] for x in v),'lines',sum(x[2] for x in v)//1000,'KB')
json.dump([dict(path=p,lines=l,batch=batch(p)) for p,l,c in files],open(f'{ROOT}/hms-server/audit/notes/inventory.json','w'))
open(f'{ROOT}/hms-server/audit/notes/excluded.txt','w').write('\n'.join(excluded))
print(len(files),'files',sum(x[1] for x in files),'lines; excluded',len(excluded))
