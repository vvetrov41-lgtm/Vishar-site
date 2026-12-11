import test from 'node:test';
import assert from 'node:assert/strict';
import { initial, transition, changeObservation } from './admission-fence-model.mjs';
import { journalTransition } from './admitted-journal-model.mjs';
import { runConfirmedAttempt } from './confirmed-attempt-model.mjs';

const scope={artistId:'artist',sessionId:'session',jobId:'job'};
const localScope={...scope,actorId:'a'};
const auth=(now=10,actor='a')=>({authorized:true,actor,now,validUntil:100});
const recover=(s,challenge,expectedGeneration)=>transition(s,{scope,action:'recover',revision:s.revision,challenge,expectedGeneration},auth());
const observation=a=>({...a,eligible:true});
const install=(r,expected=null,record)=>journalTransition(localScope,record,{action:'install',receipt:r,challenge:r.challenge,expected},observation(r));
const retireRequest={scope,action:'reconcile',attempt:'p1',generation:1,originalRevision:'v1',admissionChallenge:'r1',revision:'v1',currentGeneration:2,currentAdmissionChallenge:'r2',challenge:'rr'};
function pending(){
 const a=recover(initial(scope,'v1'),'r1',0), j=install(a);
 assert.equal(j.outcome,'installed');
 const attempt={...j.record.admission,operationId:'p1'};
 const p=journalTransition(localScope,j.record,{action:'reserve',attempt},observation(a));
 assert.equal(p.outcome,'stored');
 return {a,p,attempt};
}
test('actual synthetic server receipts install and replace the exact retired unbound attempt',()=>{
 const {a,p,attempt}=pending(),b=recover(a.state,'r2',1);
 const receipt=transition(b.state,retireRequest,auth());
 const r=journalTransition(localScope,p.record,{action:'replaceRetired',expected:attempt,receipt,refreshId:'rr'},observation(b));
 assert.equal(r.outcome,'retired');assert.equal(r.record.admission.generation,2);
 assert.equal(transition(b.state,{scope,action:'prepare',generation:1,admissionChallenge:'r1',revision:'v1',attempt:'p1'},auth()).outcome,'unavailable');
 const next=journalTransition(localScope,r.record,{action:'reserve',attempt:{...r.record.admission,operationId:'p2'}},observation(b));
 assert.equal(next.outcome,'stored');
 assert.equal(journalTransition(localScope,next.record,{action:'replaceRetired',expected:attempt,receipt,refreshId:'rr'},observation(b)).outcome,'unavailable');
});
test('stale current admission cannot authorize retirement after a newer recovery',()=>{
 const {a}=pending(),b=recover(a.state,'r2',1),c=recover(b.state,'r3',2);
 assert.equal(transition(c.state,retireRequest,auth()).outcome,'unavailable');
});
test('current admission must be live and not invalidated by observation ABA',()=>{
 const {a}=pending(),b=recover(a.state,'r2',1);
 assert.equal(transition(b.state,retireRequest,auth(100)).outcome,'unavailable');
 const c=changeObservation(changeObservation(b.state,'v2',true),'v1',true);
 assert.equal(transition(c,retireRequest,auth()).outcome,'unavailable');
});
test('prepare receipt connects to actual orchestration without fabricating identity',async()=>{
 const a=recover(initial(scope,'v1'),'r1',0), j=install(a);
 let state=a.state,record=j.record,called=0;
 const attempt={...record.admission,operationId:'p1'}, view={...attempt,epoch:1,eligible:true};
 const result=await runConfirmedAttempt(view,{
  current:()=>view,
  reserve:async x=>{const r=journalTransition(localScope,record,{action:'reserve',attempt:x},observation(a));record=r.record;return {state:r.outcome,attempt:record.attempt};},
  prepare:async x=>{const r=transition(state,{scope,action:'prepare',generation:x.generation,admissionChallenge:x.admissionChallenge,revision:x.revision,attempt:x.operationId},auth());state=r.state;return r;},
  cancel:async x=>{called++;assert.equal(state.active.attempt,x.operationId);throw Error('synthetic lost response');}
 });
 assert.equal(called,1);assert.equal(result.outcome,'still_uncertain');assert.equal(record.state,'pending');
 assert.equal(recover(state,'r2',1).outcome,'pending');
});
test('foreign actor receives no receipt fields for a guessed retirement',()=>{
 const {a}=pending(),b=recover(a.state,'r2',1);
 assert.deepEqual(transition(b.state,retireRequest,auth(10,'b')),{state:b.state,outcome:'unavailable'});
});
