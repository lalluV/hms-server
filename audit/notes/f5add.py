# F5 helper: reads JSON objects (one per line, short keys) on stdin, appends full records to findings-F5.jsonl
import sys,json,os
P=os.path.join(os.path.dirname(os.path.abspath(__file__)),'findings-F5.jsonl')
K="id title severity confidence status module roles frontend backend model description root_cause preconditions repro expected actual business_impact patient_impact financial_impact fix regression_test effort dependencies evidence".split()
for l in sys.stdin:
    if not l.strip(): continue
    d=json.loads(l); assert not set(d)-set(K),set(d)-set(K)
    d.setdefault('module','Lab'); d.setdefault('confidence','high'); d.setdefault('effort','S')
    open(P,'a').write(json.dumps({k:d.get(k,'') for k in K})+"\n")
