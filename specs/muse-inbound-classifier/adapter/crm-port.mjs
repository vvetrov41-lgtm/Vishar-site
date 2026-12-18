// Synthetic-only CRM data-plane port. Separate per-artist credentials,
// durable exact-input replay and result acknowledgement, no provider IDs.
// The caller must persist the returned decision in CRM BEFORE acknowledging.
import {canonicalJson,sha256Hex,validateIntake,insertTask,bumpGeneration} from './intake.mjs';
import {applyGate} from './gate.mjs';
import {nowIso,audit} from './db.mjs';
import {scrubScopedPayload} from './retention.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
const channels=new Set(['gmail','whatsapp','instagram']);
const err=(status,error)=>({status,body:{error}});
const ok=body=>({status:200,body});
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,required,optional=[])=>record(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k));
const get=(db,artist,id)=>db.prepare('SELECT a.input_digest,t.* FROM crm_admissions a JOIN tasks t ON t.dedup_key=a.dedup_key WHERE a.artist=? AND a.event_id=?').get(artist,id);
const state=t=>({dedup_key:t.dedup_key,payload_sha256:t.payload_sha256,rev:t.rev,status:t.status});
export function admitCrmEvent(db,artist,input,headSha){
 if(!exact(input,['event_id','channel','text','known_client','context_fresh'],['language','subject','thread_context','attachment_meta'])||
    !UUID.test(input.event_id??'')||!channels.has(input.channel)||typeof input.text!=='string'||
    typeof input.known_client!=='boolean'||typeof input.context_fresh!=='boolean'||
    !/^[0-9a-f]{40}$/.test(headSha??'')||
    (input.subject!==undefined&&input.channel!=='gmail'))return err(400,'invalid-intake');
 // Only opaque event ID + closed minimized shape is allowed. Thread objects
 // must not contain provider identifiers. The adapter creates its own refs.
 if(input.thread_context!==undefined&&(!Array.isArray(input.thread_context)||
   input.thread_context.some(t=>!exact(t,['text','timestamp']))))return err(400,'invalid-intake');
 const digest=sha256Hex(canonicalJson(input));
 const existing=get(db,artist,input.event_id);
 if(existing){
  if(existing.input_digest!==digest)return err(409,'admission-conflict');
  return ok({...state(existing),duplicate:true});
 }
 const date=nowIso().slice(0,10).replaceAll('-','');
 const {event_id,channel,...payload}=input;
 const v=validateIntake({delivery_id:'crm:'+artist+':'+event_id,
   task:{task_id:'cls-'+date+'-'+artist+'-'+event_id,rev:1,kind:'inbound-classify',
     repo:'vishar-crm-adapter',branch:'synthetic',head_sha:headSha,requested_by:'crm-adapter',
     delivery:'adapter',scope:'artist='+artist+';channel='+channel,deliverable:'classification-result'},
   payload:{...payload,artist,channel}}, {db});
 if(!v.ok)return err(400,v.dropped??'invalid-intake');
 // No await between lookup/insert; single local adapter process owns DB.
 // Mapping and task insertion are one SQLite transaction (unique scoped ID).
 insertTask(db,v,'crm:'+artist+':'+event_id,{artist,event_id,input_digest:digest});
 const row=get(db,artist,event_id);
 return ok({...state(row),duplicate:false});
}
function resultView(t){
 if(!['reported','pending_review','done'].includes(t.status)||!t.result_json)return null;
 // Never forward arbitrary stored model output/error details. Reapply the
 // pinned gate using persisted context. Invalid output stays visible.
 const stored=JSON.parse(t.result_json);
 const payload=JSON.parse(t.payload_json);
 let verdict=applyGate(stored.body,payload.context_fresh);
 if(t.routing!=='shadow_suggestion'||verdict.state!=='shadow_suggestion'){
   const reasons=new Set(['unavailable','stale_or_unverified','invalid_result','uncertain','inconsistent_result','model_timeout','invalid_output','muse_unavailable','context_stale','hash_mismatch','claim_unknown']);
   verdict={state:'pending_review',reason:reasons.has(t.routing_reason)?t.routing_reason:'invalid_result',visible:true};
 }
 const projection={dedup_key:t.dedup_key,payload_sha256:t.payload_sha256,rev:t.rev,decision:verdict};
 return {...projection,result_sha256:sha256Hex(canonicalJson(projection))};
}
export function readCrmResult(db,artist,eventId){
 if(!UUID.test(eventId??''))return err(400,'invalid-event');
 const t=get(db,artist,eventId);
 if(!t)return err(404,'not-found');
 if(['revoked','stale','superseded'].includes(t.status))return ok({status:t.status,decision:{state:'pending_review',visible:true}});
 const result=resultView(t);
 return ok({status:t.status,...(result??{})});
}
export function receiptCrmResult(db,artist,input){
 if(!exact(input,['event_id','result_sha256'])||!UUID.test(input.event_id??'')||!HASH.test(input.result_sha256??''))return err(400,'invalid-receipt');
 const t=get(db,artist,input.event_id);
 if(!t)return err(404,'not-found');
 const result=resultView(t);
 if(!result||input.result_sha256!==result.result_sha256)return err(409,'result-unconfirmed');
 if(t.status==='done')return ok({received:true,duplicate:true,done:true});
 db.exec('BEGIN IMMEDIATE');
 try{
  db.prepare('INSERT INTO receipts(dedup_key,received_by,received_at) VALUES(?,?,?)').run(t.dedup_key,'crm:'+artist,nowIso());
  db.prepare("UPDATE tasks SET status='done',updated_at=? WHERE dedup_key=?").run(nowIso(),t.dedup_key);
  scrubScopedPayload(db,t.dedup_key);
  audit(db,t.dedup_key,t.status,'done','crm:'+artist);
  bumpGeneration(db);db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 return ok({received:true,done:true});
}
