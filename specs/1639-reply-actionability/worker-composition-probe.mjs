// Apply only in a disposable CI checkout and restore all shared paths.
// #1542 owns the actual Worker source; this is a tested composition candidate.
import {readFile,writeFile,unlink,access} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const root=fileURLToPath(new URL('../../',import.meta.url));
const at=p=>resolve(root,p);
const replace=(s,a,b)=>{assert.equal(s.split(a).length,2,'candidate anchor changed: '+a);return s.replace(a,()=>b);};
const agent='workers/lib/crm-agent.js',db='workers/lib/supabase.js',receipt='workers/lib/reply-event-receipt.mjs';
if(process.argv.includes('--verify-composition')){
  const {processCrmAgentJob}=await import('../../workers/lib/crm-agent.js');
  const {CRM_AGENT_RPCS}=await import('../../workers/lib/supabase.js');
  const {projectedTimelineReceipt}=await import('./prompt-receipt.mjs');
  for(const name of ['service_capture_reply_event_v1','service_record_reply_event_v1'])assert.ok(CRM_AGENT_RPCS.has(name));
  const job={job_id:'33333333-3333-4333-8333-333333333333',lease_token:'44444444-4444-4444-8444-444444444444',job_type:'refresh_client_ai_state',
    input:{client:{full_name:'Synthetic Client'},artist:{display_name:'Studio'},enquiries:[],crm_facts:{projects:[],sessions:[]},
      timeline:[{source:'communication',direction:'inbound',text:'Thanks, all fine.',occurred_at:'2026-12-13T10:00:00+00:00'},
        {source:'communication',direction:'outbound',text:'How is the healing?',occurred_at:'2026-12-12T09:00:00+00:00'}],
      reference_images:[],previous_brief:null,
      attention:{last_speaker:'client',reply_state:'unknown',workflow_stage:'booked',deposit_state:'paid',
        has_future_tattoo_session:true,has_future_consultation:false,sla_state:'ok',sla_reason:'studio_reply_owed',
        waiting_on_candidate:'artist',allowed_actions:['artist_review','no_action'],conflicts:[]}}};
  const discussed=Object.fromEntries(['session_estimate','price','deposit','candidate_dates','confirmed_dates'].map(k=>[k,{value:null,status:'not_discussed'}]));
  const baseAnswer={summary:'Client reports healing is fine.',brief:{project_summary:'Booked session.',placement:null,style:null,colour:null,size:null,
    cover_up_context:null,constraints:[],decisions_made:[],open_questions:[],promises_to_client:[],last_interaction:'Thanks, all fine.',discussed},
    reply_state:'no_reply_needed',next_action:{action_type:'no_action',reason:'No reply needed.',priority:'normal',missing_information:[]}};
  let passes=0;
  for(const c of [
    {label:'flag off preserves current behavior',flag:false,record:false,capture:false},
    {label:'capture before inference and record only after completion',flag:true,record:true,capture:true},
    {label:'capture refused keeps advisory result',flag:true,refuse:true,record:false,capture:true},
    {label:'capture exception keeps advisory result',flag:true,throwCapture:true,record:false,capture:true},
    {label:'stale completion cannot record',flag:true,complete:'stale',record:false,capture:true},
    {label:'undefined completion cannot record',flag:true,complete:null,record:false,capture:true},
    {label:'unclear classification cannot record',flag:true,unclear:true,record:false,capture:true},
    {label:'failed inference cannot record',flag:true,fail:true,record:false,capture:true},
  ]){
    const events=[];let receiptArgs=null,modelInput=null,modelCalls=0;
    const supabase={rpc:async(name,args)=>{
      events.push(name);
      if(name==='service_capture_reply_event_v1'){
        receiptArgs=args;
        if(c.throwCapture)throw Error('synthetic outage');
        return c.refuse?{status:'not_admitted'}:{status:'captured',capture_id:'synthetic-capture'};
      }
      if(name==='service_complete_client_ai_state_job')return c.complete===null?{}:{status:c.complete??'succeeded'};
      return {status:'recorded'};
    }};
    const outcome=await processCrmAgentJob({CRM_AGENT_ENABLED:'true',CRM_AGENT_CONTRACT:'v2',...(c.flag?{CRM_REPLY_EVENT_BINDING:'true'}:{})},job,{
      supabase,runTask:async(_env,task,request,deps)=>{
        events.push('model');modelCalls++;assert.equal(task,'crm_client_state');modelInput=request.input;
        if(c.fail)return {ok:false,errorCode:'all_providers_failed',attempts:[],routeSource:'default',durationMs:5};
        const json={...baseAnswer,reply_state:c.unclear?'unclear':'no_reply_needed'};
        assert.equal(deps.validateJson(json),true);
        return {ok:true,json,provider:'qwen',model:'synthetic',attempts:[],routeSource:'default',durationMs:5};
      }
    });
    assert.equal(modelCalls,1,c.label);
    assert.equal(events.includes('service_capture_reply_event_v1'),c.capture,c.label);
    assert.equal(events.includes('service_record_reply_event_v1'),c.record,c.label);
    if(c.capture){
      assert.ok(events.indexOf('service_capture_reply_event_v1')<events.indexOf('model'),c.label);
      assert.deepEqual(receiptArgs.p_timeline,await projectedTimelineReceipt(modelInput),c.label);
      assert.equal(JSON.stringify(receiptArgs).includes('Thanks, all fine.'),false,c.label);
      assert.equal(modelInput.includes('synthetic-capture'),false,c.label);
    }
    if(c.record)assert.ok(events.indexOf('service_complete_client_ai_state_job')<events.indexOf('service_record_reply_event_v1'),c.label);
    if(!c.fail&&!c.complete&&c.complete!==null)assert.equal(outcome.outcome,'succeeded',c.label);
    passes++;console.log('PASS '+c.label);
  }
  console.log('PASS '+passes+' actual Worker composition cases');
}else{
  assert.equal(process.env.GITHUB_ACTIONS,'true','disposable hosted CI only');
  const a=await readFile(at(agent),'utf8'),d=await readFile(at(db),'utf8');
  let exists=true;try{await access(at(receipt))}catch{exists=false}assert.equal(exists,false,'candidate must not overwrite existing module');
  const start="import { buildAiRunRecord, recordAiRun } from './ai/telemetry.js';";
  const before='  const allowed = facts.allowed_actions;\n  const model = await runTask(';
  const end="  return { outcome: applied?.status ?? 'completed', aiRun: runs };";
  let patched=replace(a,start,start+"\nimport { captureReplyEvent, recordReplyEvent } from './reply-event-receipt.mjs';");
  patched=replace(patched,before,"  const replyCaptureId = env?.CRM_REPLY_EVENT_BINDING === 'true'\n    ? await captureReplyEvent(supabase.rpc.bind(supabase), job, input).catch(() => null) : null;\n"+before);
  patched=replace(patched,end,"  if (replyCaptureId) await recordReplyEvent(supabase.rpc.bind(supabase), job, replyCaptureId, applied, answer.reply_state);\n"+end);
  const newDb=replace(d,"  'service_record_client_reply_state',","  'service_record_client_reply_state',\n  'service_capture_reply_event_v1',\n  'service_record_reply_event_v1',");
  try{
    await writeFile(at(receipt),await readFile(new URL('./prompt-receipt.mjs',import.meta.url)));
    await writeFile(at(agent),patched);await writeFile(at(db),newDb);
    for(const args of [[fileURLToPath(import.meta.url),'--verify-composition'],['scripts/test-crm-agent-v2.mjs']]){
      const run=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});assert.equal(run.status,0,'candidate composition test failed');
    }
  }finally{
    await writeFile(at(agent),a);await writeFile(at(db),d);await unlink(at(receipt));
  }
}
