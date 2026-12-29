import assert from 'node:assert/strict';
import {planBindings,verifyResolved,verifyLatestSettings,verifySettingsStage,verifyPriorAttempt,verifyOwner,verifyDBEvidence,verifySourceCI} from './private-arrival-workers-off.mjs';
const p={count:3,inherit:2,extra:'pilot',previous:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const version=[{name:'opaque',type:'secret_text'},{name:'service',type:'service',service:'fixture',environment:'production'}];
const settings=[...version,{name:'pilot',type:'plain_text',text:'synthetic'}];
const plan=planBindings(p,settings,version);
assert.deepEqual(plan.upload,[{name:'opaque',type:'inherit',version_id:p.previous},{name:'service',type:'inherit',version_id:p.previous},{name:'pilot',type:'plain_text',text:'synthetic'},{name:'PRIVATE_ARRIVAL_GUIDE_ENABLED',type:'plain_text',text:'false'}]);
verifyResolved(plan.expected,plan.expected);
assert.deepEqual(plan.rollbackUpload,plan.upload.slice(0,-1));
assert.equal(plan.rollbackUpload.some(x=>x.name==='PRIVATE_ARRIVAL_GUIDE_ENABLED'),false);
verifyResolved(plan.prior,settings);
// A no-traffic upload exposes latest candidate binding representation in
// script settings, while an independently observed deployment still points
// at the old version. Any unrelated metadata/flag change remains denied.
verifyLatestSettings(plan,plan.expected);
verifySettingsStage(plan,plan.prior,'pre-upload');
assert.throws(()=>verifySettingsStage(plan,plan.expected,'pre-upload'));
verifySettingsStage(plan,plan.expected,'post-upload');
assert.throws(()=>verifySettingsStage(plan,plan.prior,'post-upload'));
assert.throws(()=>verifyLatestSettings(plan,plan.prior));
verifyLatestSettings(plan,plan.prior,true);
verifyLatestSettings(plan,plan.expected,true);
assert.throws(()=>verifyLatestSettings(plan,plan.expected.map(x=>x.name==='PRIVATE_ARRIVAL_GUIDE_ENABLED'?{...x,text:'true'}:x),true));
assert.throws(()=>verifyLatestSettings(plan,plan.expected.map(x=>x.name==='pilot'?{...x,text:'wrong'}:x),true));
for(const wrong of [plan.expected.slice(1),[...plan.expected,{name:'PRIVATE_ARRIVAL_CONTENT',type:'r2_bucket'}],
 plan.expected.map(x=>x.name==='PRIVATE_ARRIVAL_GUIDE_ENABLED'?{...x,text:'true'}:x),
 plan.expected.map(x=>x.name==='service'?{...x,type:'inherit'}:x)]) assert.throws(()=>verifyResolved(plan.expected,wrong));
assert.throws(()=>planBindings(p,settings,[...version,{name:'unexpected',type:'plain_text',text:'x'}]));
assert.throws(()=>planBindings(p,settings.map(x=>x.name==='pilot'?{name:'pilot',type:'secret_text'}:x),version));
assert.throws(()=>planBindings(p,settings,version.map(x=>x.name==='service'?{...x,service:'wrong'}:x)));
const booking=planBindings({count:1,inherit:1,extra:null,previous:p.previous},[{name:'limit',type:'ratelimit'}],[{name:'limit',type:'ratelimit'}]);
assert.deepEqual(booking.upload,[{name:'limit',type:'inherit',version_id:p.previous}]);
verifySettingsStage(booking,booking.prior,'pre-upload');
verifySettingsStage(booking,booking.expected,'post-upload');
assert.throws(()=>verifySettingsStage(booking,[...booking.expected,{name:'PRIVATE_ARRIVAL_GUIDE_ENABLED',type:'plain_text',text:'false'}],'post-upload'));
const e={GITHUB_REPOSITORY:'vvetrov41-lgtm/Vishar-site',GITHUB_REF_NAME:'release/private-crm-rc1769-arrival-workers-off',
 GITHUB_EVENT_NAME:'push',GITHUB_RUN_ATTEMPT:'1',GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_REPOSITORY_OWNER:'owner',
 PROJECT_REF:'vfjexhfdbrjmuxfdvbdx',GITHUB_SHA:'a'.repeat(40),ARRIVAL_DB_APPLY_SOURCE_SHA:'b'.repeat(40),ARRIVAL_DB_APPLY_RUN_ID:'12'};
e.ARRIVAL_WORKER_OFF_APPROVAL=`RESUME ARRIVAL WORKERS OFF after=52429290849 source=${e.GITHUB_SHA} database=${e.ARRIVAL_DB_APPLY_SOURCE_SHA} run=12`;
verifyOwner(e);
for(const change of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_TRIGGERING_ACTOR:'other'},{ARRIVAL_WORKER_OFF_APPROVAL:''},{PROJECT_REF:'wrong'}])assert.throws(()=>verifyOwner({...e,...change}));
const run={id:12,head_sha:e.ARRIVAL_DB_APPLY_SOURCE_SHA,head_branch:'release/private-crm-rc1769-backend-auth-arrival-apply',
 path:'.github/workflows/deploy-private-production-database.yml',event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1,actor:{login:'owner'},triggering_actor:{login:'owner'}};
const jobs={total_count:2,jobs:[{name:'Private CRM production database gate',conclusion:'success',steps:['Verify production state before the ARRIVAL apply','Apply production migrations without seed','Read back the ARRIVAL apply'].map(name=>({name,conclusion:'success'}))},{name:'Private CRM encrypted backup transfer',conclusion:'skipped'}]};
verifyDBEvidence(run,jobs,e);assert.throws(()=>verifyDBEvidence({...run,run_attempt:2},jobs,e));assert.throws(()=>verifyDBEvidence(run,{...jobs,jobs:[jobs.jobs[0]]},e));
const priorRun={id:52429290849,head_sha:'34039ed250a811080f46736f44c66414697a8145',path:'.github/workflows/private-arrival-workers-off.yml',
 head_branch:e.GITHUB_REF_NAME,event:'push',run_attempt:1,status:'completed',conclusion:'failure',actor:{login:'owner'},triggering_actor:{login:'owner'}};
const priorJobs={total_count:1,jobs:[{id:162184488279,name:'Exact predecessor-only Booking and Telegram OFF',conclusion:'failure',steps:[
 {name:'Build exact predecessor-only bundles without credentials or deployment',conclusion:'success'},
 {name:'Verify installed database and release exact isolated OFF versions',conclusion:'failure'}]}]};
verifyPriorAttempt(priorRun,priorJobs,'owner');
assert.throws(()=>verifyPriorAttempt({...priorRun,conclusion:'success'},priorJobs,'owner'));
assert.throws(()=>verifyPriorAttempt({...priorRun,run_attempt:2},priorJobs,'owner'));
const ci=['Static Validation','CRM and booking validation','Vishar skills integrity'].map(name=>({name,head_sha:e.GITHUB_SHA,event:'pull_request',status:'completed',conclusion:'success'}));
verifySourceCI(ci,e.GITHUB_SHA);assert.throws(()=>verifySourceCI(ci.slice(1),e.GITHUB_SHA));assert.throws(()=>verifySourceCI([...ci,{...ci[0],conclusion:'failure'}],e.GITHUB_SHA));
console.log('Arrival Worker exact owner/DB proof, version inheritance and OFF readback policy PASS');
