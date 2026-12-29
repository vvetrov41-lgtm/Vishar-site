import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {planExistingBindings,verifyResolved,verifyLatestSettings,verifyCandidateInventory,waitForOffBoundary,verifyPriorAttempt,verifyOwner,verifyDBEvidence,verifySourceCI} from './private-arrival-workers-off.mjs';
const prior=[{name:'opaque',type:'secret_text'},{name:'service',type:'service',service:'fixture',environment:'production'},{name:'pilot',type:'plain_text',text:'synthetic'}];
const priorBody='{"error":"not_found"}';
const p={count:3,addFlag:true,previous:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',candidate:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',host:'example.invalid',priorBoundary:{type:'application/json; charset=utf-8',bodySha:createHash('sha256').update(priorBody).digest('hex')}};
const flag={name:'PRIVATE_ARRIVAL_GUIDE_ENABLED',type:'plain_text',text:'false'};
const plan=planExistingBindings(p,prior,prior);
assert.deepEqual(plan.prior.map(b=>b.name),['opaque','pilot','service']);
verifyResolved(plan.expected,[...prior,flag]);
assert.throws(()=>planExistingBindings(p,[...prior,flag],prior));
assert.throws(()=>planExistingBindings(p,prior,prior.map(b=>b.name==='service'?{...b,service:'wrong'}:b)));
for(const wrong of [[...prior],[...prior,{...flag,text:'true'}],[...prior,flag,{name:'PRIVATE_ARRIVAL_CONTENT',type:'r2_bucket'}], [...prior.filter(x=>x.name!=='service'),flag]])assert.throws(()=>verifyResolved(plan.expected,wrong));
verifyLatestSettings(plan,plan.expected);assert.throws(()=>verifyLatestSettings(plan,plan.prior));verifyLatestSettings(plan,plan.prior,true);
const booking=planExistingBindings({count:1,addFlag:false},[{name:'limit',type:'ratelimit'}],[{name:'limit',type:'ratelimit'}]);
assert.deepEqual(booking.expected,booking.prior);
verifyCandidateInventory(p,[{id:p.candidate},{id:p.previous}]);
assert.throws(()=>verifyCandidateInventory(p,[{id:'unexpected'},{id:p.candidate},{id:p.previous}]));
assert.throws(()=>verifyCandidateInventory(p,[{id:p.candidate},{id:'unexpected'}]));
const stale=()=>new Response(priorBody,{status:404,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const expected=()=>new Response('This link is unavailable',{status:404,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-robots-tag':'noindex'}});
let read=0,checks=0,sleeps=0;
await waitForOffBoundary(p,async()=>{checks++},{fetchImpl:async()=>++read===1?stale():expected(),sleep:async()=>{sleeps++}});
assert.equal(read,2);assert.equal(sleeps,1);assert.ok(checks>=read);
read=0;sleeps=0;await assert.rejects(waitForOffBoundary(p,async()=>{}, {fetchImpl:async()=>{read++;return new Response('different',{status:404,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}})},sleep:async()=>{sleeps++}}),/off_boundary_drift/);assert.equal(read,1);assert.equal(sleeps,0);
read=0;await assert.rejects(waitForOffBoundary(p,async()=>{}, {fetchImpl:async()=>{read++;return stale()},sleep:async()=>{}}),/off_propagation_timeout/);assert.equal(read,5);
read=0;checks=0;await assert.rejects(waitForOffBoundary(p,async()=>{if(++checks===2)throw Error('traffic changed')},{fetchImpl:async()=>{read++;return stale()},sleep:async()=>{}}),/traffic changed/);assert.equal(read,1);
const e={GITHUB_REPOSITORY:'vvetrov41-lgtm/Vishar-site',GITHUB_REF_NAME:'release/private-crm-rc1769-arrival-workers-off',
 GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',
 PROJECT_REF:'vfjexhfdbrjmuxfdvbdx',GITHUB_SHA:'a'.repeat(40),ARRIVAL_DB_APPLY_SOURCE_SHA:'b'.repeat(40),ARRIVAL_DB_APPLY_RUN_ID:'12'};
e.ARRIVAL_WORKER_OFF_APPROVAL=`RESUME ARRIVAL WORKERS OFF after=52496460077 source=${e.GITHUB_SHA} database=${e.ARRIVAL_DB_APPLY_SOURCE_SHA} run=12`;
verifyOwner(e);
for(const change of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{ARRIVAL_WORKER_OFF_APPROVAL:''},{PROJECT_REF:'wrong'}])assert.throws(()=>verifyOwner({...e,...change}));
const run={id:12,head_sha:e.ARRIVAL_DB_APPLY_SOURCE_SHA,head_branch:'release/private-crm-rc1769-backend-auth-arrival-apply',
 path:'.github/workflows/deploy-private-production-database.yml',event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'}};
const jobs={total_count:2,jobs:[{name:'Private CRM production database gate',conclusion:'success',steps:['Verify production state before the ARRIVAL apply','Apply production migrations without seed','Read back the ARRIVAL apply'].map(name=>({name,conclusion:'success'}))},{name:'Private CRM encrypted backup transfer',conclusion:'skipped'}]};
verifyDBEvidence(run,jobs,e);assert.throws(()=>verifyDBEvidence({...run,run_attempt:2},jobs,e));assert.throws(()=>verifyDBEvidence(run,{...jobs,jobs:[jobs.jobs[0]]},e));
const priorRun={id:52496460077,head_sha:'2f55934615dfae0f053691fce51b9eca56510adb',path:'.github/workflows/private-arrival-workers-off.yml',
 head_branch:e.GITHUB_REF_NAME,event:'push',run_attempt:1,status:'completed',conclusion:'failure',actor:{login:'owner'},triggering_actor:{login:'owner'}};
const priorJobs={total_count:1,jobs:[{id:162407270089,name:'Exact predecessor-only Booking and Telegram OFF',conclusion:'failure',steps:[
 {name:'Build exact predecessor-only bundles without credentials or deployment',conclusion:'success'},
 {name:'Verify installed database and release exact isolated OFF versions',conclusion:'failure'}]}]};
verifyPriorAttempt(priorRun,priorJobs,'owner');
assert.throws(()=>verifyPriorAttempt({...priorRun,conclusion:'success'},priorJobs,'owner'));
assert.throws(()=>verifyPriorAttempt({...priorRun,run_attempt:2},priorJobs,'owner'));
const ci=['Static Validation','CRM and booking validation','Vishar skills integrity'].map(name=>({name,head_sha:e.GITHUB_SHA,event:'pull_request',status:'completed',conclusion:'success'}));
verifySourceCI(ci,e.GITHUB_SHA);assert.throws(()=>verifySourceCI(ci.slice(1),e.GITHUB_SHA));assert.throws(()=>verifySourceCI([...ci,{...ci[0],conclusion:'failure'}],e.GITHUB_SHA));
console.log('Arrival Worker exact owner/DB proof, existing-only promotion and bounded OFF readback policy PASS');
