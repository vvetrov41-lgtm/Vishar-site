// Separate observation-only entrypoint. No release/configuration commands.
// A dedicated token name is NOT proof of authorization: the runbook requires
// an independently verified read/tail grant and approved isolated session.
import { spawn, execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WORKER, OBSERVE_MS, MAX_RECORDS, creativePilotObserverSlot,
  creativePilotCaptureWindow, snapshot, snapshotCreativePilotParticipants,
  creativePilotTailArguments, jsonFrames, extractCreativePilotEvidence,
  summarizeCreativePilotEvidence, createTailErrorClassifier,
  assertDiscardLogSink } from './observe-backend-auth.mjs';
import { PILOT_EVENT } from '../workers/lib/creative-observation-pilot-evidence.mjs';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA=/^[a-f0-9]{40}$/;
const VERSION_KEYS=['CREATIVE_OBSERVATION_EVIDENCE_VERSION','CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION','CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION'];
const assert=(ok,code)=>{if(!ok)throw Error(code);};
export function createCreativePilotSession(env) {
  const slot=creativePilotObserverSlot(env);
  assert(slot!==null&&VERSION_KEYS.every(k=>typeof env[k]==='string'&&UUID.test(env[k])),'pilot_session_pins');
  assert(typeof env.APPROVED_SHA==='string'&&SHA.test(env.APPROVED_SHA)&&
    typeof env.DEPLOYED_SOURCE_SHA==='string'&&SHA.test(env.DEPLOYED_SOURCE_SHA),'pilot_session_source');
  // No fallback to the release token, a default account or stored OAuth.
  assert(typeof env.CREATIVE_OBSERVATION_READ_TOKEN==='string'&&env.CREATIVE_OBSERVATION_READ_TOKEN.trim().length>0&&
    typeof env.CREATIVE_OBSERVATION_READ_ACCOUNT_ID==='string'&&/^[a-f0-9]{32}$/.test(env.CREATIVE_OBSERVATION_READ_ACCOUNT_ID),'pilot_session_read_grant');
  assert(typeof env.CREATIVE_OBSERVATION_SESSION_HOME==='string'&&isAbsolute(env.CREATIVE_OBSERVATION_SESSION_HOME)&&
    typeof env.WRANGLER_LOG_PATH==='string'&&isAbsolute(env.WRANGLER_LOG_PATH),'pilot_session_isolation');
  const readEnv={
    APPROVED_SHA:env.APPROVED_SHA,DEPLOYED_SOURCE_SHA:env.DEPLOYED_SOURCE_SHA,
    CREATIVE_OBSERVATION_EVIDENCE_SLOT:String(slot),
    ...Object.fromEntries(VERSION_KEYS.map(k=>[k,env[k]])),
    CLOUDFLARE_API_TOKEN:env.CREATIVE_OBSERVATION_READ_TOKEN,
    CLOUDFLARE_ACCOUNT_ID:env.CREATIVE_OBSERVATION_READ_ACCOUNT_ID,
  };
  // The tail process gets only the dedicated credential, not the parent
  // environment, release switches, GitHub token or any CRM/provider secret.
  const childEnv={CLOUDFLARE_API_TOKEN:readEnv.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID:readEnv.CLOUDFLARE_ACCOUNT_ID,
    HOME:env.CREATIVE_OBSERVATION_SESSION_HOME,
    XDG_CONFIG_HOME:env.CREATIVE_OBSERVATION_SESSION_HOME,
    WRANGLER_LOG_PATH:env.WRANGLER_LOG_PATH,CI:'true',WRANGLER_SEND_METRICS:'false'};
  if(typeof env.PATH==='string')childEnv.PATH=env.PATH;
  const version=env[VERSION_KEYS[0]];
  return {slot,version,readEnv,childEnv,args:creativePilotTailArguments(version)};
}

// Deny all HTTP operations except exact metadata GETs for the three pinned
// Workers. The transient tail subscription is handled only by the fixed CLI
// invocation below; it never receives a release credential.
export function creativePilotMetadataFetch(plan,fetchImpl=fetch) {
  const prefix='https://api.cloudflare.com/client/v4/accounts/'+plan.readEnv.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/';
  const allowed=new Set();
  for(const [worker,version,suffixes] of [
    [WORKER,plan.version,['/settings','/secrets','/deployments','/schedules','/subdomain']],
    ['vishar-meta-analytics',plan.readEnv[VERSION_KEYS[1]],['/settings','/deployments','/versions']],
    ['tattooai',plan.readEnv[VERSION_KEYS[2]],['/settings','/deployments','/versions']],
  ])for(const suffix of [...suffixes,'/versions/'+version])allowed.add(prefix+worker+suffix);
  return async (url,init={})=>{
    assert(typeof url==='string'&&allowed.has(url)&&(!init.method||init.method==='GET')&&init.body===undefined,'pilot_metadata_read_only');
    return fetchImpl(url,{...init,method:'GET',redirect:'error',
      headers:{Authorization:'Bearer '+plan.readEnv.CLOUDFLARE_API_TOKEN}});
  };
}

function verifyCheckout(sha){
  const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const tracked=execFileSync('git',['status','--porcelain','--untracked-files=no'],{encoding:'utf8'}).trim();
  assert(head===sha&&!tracked,'pilot_session_checkout');
}

// The only subprocess is a fixed Wrangler tail for the exact Worker version
// and fixed event. Never print raw stdout/stderr. No use of an arbitrary CLI
// command, shell, or user-provided filter.
export async function captureCreativePilotTail(plan,{
  spawnImpl=spawn,execPath=process.execPath,setTimer=setTimeout,clearTimer=clearTimeout,
}={}){
  const records=[];
  const child=spawnImpl(execPath,plan.args,{stdio:['ignore','pipe','pipe'],env:plan.childEnv,shell:false});
  let reason='tail_closed',requested=false,interruptSent=false,exited=false,force,tailError='unknown';
  const stop=why=>{
    // Exit can precede close while stdout/stderr are still draining. An
    // already-exited process cannot become a successful deadline stop.
    if(requested||exited)return;
    requested=true;reason=why;
    try{interruptSent=child.kill('SIGINT')===true;}catch{interruptSent=false;}
    if(!interruptSent&&reason==='window_complete')reason='tail_interrupt_failed';
    force=setTimer(()=>{
      // Any watchdog escalation invalidates the observation, even if the
      // wrapper subsequently reports exit code zero.
      reason='tail_forced_stop';
      try{child.kill('SIGKILL');}catch{/* preserve incomplete outcome */}
    },5000);
  };
  const consume=jsonFrames(frame=>{
    for(const record of extractCreativePilotEvidence(frame,plan.version,plan.slot)){
      if(records.length>=MAX_RECORDS){stop('record_limit');break;}
      records.push(record);
    }
  });
  const classify=createTailErrorClassifier();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{try{consume(chunk);}catch{stop('frame_limit');}});
  child.stderr.on('data',chunk=>{tailError=classify(chunk);});
  const deadline=setTimer(()=>stop('window_complete'),OBSERVE_MS);
  await new Promise(resolve=>{
    child.on('error',()=>{reason='tail_start_failed';resolve();});
    child.on('exit',()=>{exited=true;if(!requested)reason='tail_closed';});
    child.on('close',(code,signal)=>{
      // Wrangler 4.153.0 (workers-sdk commit 1b3bde19708ba82fbbfaeaaab8691ffa148d7d02):
      // tail's intentional shutdown resolves; its bin wrapper forwards the
      // child exit code. Accept a clean zero exit or the OS-reported SIGINT
      // from our own successful deadline interrupt, never numeric 130 or
      // another signal. This is process-exit evidence, not proof of delivery.
      const normal=(code===0&&signal===null)||(code===null&&signal==='SIGINT');
      if(!requested)reason='tail_closed';
      else if(reason==='window_complete'&&(!interruptSent||!normal))reason='tail_abnormal_exit';
      resolve();
    });
  });
  clearTimer(deadline);clearTimer(force);
  return {records,reason,tailError};
}

export async function runCreativePilotSession(env,output,{
  now=Date.now,fetchImpl=fetch,checkCheckout=verifyCheckout,
  checkLogSink=assertDiscardLogSink,writeEvidence=writeFile,captureOptions={},
}={}){
  const plan=createCreativePilotSession(env);
  assert(typeof output==='string'&&isAbsolute(output)&&output!==env.WRANGLER_LOG_PATH,'pilot_session_output');
  assert(creativePilotCaptureWindow(plan.slot,now()),'pilot_observer_window');
  await checkCheckout(plan.readEnv.APPROVED_SHA);
  await checkLogSink(env.WRANGLER_LOG_PATH);
  const read=creativePilotMetadataFetch(plan,fetchImpl);
  const before=await snapshot(plan.readEnv,read);
  assert(before.source_sha===plan.readEnv.DEPLOYED_SOURCE_SHA,'observer_version_source');
  const participantsBefore=await snapshotCreativePilotParticipants(plan.readEnv,read);
  assert(creativePilotCaptureWindow(plan.slot,now()),'pilot_observer_window');
  const capture=await captureCreativePilotTail(plan,captureOptions);
  const after=await snapshot(plan.readEnv,read);
  const participantsAfter=await snapshotCreativePilotParticipants(plan.readEnv,read);
  assert(JSON.stringify(before)===JSON.stringify(after),'observer_runtime_changed');
  assert(JSON.stringify(participantsBefore)===JSON.stringify(participantsAfter),'pilot_participants_drift');
  const complete=capture.reason==='window_complete'&&now()>=plan.slot+420000&&capture.tailError==='unknown';
  const summary=complete?summarizeCreativePilotEvidence(capture.records,plan.version,plan.slot):{outcome:'unobserved'};
  const evidence={schema_version:1,event:PILOT_EVENT,slot:plan.slot,worker_version:plan.version,
    source_sha:after.source_sha,observer_source_sha:plan.readEnv.APPROVED_SHA,
    capture_complete:complete,participants:participantsAfter,stop_reason:capture.reason,
    tail_error:capture.tailError,outcome:summary.outcome,records:complete?capture.records:[]};
  await writeEvidence(output,JSON.stringify(evidence,null,2),{mode:0o600,flag:'wx'});
  return evidence;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  runCreativePilotSession(process.env,process.argv[2]).then(result=>{
    console.log(JSON.stringify({event:PILOT_EVENT,slot:result.slot,outcome:result.outcome,capture_complete:result.capture_complete}));
    if(!result.capture_complete)process.exitCode=1;
  }).catch(()=>{console.error('creative_pilot_observer_failed');process.exitCode=1;});
}
