import test from 'node:test';
import assert from 'node:assert/strict';
import { initial, transition, changeObservation } from './admission-fence-model.mjs';
const scope={artistId:'artist',sessionId:'session',jobId:'job'};
const auth=(actor='a',now=10)=>({authorized:true,actor,now,validUntil:100});
const recover=(state,challenge='r1',actor='a',revision=state.revision,expectedGeneration=state.admissions.find(a=>a.actor===actor)?.generation??0)=>transition(state,{scope,action:'recover',challenge,revision,expectedGeneration},auth(actor));
const prepare=(state,generation=1,attempt='p1',actor='a',revision=state.revision,now=10,admissionChallenge=state.admissions.find(a=>a.actor===actor)?.history.find(a=>a.generation===generation)?.challenge)=>transition(state,{scope,action:'prepare',generation,attempt,revision,admissionChallenge},auth(actor,now));
const reconcile=(state,generation=1,attempt='p1',actor='a')=>transition(state,{scope,action:'reconcile',generation,attempt,revision:state.revision,originalRevision:'v1',admissionChallenge:'r1',challenge:'reconcile-1',currentGeneration:state.admissions.find(a=>a.actor===actor)?.generation,currentAdmissionChallenge:state.admissions.find(a=>a.actor===actor)?.history.at(-1)?.challenge},auth(actor));
const fresh=()=>initial(scope,'v1');
const unavailable=(result,state)=>{assert.equal(result.outcome,'unavailable');assert.equal(result.state,state);};
test('recovery fences delayed unbound prepare, requires fresh admission',()=>{
 const a=recover(fresh());const b=recover(a.state,'r2');assert.equal(b.generation,2);unavailable(prepare(b.state),b.state);assert.equal(prepare(b.state,2).outcome,'prepared');
});
test('prepare first: recovery restores exact own binding, not new admission',()=>{
 const p=prepare(recover(fresh()).state);const r=recover(p.state,'r2');assert.equal(r.outcome,'pending');assert.equal(r.attempt,'p1');assert.equal(r.state,p.state);
});
test('foreign active binding stays unavailable without identity disclosure',()=>{
 const p=prepare(recover(fresh()).state);assert.deepEqual(recover(p.state,'r2','b'),{state:p.state,outcome:'unavailable'});
});
test('cross-actor admission never authorizes prepare',()=>{const a=recover(fresh());unavailable(prepare(a.state,1,'p1','b'),a.state);});
test('unauthorized or wrong scope cannot recover',()=>{const s=fresh();unavailable(transition(s,{scope,action:'recover',revision:'v1',challenge:'r'},{...auth(),authorized:false}),s);unavailable(transition(s,{scope:{...scope,artistId:'other'},action:'recover',revision:'v1',challenge:'r'},auth()),s);});
test('expired and missing admission refuse',()=>{const s=fresh();unavailable(prepare(s),s);const a=recover(s);unavailable(prepare(a.state,1,'p1','a','v1',100),a.state);});
test('stale revision, ABA observation, and ineligible occurrence refuse',()=>{const a=recover(fresh());const b=changeObservation(a.state,'v2',true);unavailable(prepare(b,1,'p1','a','v1'),b);const c=changeObservation(b,'v1',true);unavailable(prepare(c),c);const d=changeObservation(c,'v3',false);unavailable(recover(d,'r2'),d);});
test('replayed recovery challenge cannot advance current admission',()=>{const a=recover(fresh());const b=recover(a.state,'r2');unavailable(recover(b.state,'r1'),b.state);unavailable(recover(b.state,'r2'),b.state);});
test('lost prepare reply cannot authorize another prepare or retire existing binding',()=>{const p=prepare(recover(fresh()).state);unavailable(prepare(p.state,1,'p2'),p.state);unavailable(reconcile(p.state),p.state);});
test('missing binding is not safe until admission was superseded',()=>{const a=recover(fresh());unavailable(reconcile(a.state),a.state);const b=recover(a.state,'r2');const r=reconcile(b.state);assert.equal(r.outcome,'retired_admission');assert.equal(r.state,b.state);assert.equal(r.challenge,'reconcile-1');});
test('foreign reservation also blocks retired-admission receipt',()=>{const a=recover(fresh());const b=recover(a.state,'r2');const c=recover(b.state,'r3','b');const p=prepare(c.state,1,'p2','b');unavailable(reconcile(p.state),p.state);});
test('lost admission receipt can be fenced by explicit new recovery',()=>{const a=recover(fresh());const b=recover(a.state,'r2');unavailable(prepare(b.state,1),b.state);assert.equal(prepare(b.state,2).outcome,'prepared');});
test('no action in model cancels or dispatches a message',()=>{const a=recover(fresh());unavailable(transition(a.state,{scope,action:'cancel',attempt:'p1'},auth()),a.state);});

test('delayed unique recovery from old observation cannot retire a newer admission',()=>{const a=recover(fresh());const b=recover(a.state,'r2');unavailable(recover(b.state,'delayed','a','v1',1),b.state);});
test('retirement requires the exact original admission generation, revision and challenge',()=>{const a=recover(fresh());const b=recover(a.state,'r2');const request={scope,action:'reconcile',attempt:'p1',generation:1,revision:'v1',originalRevision:'v1',admissionChallenge:'r1',challenge:'rr',currentGeneration:2,currentAdmissionChallenge:'r2'};unavailable(transition(b.state,{...request,admissionChallenge:'different'},auth()),b.state);unavailable(transition(b.state,{...request,originalRevision:'v0'},auth()),b.state);assert.equal(transition(b.state,request,auth()).outcome,'retired_admission');});

test('prepare requires exact server-issued admission challenge',()=>{const a=recover(fresh());unavailable(prepare(a.state,1,'p1','a','v1',10,'wrong'),a.state);});
