import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecoveryHandoff } from './handoff-candidate.mjs';

const scope = { artist:'a1', integration:'i1', binding:'g1', window:'w1' };
const row = { client_id:'c1', last_message_at:'2026-12-07T12:00:00Z', direction:'inbound' };
const observed = (id, disposition='included') => ({ requestedId:id, returnedId:id, readOk:true, disposition });
const page = (cursor, ids, observations, nextPageToken) => ({ ...scope, cursor, listing:{ messages:ids.map(id=>({id})), ...(nextPageToken===undefined?{}:{nextPageToken}) }, observations, budgetExhausted:false });
const first = page(null,['msg1'],[observed('msg1')],'p2');
const last = page('p2',['msg2'],[observed('msg2','verified_excluded')]);
const completeProof = { ...scope, receipts:[{id:'msg1',disposition:'included',row},{id:'msg2',disposition:'verified_excluded'}] };
function fixture() {
  let proof = null;
  let current = scope;
  const attempts = [];
  const handoff = createRecoveryHandoff({ scope, readCurrentScope:async()=>current, readReconciledWindow:async()=>proof, finalize:async x=>{ attempts.push(x); return true; } });
  return { handoff, attempts, setProof:x=>{proof=x;}, setScope:x=>{current=x;} };
}
test('no finalizer before full enumeration and independently reconciled receipts', async () => {
  const f=fixture();
  assert.equal(f.handoff.acceptPage(first).status,'more_pages');
  f.setProof(completeProof);
  assert.equal((await f.handoff.commit()).status,'incomplete');
  assert.equal(f.handoff.acceptPage(page('p2',['msg2'],[])).status,'incomplete');
  assert.equal((await f.handoff.commit()).status,'incomplete');
  assert.equal(f.handoff.acceptPage(last).status,'enumerated');
  f.setProof(null);
  assert.equal((await f.handoff.commit()).status,'incomplete');
  assert.equal(f.attempts.length,0);
  f.setProof(completeProof);
  assert.equal((await f.handoff.commit()).status,'finalizer_accepted');
  assert.deepEqual(f.attempts,[{scope,scanComplete:true,rows:[row]}]);
});
for (const [name,proof] of [['missing receipt',{...completeProof,receipts:completeProof.receipts.slice(0,1)}],['wrong window',{...completeProof,window:'w2'}],['wrong artist',{...completeProof,artist:'a2'}],['wrong integration',{...completeProof,integration:'i2'}],['old binding',{...completeProof,binding:'old'}],['duplicate receipt',{...completeProof,receipts:[completeProof.receipts[0],completeProof.receipts[0]]}],['mismatched disposition',{...completeProof,receipts:[{id:'msg1',disposition:'verified_excluded'},completeProof.receipts[1]]}],['missing row',{...completeProof,receipts:[{id:'msg1',disposition:'included'},completeProof.receipts[1]]}],['sparse receipts',{...completeProof,receipts:[,completeProof.receipts[1]]}]]) {
  test(name, async()=>{
    const f=fixture();f.handoff.acceptPage(first);f.handoff.acceptPage(last);f.setProof(proof);
    assert.equal((await f.handoff.commit()).status,'incomplete');assert.equal(f.attempts.length,0);
  });
}
test('rebind after enumeration blocks finalizer',async()=>{
  const f=fixture();f.handoff.acceptPage(first);f.handoff.acceptPage(last);f.setProof(completeProof);f.setScope({...scope,binding:'g2'});
  assert.equal((await f.handoff.commit()).status,'incomplete');assert.equal(f.attempts.length,0);
});
test('scope change during reconciliation blocks finalizer',async()=>{
  let current=scope;let attempts=0;
  const h=createRecoveryHandoff({scope,readCurrentScope:async()=>current,readReconciledWindow:async()=>{current={...scope,binding:'g2'};return completeProof;},finalize:async()=>{attempts++;return true;}});
  h.acceptPage(first);h.acceptPage(last);assert.equal((await h.commit()).status,'incomplete');assert.equal(attempts,0);
});
test('complete empty requires independent window receipt',async()=>{
  const f=fixture();assert.equal(f.handoff.acceptPage(page(null,[],[])).status,'enumerated');assert.equal((await f.handoff.commit()).status,'incomplete');assert.equal(f.attempts.length,0);
  f.setProof({...scope,receipts:[]});assert.equal((await f.handoff.commit()).status,'finalizer_accepted');assert.deepEqual(f.attempts[0].rows,[]);
});
test('duplicate ID across pages does not complete',async()=>{
  const f=fixture();f.handoff.acceptPage(first);assert.equal(f.handoff.acceptPage(page('p2',['msg1'],[observed('msg1')])).status,'incomplete');assert.equal((await f.handoff.commit()).status,'incomplete');assert.equal(f.attempts.length,0);
});
test('a different artist page is rejected',async()=>{
  const f=fixture();assert.equal(f.handoff.acceptPage({...first,artist:'a2'}).status,'incomplete');assert.equal((await f.handoff.commit()).status,'incomplete');assert.equal(f.attempts.length,0);
});

test('multiple messages for one client produce one newest row regardless of proof order', async () => {
  const newer = { ...row, last_message_at:'2026-12-07T13:00:00Z', direction:'outbound' };
  for (const reverse of [false, true]) {
    const f=fixture();
    assert.equal(f.handoff.acceptPage(first).status,'more_pages');
    assert.equal(f.handoff.acceptPage(page('p2',['msg2'],[observed('msg2')])).status,'enumerated');
    const receipts = [{id:'msg1',disposition:'included',row},{id:'msg2',disposition:'included',row:newer}];
    f.setProof({...scope,receipts:reverse?receipts.reverse():receipts});
    assert.equal((await f.handoff.commit()).status,'finalizer_accepted');
    assert.deepEqual(f.attempts,[{scope,scanComplete:true,rows:[newer]}]);
  }
});
test('equal timestamps keep first Gmail listing order, not receipt or metadata order', async () => {
  const f=fixture();
  const second = { ...row, direction:'outbound' };
  assert.equal(f.handoff.acceptPage(page(null,['msg1','msg2'],[observed('msg2'),observed('msg1')])).status,'enumerated');
  f.setProof({...scope,receipts:[{id:'msg2',disposition:'included',row:second},{id:'msg1',disposition:'included',row}]});
  assert.equal((await f.handoff.commit()).status,'finalizer_accepted');
  assert.deepEqual(f.attempts,[{scope,scanComplete:true,rows:[row]}]);
});
