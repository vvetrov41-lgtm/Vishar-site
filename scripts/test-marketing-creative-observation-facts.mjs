import assert from 'node:assert/strict';
import {normalizeCreativeObservationFacts as normalize} from '../workers/lib/marketing-creative-observation-facts.mjs';
const expected={account_id:'act_2128002004809955',timezone:'Africa/Cairo'};
const now=Date.parse('2026-12-04T17:00:00.000Z');
const at='2026-12-01T09:11:40.000Z',event={type:'update_ad_creative',at,creative_candidates:{detail:'pair',old_creative_id:'12345',new_creative_id:'23456'}};
const conflict={...event,creative_candidates:{...event.creative_candidates,new_creative_id:'34567'}};
const unknown={...event,creative_candidates:{detail:'unrecognized'}};
const receipt={source:'approved_operation_readback',attempt_started_at:'2026-12-01T09:11:38.000Z',readback_at:at,old_creative_id:'12345',new_creative_id:'23456'};
const snapshot={version:1,...expected,ad_id:'120248970371380778',since:1796050800,until:1796396400,observed_at:'2026-12-04T16:59:00.000Z',history_complete:false,
 meta:{pages:1,events:4,other_events:0,terminal_page:true,changes:[event,event,conflict,unknown]},
 operation_readbacks:{status:'observed',observations:[receipt,receipt],history_complete:false}};
const n=s=>normalize(s,expected,now),r=n(snapshot);
assert.equal(r.facts.length,4);assert.equal(r.history_complete,false);
assert.equal(r.facts.filter(x=>x.source==='meta_activity').length,3);
assert.equal(r.facts.filter(x=>x.source==='approved_operation_readback').length,1);
assert.equal(r.facts.find(x=>x.detail==='unrecognized').new_creative_id,null);
assert.ok(r.facts.some(x=>x.new_creative_id==='34567'));
assert.deepEqual(r,n({...snapshot,meta:{...snapshot.meta,changes:[unknown,conflict,event,event]}}));
const empty={...snapshot,meta:{pages:1,events:0,other_events:0,terminal_page:true,changes:[]},operation_readbacks:{status:'unavailable',observations:[],history_complete:false}};
assert.deepEqual(n(empty).facts,[]);assert.equal(n(empty).history_complete,false);
assert.throws(()=>normalize(snapshot,{...expected,account_id:'act_899170029105750'},now),/invalid_creative_observation_snapshot/);
for(const extra of [{verified_days:[]},{artist_id:'forged'},{history_complete:true}])assert.throws(()=>n({...snapshot,...extra}),/invalid_creative_observation_snapshot/);
assert.ok(!Object.hasOwn(r,'spend_minor')&&!Object.hasOwn(r,'verified_days'));
console.log('Creative observation facts: bounded exact deduplication passed');
