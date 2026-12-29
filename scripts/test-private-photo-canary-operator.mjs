import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pushBranches,filterMatches,caseBlocks,caseAdmits} from './check-release-ref-routing.mjs';
import {operator,parsePayload,assertState} from './private-photo-canary-operator.mjs';
const closed={state:'CLOSED',active_slot:null,events:[]};
const event=(kind,slot,decision_ref=null)=>({kind,slot,decision_ref,at:'2026-12-29T11:00:00Z'});
const admitted={state:'READY',active_slot:1,events:[event('admitted',1,'review-0001')]};
const claimed={...admitted,state:'CLAIMED',events:[...admitted.events,event('claimed',1)]};
const stopped={state:'STOPPED',active_slot:null,events:[event('stopped',null)]};
assertState(closed);assertState(admitted);assertState(claimed);assertState(stopped);
assert.throws(()=>assertState({...closed,events:[event('claimed',1)]}));
assert.throws(()=>parsePayload('read','{"extra":true}'));
assert.throws(()=>parsePayload('admit1','{}'));
const calls=[];
const result=await operator('read',null,async(name)=>{calls.push(name);return closed},async()=>{throw Error('not needed')},async()=>{calls.push('zero-permit-readiness')});
assert.equal(result.zero_permits,true);
assert.deepEqual(calls,['service_read_image_preview_canary','zero-permit-readiness']);
await assert.rejects(operator('admit1',{},async(name)=>{assert.equal(name,'service_read_image_preview_canary');return closed},async()=>{},async()=>{throw Error('nonzero permits')}),/nonzero permits/);
await assert.rejects(operator('admit1',{},async()=>stopped,async()=>{throw Error('not needed')}),/phase/i);
// Current protected owner slot1 uses the atomic scoped admission, not legacy RPC.
const scoped={on_digest:'a'.repeat(64),expected_metadata:{source:'enquiry'},expires_at:'2026-12-29T11:30:00Z',decision_ref:'review-0001'};
let exactCalls=[];
const scopedResult=await operator('admit1',scoped,async(name,body)=>{
 exactCalls.push(name);
 if(name==='service_read_image_preview_canary')return exactCalls.length===1?closed:admitted;
 assert.equal(name,'service_admit_image_preview_canary_exact');
 assert.equal(body.p_on_digest,scoped.on_digest);
 return {admitted:true,slot:1,onDigest:scoped.on_digest};
},async p=>assert.equal(p,scoped),async()=>{});
assert.equal(scopedResult.active,1);
assert.deepEqual(exactCalls,['service_read_image_preview_canary','service_admit_image_preview_canary_exact','service_read_image_preview_canary']);
await assert.rejects(operator('admit2',scoped,async()=>claimed,async()=>{},async()=>{}),/phase/i);
let mutations=0;
await assert.rejects(operator('stop',null,async(name)=>{if(name.includes('read'))return closed;mutations++;throw Error('transport');},async()=>{}),/UNKNOWN/);
assert.equal(mutations,1);
const wf=readFileSync('.github/workflows/private-photo-canary-operator.yml','utf8');
const broad=['private-production-release.yml','private-production-release-observer.yml'].map(x=>readFileSync('.github/workflows/'+x,'utf8'));
assert.equal(pushBranches(wf).length,6);
for(const ref of pushBranches(wf)){
 assert.ok(!ref.includes('*'));for(const b of broad){assert.ok(!filterMatches(pushBranches(b),ref));for(const guard of caseBlocks(b))assert.ok(!caseAdmits(guard,ref))}
}
assert.ok(wf.includes("github.event.before != '0000000000000000000000000000000000000000'"));
assert.ok(wf.includes('APPROVED_SHA: ${{ github.event.before }}'));
assert.ok(wf.includes('git rev-list --parents -n 1 "$GITHUB_SHA"'));
assert.ok(wf.includes('git rev-parse "$GITHUB_SHA^{tree}"'));
assert.ok(!wf.includes('workflow_dispatch:'));
const source=readFileSync('scripts/private-photo-canary-operator.mjs','utf8');
assert.ok(source.includes("source='+e.APPROVED_SHA+' marker='+e.GITHUB_SHA+' payload="));
assert.ok(source.includes("query:readinessSql('photo-canary-dormant'),read_only:true"));
console.log('PHOTO_CANARY owner operator phase, read-only and no-retry fixture PASS');
