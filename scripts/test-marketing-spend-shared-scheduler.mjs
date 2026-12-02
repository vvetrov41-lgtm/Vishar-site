import assert from 'node:assert/strict';
import {assertMarketingSpendRefresh,runSharedMarketingSpendRefresh,createProductionScheduler} from '../workers/telegram-production-scheduler.js';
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
