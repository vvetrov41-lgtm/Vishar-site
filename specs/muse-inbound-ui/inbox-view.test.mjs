import test from 'node:test';
import assert from 'node:assert/strict';
import {inboxView} from './inbox-view.mjs';
const snapshot = overrides => ({artist_id:'artist-a',complete:true,coverage:{gmail:'fresh',whatsapp:'fresh',instagram:'fresh'},rows:[],...overrides});
const row = overrides => ({id:'message-a',artist_id:'artist-a',channel:'gmail',decision_state:'shadow_suggestion',category:'potential_client',...overrides});
test('complete empty is distinct from incomplete empty',()=>{
  assert.equal(inboxView(snapshot(),'artist-a').emptyConfirmed,true);
  for(const s of [snapshot({complete:false}),snapshot({coverage:{gmail:'fresh',whatsapp:'fresh'}}),snapshot({coverage:{gmail:'partial',whatsapp:'fresh',instagram:'fresh'}})]){
    assert.equal(inboxView(s,'artist-a').emptyConfirmed,false);
    assert.equal(inboxView(s,'artist-a').state,'partial');
  }
});
test('valid suggestions remain visible including non-client categories',()=>{
  const rows=['new_enquiry','potential_client','existing_client','business_operations','personal','marketing_spam'].map((category,i)=>row({id:'message-'+i,category}));
  const result=inboxView(snapshot({rows}),'artist-a');
  assert.equal(result.rows.length,6);
  assert.ok(result.rows.every(r=>r.visible));
});
test('unavailable or malformed classification stays pending',()=>{
  for(const overrides of [{decision_state:'pending_review'},{category:'delete'},{category:'uncertain'},{decision_state:'unknown'}]){
    const result=inboxView(snapshot({rows:[row(overrides)]}),'artist-a');
    assert.deepEqual(result.rows[0],{id:'message-a',channel:'gmail',category:'uncertain',reviewRequired:true,visible:true});
  }
});
test('scope switch discards cached prior artist and denies mixed artist rows',()=>{
  assert.equal(inboxView(snapshot({rows:[row()]}),'artist-b').state,'unavailable');
  const mixed=inboxView(snapshot({rows:[row(),row({id:'message-b',artist_id:'artist-b'})]}),'artist-a');
  assert.deepEqual(mixed.rows,[]);assert.equal(mixed.emptyConfirmed,false);
});
test('partial data keeps known visible rows',()=>{
  const result=inboxView(snapshot({coverage:{gmail:'fresh',whatsapp:'unavailable',instagram:'fresh'},rows:[row()]}),'artist-a');
  assert.equal(result.state,'partial');assert.equal(result.rows.length,1);assert.equal(result.emptyConfirmed,false);
});
test('duplicate malformed and overlarge pages do not claim empty success',()=>{
  for(const rows of [[row(),row()], [null], [row({channel:'unknown'})], Array.from({length:201},(_,i)=>row({id:String(i)}))]){
    const result=inboxView(snapshot({rows}),'artist-a');assert.equal(result.state,'unavailable');assert.equal(result.emptyConfirmed,false);
  }
});
