import assert from 'node:assert/strict';
import {assertMarketingSpendRefresh,marketingRefreshFailure,runSharedMarketingSpendRefresh,createProductionScheduler} from '../workers/telegram-production-scheduler.js';
const A='act_2128002004809955',B='act_899170029105750';
const result={status:'ok',accounts:[{account_id:A,status:'applied'},{account_id:B,status:'throttled'}]};
assert.deepEqual(assertMarketingSpendRefresh(result),{applied:1,duplicate:0,stale:0,throttled:1});
for(const payload of [{status:'partial_failure',accounts:result.accounts},{status:'ok',accounts:[]},{status:'ok',accounts:[result.accounts[0],result.accounts[0]]},{status:'ok',accounts:[{account_id:'act_1',status:'applied'}]},{status:'ok',accounts:[{account_id:A,status:'constructor'}]}]){
 assert.throws(()=>assertMarketingSpendRefresh(payload),/invalid marketing spend/);
}
const calls=[];
const env={VISHAR_ENVIRONMENT:'production',MARKETING_SPEND_SHARED_REFRESH_ENABLED:'true',META_ANALYTICS_SERVICE:{fetch:async(url,init)=>{calls.push([url,init]);return Response.json(result);}}};
assert.deepEqual(await runSharedMarketingSpendRefresh(env),{applied:1,duplicate:0,stale:0,throttled:1});
assert.deepEqual(calls,[['https://meta-analytics.internal/internal/marketing-spend/refresh',{method:'POST'}]]);
await assert.rejects(runSharedMarketingSpendRefresh({}),/marketing spend refresh failed/);
await assert.rejects(runSharedMarketingSpendRefresh({...env,META_ANALYTICS_SERVICE:{fetch:async()=>Response.json({status:'partial_failure'},{status:503})}}),/marketing spend refresh failed/);
let baseCompleted=0;
const scheduler=createProductionScheduler({scheduled(_c,_e,ctx){ctx.waitUntil(Promise.resolve().then(()=>baseCompleted++));}});
async function tick(e){const tasks=[];scheduler.scheduled({},e,{waitUntil:p=>tasks.push(p)});await Promise.all(tasks);}
calls.length=0;
await tick({...env,MARKETING_SPEND_SHARED_REFRESH_ENABLED:'false'});
await tick({...env,VISHAR_ENVIRONMENT:'staging'});
assert.equal(calls.length,0);
await tick(env);assert.equal(calls.length,1);
await assert.rejects(tick({...env,META_ANALYTICS_SERVICE:{fetch:async()=>Response.json({status:'partial_failure'},{status:503})}}),/marketing spend refresh failed/);
assert.equal(baseCompleted,4);
console.log('Marketing spend scheduler: bounded summary, production flag and independent siblings verified');

assert.deepEqual(marketingRefreshFailure(503,{status:'partial_failure',accounts:[{account_id:A,status:'failed',stage:'configuration',reason:'invalid_key_map',secret:'never log'},{account_id:B,status:'failed',stage:'deliver',reason:'arbitrary sensitive text'}]}),{http_status:503,result:'partial_failure',accounts:[{account_id:A,stage:'configuration',reason:'invalid_key_map'},{account_id:B,stage:'deliver',reason:'failed'}]});
assert.deepEqual(marketingRefreshFailure(404,null),{http_status:404,result:'unrecognized',accounts:[]});
assert.deepEqual(marketingRefreshFailure(503,{status:'unconfigured',accounts:[{account_id:'invalid',status:'failed',stage:'configuration'},{account_id:A,status:'failed',stage:'arbitrary private text'}]}),{http_status:503,result:'unconfigured',accounts:[]});
await assert.rejects(runSharedMarketingSpendRefresh({...env,META_ANALYTICS_SERVICE:{fetch:async()=>new Response('x'.repeat(4097),{status:503})}}),/marketing spend refresh failed/);

// These are fixed codes from the Meta producer, and are diagnostic only.
for(const reason of ['delivery_network','delivery_invalid_snapshot','delivery_access_denied','delivery_not_found','delivery_rate_limited','delivery_unavailable','delivery_redirect','delivery_upstream_error','delivery_rejected']){
  const payload=stage=>({status:'partial_failure',accounts:[{account_id:A,status:'failed',stage,reason,body:'never retain payload'}]});
  assert.deepEqual(marketingRefreshFailure(503,payload('deliver')),{http_status:503,result:'partial_failure',accounts:[{account_id:A,stage:'deliver',reason}]});
  assert.deepEqual(marketingRefreshFailure(503,payload('collect')),{http_status:503,result:'partial_failure',accounts:[{account_id:A,stage:'collect',reason:'failed'}]});
}

const {observedDeliveryOutages,handleMarketingSpendIncident,MARKETING_SPEND_INCIDENT_URL}=await import('../workers/lib/marketing-spend-incident.mjs');
const outage={status:'partial_failure',accounts:[{account_id:A,status:'failed',stage:'deliver',reason:'delivery_network'},{account_id:B,status:'throttled'}]};
assert.deepEqual(observedDeliveryOutages(503,outage),[A]);
for(const patch of [{stage:'collect'},{reason:'delivery_access_denied'},{reason:'delivery_not_found'},{reason:'delivery_rate_limited'}])assert.deepEqual(observedDeliveryOutages(503,{...outage,accounts:[{...outage.accounts[0],...patch}]}),[]);
assert.deepEqual(observedDeliveryOutages(503,{...outage,accounts:[outage.accounts[0],outage.accounts[0]]}),[]);
const routed=[];
const outageEnv={...env,MARKETING_SPEND_OUTAGE_ALERTS_ENABLED:'true',META_ANALYTICS_SERVICE:{fetch:async()=>Response.json(outage,{status:503})},TATTOOAI_SERVICE:{fetch:async(url,init)=>{routed.push([url,JSON.parse(init.body)]);return Response.json({created:1});}}};
await assert.rejects(runSharedMarketingSpendRefresh(outageEnv),/marketing spend refresh failed/);
assert.deepEqual(routed,[[MARKETING_SPEND_INCIDENT_URL,{accounts:[A]}]]);
await assert.rejects(runSharedMarketingSpendRefresh({...outageEnv,MARKETING_SPEND_OUTAGE_ALERTS_ENABLED:'false'}),/marketing spend refresh failed/);
assert.equal(routed.length,1);
const receiver={VISHAR_ENVIRONMENT:'production',MARKETING_SPEND_RECEIVE_ENABLED:'true',MARKETING_SPEND_OUTAGE_ALERTS_ENABLED:'true',MARKETING_SPEND_KEYS:JSON.stringify({[A]:'s'.repeat(40)})};
const req=(url=MARKETING_SPEND_INCIDENT_URL,accounts=[A,B])=>new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accounts})});
const notified=[];
const notify=async account=>{notified.push(account);return 1;};
assert.equal((await handleMarketingSpendIncident(req('https://public.example.invalid/internal/marketing-spend/incident'),receiver,notify)).status,404);
assert.equal((await handleMarketingSpendIncident(req(),{...receiver,MARKETING_SPEND_RECEIVE_ENABLED:'false'},notify)).status,404);
assert.equal((await handleMarketingSpendIncident(req(),{...receiver,MARKETING_SPEND_OUTAGE_ALERTS_ENABLED:'false'},notify)).status,404);
assert.equal((await handleMarketingSpendIncident(req(MARKETING_SPEND_INCIDENT_URL,[A,A]),receiver,notify)).status,400);
assert.equal(notified.length,0);
assert.deepEqual(await (await handleMarketingSpendIncident(req(),receiver,notify)).json(),{created:1});
assert.deepEqual(notified,[A]);
const {default:entry}=await import('../workers/tattooai-entry.js');
assert.equal((await entry.fetch(req('https://public.example.invalid/internal/marketing-spend/incident'),receiver,{})).status,404);
console.log('Marketing spend incident: scoped delivery, independent kill switches and receiver key boundary verified');

const {runSharedCreativeObservationRefresh,creativeObservationPilotEligible}=await import('../workers/telegram-production-scheduler.js');
const historyCalls=[];
const historyEnv={VISHAR_ENVIRONMENT:'production',MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:'true',
 META_ANALYTICS_SERVICE:{fetch:async(url,init)=>{
  historyCalls.push(url);assert.equal(init.method,'POST');assert.ok(init.signal);assert.equal(init.body,undefined);
  return Response.json({status:'ok',accepted:1,failed:0,throttled:1});
 }}};
assert.deepEqual(await runSharedCreativeObservationRefresh(historyEnv),{accepted:1,throttled:1});
assert.deepEqual(historyCalls,['https://meta-analytics.internal/internal/marketing-creative-observations/refresh']);
for(const value of [{status:'ok',accepted:0,failed:0,throttled:0},{status:'ok',accepted:4,failed:0,throttled:1},{status:'ok',accepted:1,failed:1,throttled:0},{status:'ok',accepted:1,failed:0,throttled:0,secret:'unexpected'},{status:'partial_failure',accepted:0,failed:1,throttled:0}]){
 await assert.rejects(runSharedCreativeObservationRefresh({...historyEnv,META_ANALYTICS_SERVICE:{fetch:async()=>Response.json(value)}}),/creative observation refresh failed/);
}
let historySiblings=0;
const historyScheduler=createProductionScheduler({scheduled(_c,_e,ctx){ctx.waitUntil(Promise.resolve().then(()=>historySiblings++));}});
async function historyTick(e,scheduledTime){const tasks=[];historyScheduler.scheduled({scheduledTime},e,{waitUntil:p=>tasks.push(p)});await Promise.all(tasks);}
historyCalls.length=0;
const hour=Date.parse('2026-12-05T01:00:00Z');
await historyTick({...historyEnv,MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:'false'},hour);
await historyTick({...historyEnv,VISHAR_ENVIRONMENT:'staging'},hour);
await historyTick(historyEnv,hour+300000);
await historyTick(historyEnv,undefined);
assert.equal(historyCalls.length,0);
await historyTick(historyEnv,hour);assert.equal(historyCalls.length,1);
await assert.rejects(historyTick({...historyEnv,META_ANALYTICS_SERVICE:{fetch:async()=>new Response('x'.repeat(4097),{status:503})}},hour),/creative observation refresh failed/);
assert.equal(historySiblings,6);
console.log('Creative observation scheduler: independent default-off hourly invocation, bounded summary and sibling completion verified');

const pilotAt = Date.parse('2026-12-05T01:05:00Z');
const pilotEnv = {...historyEnv,MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:'false',
  MARKETING_CREATIVE_OBSERVATION_PILOT_AT:String(pilotAt)};
assert.equal(creativeObservationPilotEligible(pilotEnv,pilotAt,pilotAt),true);
assert.equal(creativeObservationPilotEligible(pilotEnv,pilotAt,pilotAt+299999),true);
assert.equal(creativeObservationPilotEligible(pilotEnv,pilotAt+10000,pilotAt+10000),true);
assert.equal(creativeObservationPilotEligible(pilotEnv,pilotAt+29999,pilotAt+299999),true);
for(const [e,tickAt,now] of [
 [pilotEnv,pilotAt,pilotAt-1], [pilotEnv,pilotAt,pilotAt+300000],
 [pilotEnv,pilotAt+10000,pilotAt+9999], [pilotEnv,pilotAt+30000,pilotAt+30000],
 [pilotEnv,pilotAt-1,pilotAt], [pilotEnv,pilotAt+300000+10000,pilotAt+300000+10000],
 [pilotEnv,pilotAt+10000,pilotAt+300000],
 [pilotEnv,pilotAt+300000,pilotAt+300000], [pilotEnv,pilotAt-300000,pilotAt],
 [pilotEnv,undefined,pilotAt], [pilotEnv,pilotAt,NaN],
 [{...pilotEnv,VISHAR_ENVIRONMENT:'staging'},pilotAt,pilotAt],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:undefined},pilotAt,pilotAt],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:'true'},pilotAt,pilotAt],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_PILOT_AT:pilotAt},pilotAt,pilotAt],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_PILOT_AT:'0'+pilotAt},pilotAt,pilotAt],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_PILOT_AT:String(pilotAt+1)},pilotAt+1,pilotAt+1],
 [{...pilotEnv,MARKETING_CREATIVE_OBSERVATION_PILOT_AT:undefined},pilotAt,pilotAt],
]) assert.equal(creativeObservationPilotEligible(e,tickAt,now),false);
historyCalls.length=0;
await assert.rejects(runSharedCreativeObservationRefresh(pilotEnv),/creative observation refresh failed/);
await assert.rejects(runSharedCreativeObservationRefresh(pilotEnv,{scheduledTime:pilotAt,now:pilotAt+300000}),/creative observation refresh failed/);
assert.equal(historyCalls.length,0);
assert.deepEqual(await runSharedCreativeObservationRefresh(pilotEnv,{scheduledTime:pilotAt,now:pilotAt}),{accepted:1,throttled:1});
assert.equal(historyCalls.length,1);
const realNow=Date.now;
try {
 Date.now=()=>pilotAt+10000;
 historyCalls.length=0;
 await historyTick(pilotEnv,pilotAt-300000);
 await historyTick(pilotEnv,pilotAt+300000);
 await historyTick({...pilotEnv,MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED:'true'},pilotAt);
 await historyTick(pilotEnv,pilotAt+10000);
 assert.equal(historyCalls.length,1);
 Date.now=()=>pilotAt+300000;
 await historyTick(pilotEnv,pilotAt);
 assert.equal(historyCalls.length,1);
} finally {Date.now=realNow;}
console.log('Creative observation pilot: exact production slot, expiry, dormant ordinary switch and no adjacent-tick calls verified');

// Capture terminal records without forwarding any raw payloads.
const {PILOT_EVENT}=await import('../workers/lib/creative-observation-pilot-evidence.mjs');
const emitted=[];
const previousLog=console.log;
try {
 console.log=(...args)=>{if(args.length===1&&typeof args[0]==='string'&&args[0].includes(PILOT_EVENT))emitted.push(JSON.parse(args[0]));};
 const run=async (summary,status=200)=>runSharedCreativeObservationRefresh({...pilotEnv,
   META_ANALYTICS_SERVICE:{fetch:async()=>Response.json(summary,{status})}},{scheduledTime:pilotAt+10000,now:pilotAt+10000});
 for(const [accepted,throttled,outcome] of [[2,0,'accepted'],[1,1,'limited'],[0,2,'limited']]){
   assert.deepEqual(await run({status:'ok',accepted,failed:0,throttled}),{accepted,throttled});
   assert.deepEqual(emitted.pop(),{event:PILOT_EVENT,slot:pilotAt,expected:2,outcome,accepted,throttled,failed:0});
 }
 for(const bad of [
   {status:'ok',accepted:3,failed:0,throttled:0},
   {status:'ok',accepted:4,failed:0,throttled:0},
   {status:'ok',accepted:1,failed:0,throttled:0},
   {status:'ok',accepted:0,failed:0,throttled:0},
   {status:'ok',accepted:2,failed:0,throttled:0,private:'not safe'},
   {status:'ok',accepted:'2',failed:0,throttled:0},
 ]) {
   await assert.rejects(run(bad),/creative observation refresh failed/);
   assert.deepEqual(emitted.pop(),{event:PILOT_EVENT,slot:pilotAt,expected:2,outcome:'error',accepted:null,throttled:null,failed:null});
 }
 await assert.rejects(run({status:'partial_failure',accepted:1,failed:1,throttled:0},503),/creative observation refresh failed/);
 assert.deepEqual(emitted.pop(),{event:PILOT_EVENT,slot:pilotAt,expected:2,outcome:'error',accepted:1,throttled:0,failed:1});
 await assert.rejects(run({status:'ok',accepted:2,failed:0,throttled:0},503),/creative observation refresh failed/);
 assert.equal(emitted.pop().outcome,'error');
 await assert.rejects(runSharedCreativeObservationRefresh({...pilotEnv,META_ANALYTICS_SERVICE:{fetch:async()=>{throw Error('private error')}}},{scheduledTime:pilotAt,now:pilotAt}),/creative observation refresh failed/);
 assert.equal(emitted.pop().outcome,'error');
 const saved=Date.now;
 try {
  Date.now=()=>pilotAt+300000;
  historyCalls.length=0;
  await historyTick(pilotEnv,pilotAt-300000);
  assert.equal(emitted.length,0);
  await historyTick(pilotEnv,pilotAt+10000);
  assert.deepEqual(emitted.pop(),{event:PILOT_EVENT,slot:pilotAt,expected:2,outcome:'skipped',accepted:null,throttled:null,failed:null});
  assert.equal(historyCalls.length,0);
 } finally {Date.now=saved;}
 assert.equal(emitted.length,0);
 // Existing ordinary four-ad capacity is unchanged.
 assert.deepEqual(await runSharedCreativeObservationRefresh({...historyEnv,META_ANALYTICS_SERVICE:{fetch:async()=>Response.json({status:'ok',accepted:4,failed:0,throttled:0})}}),{accepted:4,throttled:0});
 assert.equal(emitted.length,0);
} finally {console.log=previousLog;}
console.log('Creative observation pilot: strict two-ad totals, accepted/limited/skipped/error terminal evidence verified');
