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
