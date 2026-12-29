import assert from 'node:assert/strict';
import {verifyPhotoOwnerScopeIdentity,PREVIOUS_VERSION,PREVIOUS_DEPLOYMENT,PREVIOUS_SOURCE,RETAINED_SCRIPT_SOURCE,EXPECTED_INITIAL_DIGEST,assertObservedBaseline} from './verify-mcp-photo-owner-scope-annotations.mjs';
const annotation=(tag,run)=>({'workers/tag':tag,'workers/message':`MCP catalogue rollout ${tag} run ${run}/1`,'workers/triggered_by':'version_upload'});
const prior=annotation(PREVIOUS_SOURCE,'52537296206'),retained=annotation(RETAINED_SCRIPT_SOURCE,'52566538848');
const nextSource='1'.repeat(40),next=annotation(nextSource,'52599999999');
const binding={name:'synthetic',type:'plain_text',text:'false'};
const baselineSettings={annotations:retained,bindings:[binding],compatibility_date:'2026-08-22',logpush:false};
const before={mode:'before',settings:baselineSettings,current:{id:PREVIOUS_DEPLOYMENT,versions:[{version_id:PREVIOUS_VERSION,percentage:100}]},version:{id:PREVIOUS_VERSION,annotations:prior,resources:{bindings:[binding]}},baseline:null};
const digest=verifyPhotoOwnerScopeIdentity(before);
// Synthetic settings cannot equal the private pinned baseline. Reject predeploy
// even with otherwise exact prior version and retained upload annotations.
assert.throws(()=>verifyPhotoOwnerScopeIdentity({...before,mode:'predeploy',baseline:digest}),/photo_owner_scope_identity_conflict/);
assert.throws(()=>verifyPhotoOwnerScopeIdentity({...before,mode:'predeploy',baseline:EXPECTED_INITIAL_DIGEST}),/photo_owner_scope_identity_conflict/);
assert.doesNotThrow(()=>assertObservedBaseline(EXPECTED_INITIAL_DIGEST));
assert.throws(()=>assertObservedBaseline(digest),/photo_owner_scope_identity_conflict/);
const candidate='11111111-1111-4111-8111-111111111111',deployment='22222222-2222-4222-8222-222222222222',restored='33333333-3333-4333-8333-333333333333';
const after={...before,mode:'after',settings:{...baselineSettings,annotations:next},current:{id:deployment,versions:[{version_id:candidate,percentage:100}]},version:{id:candidate,annotations:next,resources:{bindings:[binding]}},baseline:digest,approvedSource:nextSource,releaseMessage:next['workers/message'],expectedDeployment:deployment,expectedVersion:candidate};
assert.equal(verifyPhotoOwnerScopeIdentity(after),digest);
const rollback={...after,mode:'rollback',current:{id:restored,versions:[{version_id:PREVIOUS_VERSION,percentage:100}]},version:before.version,expectedDeployment:restored};
assert.equal(verifyPhotoOwnerScopeIdentity(rollback),digest);
for(const bad of [
 {...before,current:{...before.current,id:'44444444-4444-4444-8444-444444444444'}},
 {...before,settings:{...baselineSettings,annotations:prior}},
 {...after,settings:{...after.settings,annotations:{...next,extra:'unknown'}}},
 {...after,settings:{...after.settings,annotations:retained}},
 {...after,settings:{...after.settings,logpush:true}},
 {...after,version:{...after.version,resources:{bindings:[{...binding,text:'true'}]}}},
 {...rollback,expectedDeployment:deployment},
 {...rollback,settings:{...rollback.settings,annotations:prior}},
 {...rollback,version:{...rollback.version,annotations:next}},
])assert.throws(()=>verifyPhotoOwnerScopeIdentity(bad),/photo_owner_scope_identity_conflict/);
console.log('PASS exact observed retained annotations, next receipt/rollback, full nonannotation digest and foreign drift refusal');
