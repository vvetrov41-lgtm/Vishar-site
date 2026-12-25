// End-to-end offline entrypoint test: actual argument selection, synthetic
// Cloudflare GETs, fake child process, simulated clock and in-memory output.
// No live token, process spawn, network, or filesystem mutation.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCreativePilotSession, creativePilotMetadataFetch, runCreativePilotSession } from './observe-creative-pilot.mjs';
import { WORKER, OBSERVE_MS } from './observe-backend-auth.mjs';
const slot=Date.parse('2026-12-05T01:05:00Z');
const versions={scheduler:'11111111-1111-4111-8111-111111111111',producer:'22222222-2222-4222-8222-222222222222',receiver:'33333333-3333-4333-8333-333333333333'};
const sha='a'.repeat(40),privateText='synthetic-private-only';
const env={
  APPROVED_SHA:sha,DEPLOYED_SOURCE_SHA:sha,
  CREATIVE_OBSERVATION_EVIDENCE_SLOT:String(slot),
  CREATIVE_OBSERVATION_EVIDENCE_VERSION:versions.scheduler,
  CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION:versions.producer,
  CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION:versions.receiver,
  CREATIVE_OBSERVATION_READ_TOKEN:'synthetic-observer-token',
  CREATIVE_OBSERVATION_READ_ACCOUNT_ID:'b'.repeat(32),
  CREATIVE_OBSERVATION_SESSION_HOME:'/isolated-test-home',
  WRANGLER_LOG_PATH:'/isolated-test-home/discard.log',
  CLOUDFLARE_API_TOKEN:'example-release-token',DEPLOY_ENABLED:'true',GH_TOKEN:privateText,
};
const plan=createCreativePilotSession(env);
assert.equal(plan.slot,slot);
assert.equal(plan.version,versions.scheduler);
assert.deepEqual(plan.args,['node_modules/wrangler/bin/wrangler.js','tail',WORKER,'--config','wrangler.telegram-drain.production.toml','--format','json','--version-id',versions.scheduler,'--search','creative_observation_pilot_v1']);
assert.equal(plan.childEnv.CLOUDFLARE_API_TOKEN,env.CREATIVE_OBSERVATION_READ_TOKEN);
assert.equal(plan.childEnv.DEPLOY_ENABLED,undefined);
assert.equal(plan.childEnv.GH_TOKEN,undefined);
assert.ok(!JSON.stringify(plan).includes(env.CLOUDFLARE_API_TOKEN));
for(const key of ['CREATIVE_OBSERVATION_EVIDENCE_SLOT','CREATIVE_OBSERVATION_EVIDENCE_VERSION','CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION','CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION','CREATIVE_OBSERVATION_READ_TOKEN','CREATIVE_OBSERVATION_READ_ACCOUNT_ID','APPROVED_SHA','DEPLOYED_SOURCE_SHA','CREATIVE_OBSERVATION_SESSION_HOME']){
  const missing={...env};delete missing[key];assert.throws(()=>createCreativePilotSession(missing),/pilot_session_/);
}
for(const [key,value] of [['CREATIVE_OBSERVATION_EVIDENCE_SLOT',String(slot+1)],['CREATIVE_OBSERVATION_EVIDENCE_VERSION','latest'],['CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION','bad'],['CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION','bad']]){
 assert.throws(()=>createCreativePilotSession({...env,[key]:value}),/pilot_(session|observer)_/);
}
let denyCalls=0;
const guard=creativePilotMetadataFetch(plan,async()=>{denyCalls++;throw Error('unexpected HTTP');});
const root='https://api.cloudflare.com/client/v4/accounts/'+env.CREATIVE_OBSERVATION_READ_ACCOUNT_ID+'/workers/scripts/';
for(const [url,init] of [[root+WORKER+'/settings',{method:'PATCH'}],[root+WORKER+'/deployments',{method:'POST'}],[root+WORKER+'/secrets',{method:'PUT'}],[root+WORKER+'/settings',{body:'no'}],[root+WORKER+'/versions/latest',{}],[root+'another-worker/settings',{}],['https://example.test/',{}]]){
 await assert.rejects(guard(url,init),/pilot_metadata_read_only/);
}
assert.equal(denyCalls,0);
const flag=(name,text)=>({name,type:'plain_text',text});
const service=(name,worker)=>({name,type:'service',service:worker});
const secret=name=>({name,type:'secret_text',value:privateText});
const schedulerBindings=[
 flag('SUPABASE_URL','https://vfjexhfdbrjmuxfdvbdx.supabase.co'),
 ...['AUTOMATION_TICK_ENABLED','TELEGRAM_DRAIN_ENABLED','GMAIL_SHARED_DRAIN_ENABLED','META_ADS_DRAIN_ENABLED'].map(n=>flag(n,'true')),
 service('GMAIL_SERVICE','vishar-gmail-production'),service('META_ANALYTICS_SERVICE','vishar-meta-analytics'),
 flag('MARKETING_CREATIVE_OBSERVATION_PILOT_AT',String(slot)),flag('MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED','false'),
];
const producerBindings=[secret('CRM_MARKETING_CREATIVE_OBSERVATION_BINDINGS'),
 ...['CRM_MARKETING_CREATIVE_HISTORY_PROBE_ENABLED','CRM_MARKETING_CREATIVE_OBSERVATION_SEND_ENABLED','CRM_MARKETING_CREATIVE_OBSERVATION_REFRESH_ENABLED'].map(n=>flag(n,'true')),
 flag('CRM_MARKETING_CREATIVE_OBSERVATION_URL','https://api.vishartattoo.com/internal/marketing-creative-observations/v1')];
const receiverBindings=[secret('MARKETING_CREATIVE_OBSERVATION_BINDINGS'),flag('MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED','true')];
const names=['ARTIST_TELEGRAM_KRISTINA_HPRODUCTION','ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION','META_ADS_VLADIMIR_ACCESS_TOKEN','SUPABASE_SECRET_KEY','TELEGRAM_BOT_TOKEN','TELEGRAM_WEBHOOK_SECRET'];
function fixtures(){
 const make=(version,bindings)=>({
  '/settings':{bindings},'/deployments':{deployments:[{id:version,versions:[{version_id:version,percentage:100}]}]},
  '/versions':{items:[{id:version}]},
  ['/versions/'+version]:{id:version,annotations:{'workers/tag':sha},resources:{bindings}},
 });
 return {[WORKER]:{...make(versions.scheduler,schedulerBindings),'/secrets':names.map(secret),
   '/schedules':{schedules:[{cron:'*/5 * * * *'}]},'/subdomain':{enabled:false,previews_enabled:false}},
   'vishar-meta-analytics':make(versions.producer,producerBindings),'tattooai':make(versions.receiver,receiverBindings)};
}
const log={event:'creative_observation_pilot_v1',slot,expected:2,outcome:'accepted',accepted:2,throttled:0,failed:0};
const frame=(record=log,patch={})=>({scriptName:WORKER,scriptVersion:{id:versions.scheduler},
 event:{cron:'*/5 * * * *',scheduledTime:slot,private:privateText},logs:[{message:[JSON.stringify(record)]}],exceptions:[{message:privateText}],...patch});
const unrelated=frame(log,{logs:[{message:[JSON.stringify({event:'supabase_backend_response',private:privateText})]}]});
const wrongVersion=frame(log,{scriptVersion:{id:versions.producer}});
const wrongSlot=frame({...log,slot:slot+300000},{event:{cron:'*/5 * * * *',scheduledTime:slot+300000}});
const output='/isolated-test-home/evidence.json';
async function simulate(frames,{earlyClose=false,earlyExit=false,exitCode=0,exitSignal=null,
 forceStop=false,interruptFails=false,drift=false,stderr='',clock=slot-180000,overrideEnv=env}={}){
 const data=fixtures(),calls=[],writes=[],launches=[],signals=[];let time=clock,timerCount=0;
 const fetchImpl=async(url,init)=>{
  assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
  assert.equal(init.headers.Authorization,'Bearer '+env.CREATIVE_OBSERVATION_READ_TOKEN);
  const [worker,...path]=url.slice(root.length).split('/');
  const key='/'+path.join('/');assert.ok(Object.hasOwn(data[worker],key));
  calls.push([worker,key]);return {ok:true,json:async()=>({success:true,result:data[worker][key]})};
 };
 const spawnImpl=(execPath,args,options)=>{
  launches.push({execPath,args,options});
  assert.equal(execPath,'synthetic-node');assert.deepEqual(args,plan.args);
  assert.equal(options.shell,false);assert.deepEqual(options.env,plan.childEnv);
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  child.stdout.setEncoding=encoding=>assert.equal(encoding,'utf8');
  child.kill=signal=>{
   assert.ok(['SIGINT','SIGKILL'].includes(signal));signals.push(signal);
   if(signal==='SIGINT'&&forceStop)return true; // ignore until watchdog
   queueMicrotask(()=>{child.emit('exit',exitCode,exitSignal);child.emit('close',exitCode,exitSignal);});
   return !interruptFails;
  };
  queueMicrotask(()=>{
   for(const f of frames){const raw=JSON.stringify(f,null,2);for(let i=0;i<raw.length;i+=13)child.stdout.emit('data',raw.slice(i,i+13));}
   if(stderr)child.stderr.emit('data',stderr);
   if(drift)data['tattooai']['/settings']={bindings:receiverBindings.slice(1)};
   if(earlyClose){child.emit('exit',exitCode,exitSignal);child.emit('close',exitCode,exitSignal);}
   if(earlyExit){
    // Exit before the deadline; close arrives later after pipes drain.
    child.emit('exit',exitCode,exitSignal);
    queueMicrotask(()=>child.emit('close',exitCode,exitSignal));
   }
  });
  return child;
 };
 const timers=new Map();
 const setTimer=(fn,ms)=>{const id=++timerCount;timers.set(id,true);
  if(ms===OBSERVE_MS)queueMicrotask(()=>{if(timers.get(id)&&!earlyClose){time=clock+OBSERVE_MS;fn();}});
  else {assert.equal(ms,5000);if(forceStop)queueMicrotask(()=>{if(timers.get(id))fn();});}
  return id;};
 const run=runCreativePilotSession(overrideEnv,output,{
  now:()=>time,fetchImpl,
  checkCheckout:async value=>assert.equal(value,sha),
  checkLogSink:async value=>assert.equal(value,env.WRANGLER_LOG_PATH),
  writeEvidence:async(path,body,options)=>{assert.equal(path,output);assert.deepEqual(options,{mode:0o600,flag:'wx'});writes.push(body);},
  captureOptions:{spawnImpl,execPath:'synthetic-node',setTimer,clearTimer:id=>timers.delete(id)},
 });
 if(drift){await assert.rejects(run,/pilot_participants_drift/);assert.equal(writes.length,0);return;}
 if(clock>=slot){await assert.rejects(run,/pilot_observer_window/);assert.equal(calls.length,0);assert.equal(launches.length,0);return;}
 const result=await run;
 assert.equal(launches.length,1);assert.equal(calls.length,28); // 6 scheduler + 4 + 4 participant GETs, twice
 assert.equal(writes.length,1);assert.deepEqual(JSON.parse(writes[0]),result);
 for(const value of [privateText,env.CREATIVE_OBSERVATION_READ_TOKEN,env.CLOUDFLARE_API_TOKEN,'supabase_backend_response'])assert.ok(!writes[0].includes(value));
 assert.equal(result.worker_version,versions.scheduler);assert.equal(result.participants.producer.version,versions.producer);assert.equal(result.participants.receiver.version,versions.receiver);
 assert.deepEqual(signals,earlyClose||earlyExit?[]:forceStop?['SIGINT','SIGKILL']:['SIGINT']);
 return result;
}
const delayedFrame=frame(log,{event:{cron:'*/5 * * * *',scheduledTime:slot+10000}});
const outsideFrame=frame(log,{event:{cron:'*/5 * * * *',scheduledTime:slot+30000}});
const accepted=await simulate([unrelated,wrongVersion,wrongSlot,outsideFrame,delayedFrame]);
assert.equal(accepted.outcome,'accepted');assert.equal(accepted.capture_complete,true);assert.equal(accepted.records.length,1);
for(const [outcome,accepted,throttled,failed] of [['limited',1,1,0],['limited',0,2,0],['skipped',null,null,null],['error',null,null,null]]){
 const r=await simulate([frame({...log,outcome,accepted,throttled,failed})]);assert.equal(r.outcome,outcome);assert.equal(r.records.length,1);
}
assert.equal((await simulate([unrelated,wrongSlot,wrongVersion])).outcome,'unobserved');
assert.equal((await simulate([frame(),frame()])).outcome,'ambiguous');
const incomplete=await simulate([frame()],{earlyClose:true,exitCode:1});assert.equal(incomplete.capture_complete,false);assert.equal(incomplete.outcome,'unobserved');assert.deepEqual(incomplete.records,[]);
const normalInterrupt=await simulate([frame()],{exitCode:null,exitSignal:'SIGINT'});
assert.equal(normalInterrupt.capture_complete,true);assert.equal(normalInterrupt.outcome,'accepted');assert.equal(normalInterrupt.records.length,1);
assert.equal(normalInterrupt.stop_reason,'window_complete');
for(const [options,reason] of [
 [{exitCode:1},'tail_abnormal_exit'],
 [{exitCode:130},'tail_abnormal_exit'],
 [{exitCode:137},'tail_abnormal_exit'],
 [{exitCode:null,exitSignal:'SIGTERM'},'tail_abnormal_exit'],
 [{exitCode:null,exitSignal:'SIGKILL'},'tail_abnormal_exit'],
 [{exitCode:null,exitSignal:null},'tail_abnormal_exit'],
 [{exitCode:0,exitSignal:'SIGINT'},'tail_abnormal_exit'],
 [{forceStop:true,exitCode:null,exitSignal:'SIGKILL'},'tail_forced_stop'],
 [{forceStop:true,exitCode:0},'tail_forced_stop'],
 [{interruptFails:true,exitCode:0},'tail_interrupt_failed'],
 [{earlyClose:true,exitCode:0},'tail_closed'],
 [{earlyExit:true,exitCode:0},'tail_closed'],
 [{earlyClose:true,exitCode:null,exitSignal:'SIGINT'},'tail_closed'],
]){
 const r=await simulate([frame()],options);
 assert.equal(r.stop_reason,reason);
 assert.equal(r.capture_complete,false);assert.equal(r.outcome,'unobserved');assert.deepEqual(r.records,[]);
}
const disconnected=await simulate([frame()],{stderr:'Network connection lost '+privateText});assert.equal(disconnected.capture_complete,false);assert.deepEqual(disconnected.records,[]);
await simulate([frame()],{drift:true});
await simulate([frame()],{clock:slot});
console.log('Dedicated pilot entrypoint offline: fixed tail, four pins, GET-only metadata, 2/2, limited, skipped, error, missing/duplicate/interrupted evidence, exact shutdown forms, watchdog force and drift verified.');
