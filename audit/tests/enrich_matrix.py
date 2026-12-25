# Adds the remaining specified columns to 05-api-connection-matrix.csv by reading each route handler's source text. Run after make_api_matrix.js, from hms-server.
import csv,re,os
p='audit/05-api-connection-matrix.csv'; R=list(csv.DictReader(open(p))); cache={}
def body(f,l):
    if not f or not l: return ''
    f=f if f.startswith('routes') or os.path.exists(f) else 'routes/'+f
    if not os.path.exists(f): return ''
    L=cache.setdefault(f,open(f).read().split('\n')); i=int(float(l))-1; j=i+1
    while j<len(L) and not re.match(r'\s*(router|app)\.(get|post|put|patch|delete|use)\(|module\.exports',L[j]): j+=1
    return '\n'.join(L[i:j])
u=lambda x:' '.join(sorted(set(x))) or 'none seen in handler'
for d in R:
    b=body(d['backend_route_file'],d['backend_line']); no=not b
    models=re.findall(r'\.model\(\s*["\'](\w+)',b)+re.findall(r'\b([A-Z]\w+)\.(?:find\w*|create|update\w*|delete\w*|aggregate|countDocuments|insertMany|bulkWrite)\(',b)
    flds=re.findall(r'req\.body\??\.(\w+)',b)+[x.strip().split(':')[0].split('=')[0].strip() for m in re.findall(r'\{([^{}]*)\}\s*=\s*req\.body',b) for x in m.split(',') if x.strip()]
    flds=[x for x in flds if re.match(r'^\w+$',x)]
    q=re.findall(r'req\.query\??\.(\w+)',b)+[x.strip().split('=')[0].strip() for m in re.findall(r'\{([^{}]*)\}\s*=\s*req\.query',b) for x in m.split(',') if x.strip()]
    codes=re.findall(r'status\((\d{3})\)',b)
    N='no matching route' if not d['backend_route'] else 'handler source not located'
    d['controller']=N if no else 'inline route handler (no controller layer)'
    d['service_functions']=N if no else u(x for x in re.findall(r'(?:await|return)\s+([a-z]\w+)\(',b))
    d['database_model']=N if no else u(models)
    d['request_parameters']=N if no else u([':'+x for x in re.findall(r'req\.params\??\.(\w+)',b)]+q)
    d['request_body']=N if no else ('whole body passed on' if re.search(r'\.\.\.\s*req\.body|\(\s*req\.body\s*[,)]',b) and not flds else u(flds))
    d['expected_response']='JSON; contract not documented in the code'
    d['actual_response']='not captured for this call; access-probe status is in the status columns'
    d['tenant_context']=N if no else 'req.tenantDb' if 'req.tenantDb' in b else 'hospitalId in handler' if 'hospitalId' in b else 'not seen in handler (may be in a helper)'
    d['error_handling']=N if no else ('try/catch' if re.search(r'catch\s*[({]',b) else 'no try/catch in handler')+('; status '+' '.join(sorted(set(codes))) if codes else '')
with open(p,'w',newline='') as f: w=csv.DictWriter(f,R[0].keys()); w.writeheader(); w.writerows(R)
import collections; print(len(R),len(R[0]),collections.Counter(d['controller'] for d in R),collections.Counter(d['tenant_context'] for d in R))
