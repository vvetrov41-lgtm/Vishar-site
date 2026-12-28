import test from 'node:test';import assert from 'node:assert/strict';import {journalTransition as step,inspectJournal} from './admitted-journal-model.mjs';
const scope={actorId:'actor',artistId:'artist',sessionId:'session',jobId:'job'};
const a={...scope,revision:'v1',admissionChallenge:'r1',generation:1,validUntil:100};
const b={...scope,revision:'v2',admissionChallenge:'r2',generation:2,validUntil:100};
const c={...scope,revision:'v3',admissionChallenge:'r3',generation:3,validUntil:100};
const attempt={...a,operationId:'p1'};
const install=(record,admission=a,expected=null)=>step(scope,record,{action:'install',receipt:{...admission,outcome:'admitted'},challenge:admission.admissionChallenge,expected},{...admission,eligible:true,clockFresh:true,serverNow:10});
const reserve=(record,at=attempt,admission=a)=>step(scope,record,{action:'reserve',attempt:at},{...admission,eligible:true,clockFresh:true,serverNow:10});
const start=()=>install(undefined).record;
const pending=()=>reserve(start()).record;
const retired=(record,receiptPatch={},expected=attempt,observation=b)=>step(scope,record,{action:'replaceRetired',expected,epoch:3,refreshId:'refresh-1',receipt:{outcome:'retired_admission',retiredAttempt:attempt,currentAdmission:b,refreshId:'refresh-1',...receiptPatch}},{...observation,eligible:true,clockFresh:true,serverNow:10,epoch:observation.epoch??3});
const denied=(result,record)=>{assert.equal(result.outcome,'unavailable');assert.equal(result.record,record);};
test('missing journal never authorizes reservation',()=>denied(reserve(undefined),undefined));
test('exact recovery receipt installs admission without preparing or cancelling',()=>assert.deepEqual(install(undefined),{record:{schema:2,state:'admitted',admission:a},outcome:'installed'}));
test('install requires expected absence',()=>denied(install(undefined,a,a),undefined));
test('reserve persists all attempt admission fields',()=>assert.deepEqual(reserve(start()),{record:{schema:2,state:'pending',admission:a,attempt},outcome:'stored'}));
test('two reservations cannot overwrite first',()=>{const p=pending();denied(reserve(p,{...attempt,operationId:'p2'}),p);});
test('old revision or admission cannot reserve',()=>{const r=start();denied(reserve(r,attempt,b),r);denied(reserve(r,{...attempt,admissionChallenge:'wrong'}),r);});
test('unused admission can advance only with exact CAS',()=>{const r=start();denied(install(r,b,null),r);assert.deepEqual(install(r,b,a),{record:{schema:2,state:'admitted',admission:b},outcome:'installed'});});
test('replayed recovery cannot replace newer admission',()=>{const r=install(start(),b,a).record;denied(install(r,a,b),r);});
test('fresh admission alone cannot overwrite unresolved attempt',()=>{const r=pending();denied(install(r,b,a),r);});
test('exact retirement receipt allows fresh admission, not automatic reservation',()=>assert.deepEqual(retired(pending()),{record:{schema:2,state:'admitted',admission:b},outcome:'retired'}));
test('timeout or ordinary clear cannot retire',()=>{const r=pending();denied(retired(r,{outcome:'clear'}),r);denied(retired(r,{outcome:'still_uncertain'}),r);});
test('stale receipt cannot clear later pending attempt',()=>{const r=reserve(retired(pending()).record,{...b,operationId:'p2'},b).record;denied(retired(r),r);});
test('wrong challenge, actor, generation and revision deny retirement',()=>{const r=pending();denied(retired(r,{refreshId:'wrong'}),r);denied(retired(r,{retiredAttempt:{...attempt,actorId:'other'}}),r);denied(retired(r,{retiredAttempt:{...attempt,generation:2,validUntil:100}}),r);denied(retired(r,{retiredAttempt:{...attempt,revision:'wrong'}}),r);});
test('stale current observation denies retirement',()=>{const r=pending();denied(retired(r,{},attempt,c),r);});
test('wrong expected local attempt denies CAS',()=>{const r=pending();denied(retired(r,{}, {...attempt,operationId:'other'}),r);});
test('ineligible observation cannot install or reserve',()=>denied(step(scope,undefined,{action:'install',receipt:{...a,outcome:'admitted'},expected:null,challenge:'r1'},{...a,eligible:false}),undefined));
test('malformed pending record never becomes clear',()=>{const r={state:'pending',admission:a};denied(reserve(r),r);denied(install(r,b,a),r);});
test('foreign observation never accesses journal',()=>{const r=pending();denied(step(scope,r,{action:'reserve',attempt},{...a,actorId:'other',eligible:true,clockFresh:true,serverNow:10}),r);});

test('unknown schema and malformed or foreign stored record fail closed on read',()=>{const r=pending();for(const bad of [{...r,schema:1},{...r,attempt:undefined},{...r,admission:{...r.admission,actorId:'other'}}]){assert.deepEqual(inspectJournal(scope,bad),{outcome:'unavailable'});denied(install(bad,b,a),bad);}});
test('read projects only canonical fields and never exposes unrelated record fields',()=>{const r=pending();assert.deepEqual(inspectJournal(scope,{...r,extra:'ignored',attempt:{...r.attempt,extra:'ignored'}}),{outcome:'read',record:r});});

test('expired or unknown host time cannot install or reserve; pending is not erased',()=>{
 const r=start(),p=pending();
 for(const patch of [{serverNow:100},{clockFresh:false},{serverNow:undefined}]){
  const view={...a,eligible:true,clockFresh:true,serverNow:10,...patch};
  denied(step(scope,r,{action:'reserve',attempt},view),r);
  denied(step(scope,undefined,{action:'install',receipt:{...a,outcome:'admitted'},challenge:'r1',expected:null},view),undefined);
 }
 assert.equal(inspectJournal(scope,p).record.attempt.validUntil,100);
});
test('exact receipt expiry must match local attempt and observation',()=>{
 const r=start();denied(reserve(r,{...attempt,validUntil:101}),r);
 const p=pending();denied(retired(p,{retiredAttempt:{...attempt,validUntil:101}}),p);
});
test('same retirement correlation cannot replace a record twice',()=>{
 const r=retired(pending()).record;denied(retired(r),r);
});
test('restore own bound attempt after expiry and changed revision without rearming',()=>{
 const receipt={outcome:'pending',challenge:'rr',currentRevision:'v9',originalAttempt:attempt};
 const view={...scope,recovery:'pending',currentRevision:'v9',originalAttempt:attempt,serverNow:999};
 const req={action:'restoreBound',expected:null,challenge:'rr',receipt};
 const restored=step(scope,undefined,req,view);
 assert.equal(restored.outcome,'restored');assert.deepEqual(restored.record,pending());
 denied(step(scope,restored.record,req,view),restored.record);
 denied(step(scope,undefined,{...req,challenge:'wrong'},view),undefined);
 denied(step(scope,undefined,req,{...view,currentRevision:'v8'}),undefined);
 denied(step(scope,undefined,req,{...view,originalAttempt:{...attempt,actorId:'other'}}),undefined);
});

const settlement=(record,outcome='safe_to_confirm_again',patch={},viewPatch={})=>{
 const receipt={...attempt,outcome,currentRevision:'v2',refreshId:'refresh-bound'};
 const observation={...scope,currentRevision:'v2',epoch:4,settlement:{...attempt,outcome,currentRevision:'v2'},...viewPatch};
 return step(scope,record,{action:'settleBound',expected:attempt,receipt,epoch:4,refreshId:'refresh-bound',...patch},observation);
};
test('bound settlement requires separate exact terminal observation and retains durable proof',()=>{
 const p=pending(),r=settlement(p);
 assert.equal(r.outcome,'settled');assert.equal(r.record.state,'settled');
 assert.deepEqual(inspectJournal(scope,r.record).record,r.record);
 denied(settlement(r.record),r.record);
 for(const patch of [{settlement:undefined},{epoch:5},{currentRevision:'v3'},{settlement:{...attempt,outcome:'cancelled',currentRevision:'v2'}}])denied(settlement(p,'safe_to_confirm_again',{},patch),p);
 denied(settlement(p,'safe_to_confirm_again',{refreshId:'wrong'}),p);
});
test('settled safe operation requires explicit fresh admission and exact attempt CAS',()=>{
 const r=settlement(pending()).record;
 denied(reserve(r),r);denied(install(r,b,a),r);
 const next=step(scope,r,{action:'install',receipt:{...b,outcome:'admitted'},challenge:'r2',expected:a,expectedAttempt:attempt},{...b,eligible:true,clockFresh:true,serverNow:10});
 assert.equal(next.outcome,'installed');assert.equal(next.record.state,'admitted');
});
test('cancelled settled record never re-arms even on apparent fresh admission',()=>{
 const r=settlement(pending(),'cancelled').record;
 denied(step(scope,r,{action:'install',receipt:{...b,outcome:'admitted'},challenge:'r2',expected:a,expectedAttempt:attempt},{...b,eligible:true,clockFresh:true,serverNow:10}),r);
 denied(reserve(r),r);
});

test('unbound retirement cannot apply a stale host epoch',()=>{const p=pending();denied(retired(p,{},attempt,{...b,epoch:4}),p);denied(retired(p,{},attempt,{...b,epoch:0}),p);});
