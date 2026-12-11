"""Compare the actual installed function inventory, not a hand-written hash."""
import sys
from pathlib import Path
def load(p):
    rows=[line.split('\t') for line in Path(p).read_text().splitlines() if line]
    assert all(len(x)==2 for x in rows)
    result=dict(rows)
    assert len(result)==len(rows)
    return result
before,after=map(load,sys.argv[1:3])
assert before.keys()==after.keys(), 'unexpected function addition/removal'
changed=[x for x in before if before[x]!=after[x]]
assert len(changed)==1 and changed[0].startswith('public.record_communication_inbound_message('), changed
k=changed[0]
print('PASS long migration manifest: only canonical inbound RPC definition changes')
print('PREVIOUS',k,before[k])
print('CANDIDATE',k,after[k])
