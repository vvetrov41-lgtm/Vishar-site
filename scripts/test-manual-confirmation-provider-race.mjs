// Run once on the dedicated, freshly reset local #1629 Supabase stack.
// Actual Worker + PostgreSQL RPCs; only external provider requests are mocked.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dispatchResendCorrespondence} from '../workers/lib/resend-correspondence-queue.mjs';
import {storeToken} from '../workers/lib/instagram.js';
import {__testing as ig} from '../workers/instagram-production.js';
import {processClaimedJob} from '../workers/lib/communications-drain.js';

const container='supabase_db_vishar-crm-1629';
const project=execFileSync('docker',['inspect','--format','{{index .Config.Labels "com.supabase.cli.project"}}',container],{encoding:'utf8'}).trim();
assert.equal(project,'vishar-crm-1629');
assert.match(readFileSync(new URL('../supabase/config.toml',import.meta.url),'utf8'),/^project_id = "vishar-crm-1629"$/m);
const artist='a1111111-1111-4111-8111-111111111111', actor='f7111111-1111-4111-8111-111111111111';
const literal=v=>v==null?'NULL':typeof v==='boolean'||typeof v==='number'?String(v):"'"+String(v).replaceAll("'","''")+"'";
const sql=q=>execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{input:q,encoding:'utf8',timeout:20000}).trim().split('\n').at(-1);
const service=q=>sql("set request.jwt.claims = '{\"role\":\"service_role\"}'; "+q);
const rpcSpec={
 claim_email_outbox:['table','p_worker_id','p_limit','p_lease_seconds'],
 service_resolve_gmail_outbox_target:['table','p_outbox_id','p_worker_id'],
 service_reserve_resend_correspondence:['scalar','p_outbox_id','p_worker_id','p_payload_sha256','p_subject','p_thread_context_id','p_gmail_thread_id'],
 service_record_resend_correspondence:['scalar','p_outbox_id','p_worker_id','p_payload_sha256','p_state','p_provider_message_id'],
 claim_communication_outbox:['table','p_worker_id','p_channel','p_limit','p_lease_seconds'],
 resolve_outbox_route:['table','p_outbox_id'],
 service_begin_communication_send:['scalar','p_outbox_id','p_worker_id'],
 service_resolve_instagram_booking_card_payload:['table','p_outbox_id','p_worker_id'],
 service_resolve_instagram_booking_card_cancel_payload:['scalar','p_outbox_id','p_worker_id'],
 service_resolve_instagram_lifecycle_payload:['table','p_outbox_id','p_worker_id'],
 record_communication_outbox_result:['scalar','p_outbox_id','p_worker_id','p_succeeded','p_provider_message_id','p_error_code'],
};
function rpc(name,args){
 const [shape,...keys]=rpcSpec[name]??[];
 assert.ok(shape,'unlisted RPC '+name);
 const call='public.'+name+'('+keys.map(k=>literal(args[k])).join(',')+')';
 const expr=shape==='table'?"select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) from "+call+' q;':'select to_jsonb('+call+');';
 return JSON.parse(service(expr)||'null');
}
assert.equal(sql("select count(*) from auth.users where id="+literal(actor)+";"),'0','fresh fixture required');
assert.equal(sql('select count(*) from crm_private.manual_tattoo_booking_confirmations;'),'0','fresh database required');
const fixture=readFileSync(new URL('../supabase/tests/407_manual_confirmation_without_deposit.sql',import.meta.url),'utf8');
const prefix=fixture.split('-- A migration alone')[0].replace('select no_plan();','');
const email=fixture.split('-- Verify the email route with real canonical Gmail history and no provider calls.\n')[1].split('select is((select count(*)::int from crm_private.booking_card_deliveries')[0];
const instagram=fixture.split('-- Genuine Instagram inbound evidence is newer than Gmail history.\n')[1].split('set local role authenticated;')[0];
assert.ok(prefix.includes('insert into auth.users')&&email.includes('service_record_gmail_client_history')&&instagram.includes('record_communication_inbound_message'));
sql(prefix+email+"update public.artist_integrations set external_account_label=(select mailbox_email from crm_private.resend_correspondence_routes where artist_id='"+artist+"') where artist_id='"+artist+"' and integration_type='email' and provider='google';\n"+
"update crm_private.resend_correspondence_routes set mode='test',test_recipient_sha256=array[encode(sha256(convert_to('price-contract@example.test','UTF8')),'hex')] where artist_id='"+artist+"';\ncommit;");
function activate(enabled){
 // This is a separate committed PostgreSQL session from each Worker RPC.
 sql("update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from="+(enabled?'clock_timestamp()':'null')+" where artist_id="+literal(artist)+";");
}
function schedule(day,channel){
 activate(true);
 const result=JSON.parse(sql("begin;set local role authenticated;set local request.jwt.claims = "+literal(JSON.stringify({sub:actor,role:'authenticated'}))+";select public.schedule_appointment_with_price("+literal(artist)+",'f7211111-1111-4111-8111-111111111111','tattoo_session',date_trunc('day',now())+interval '"+day+" days 11 hours',date_trunc('day',now())+interval '"+day+" days 18 hours','confirmed','f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);commit;"));
 const jobId=sql("select o.id from crm_private.booking_cards b join public.integration_outbox o on o.dedupe_key="+literal(channel+':booking_card:')+"||b.id::text where b.session_id="+literal(result.appointment_id)+" and b.superseded_at is null;");
 assert.match(jobId,/^[a-f0-9-]{36}$/);
 sql("update public.integration_outbox set next_attempt_at=now()-interval '10 days' where id="+literal(jobId)+";");
 return jobId;
}
const modes=['disabled-before-post','restart-before-post','accepted-after-post','unknown-after-post','stop-after-final-decision'];
const workerId='fixture-provider-race';
const envResend={VISHAR_ENVIRONMENT:'production',RESEND_CORRESPONDENCE_ENABLED:'true',LEAD_MAGNET_RESEND_API_KEY:['re','synthetic_only_not_live'].join('_')};
let passed=0,day=200;
for(const mode of modes){
 const id=schedule(day++,'email');
 const [job]=rpc('claim_email_outbox',{p_worker_id:workerId,p_limit:1,p_lease_seconds:120});
 assert.equal(job.outbox_id,id);assert.equal(job.job_valid,true);
 const args={p_outbox_id:id,p_worker_id:workerId};
 const [target]=rpc('service_resolve_gmail_outbox_target',args);
 assert.equal(target.delivery_allowed,true);assert.equal(target.configuration.booking_card_reply_in_existing_thread,true);
 let posts=0;
 const db={backendRpc:async(name,params)=>{
   const result=rpc(name,params);
   if(name==='service_reserve_resend_correspondence'){
     assert.equal(result.reserved,true);
     if(mode.endsWith('before-post')){activate(false);if(mode.startsWith('restart'))activate(true);}
   }
   // The final decision was already read by the database. A later stop
   // cannot atomically recall its in-flight response or an external POST.
   if(name==='service_resolve_gmail_outbox_target'&&mode==='stop-after-final-decision'){
     assert.equal(result[0].delivery_allowed,true);activate(false);
   }
   return result;
 }};
 const result=await dispatchResendCorrespondence({job,target,env:envResend,db,workerId,subject:job.subject,fetchImpl:async(url)=>{
   assert.equal(url,'https://api.resend.com/emails');posts++;
   if(mode==='stop-after-final-decision'){
     assert.equal(sql("select (manual_confirmation_enabled_from is null)::text from crm_private.booking_card_artist_settings where artist_id="+literal(artist)+";"),'true');
   }else{activate(false);activate(true);}
   if(mode.startsWith('unknown'))throw Error('synthetic lost response');
   return Response.json({id:mode==='stop-after-final-decision'?'f7411111-1111-4111-8111-111111111198':'f7411111-1111-4111-8111-111111111199'});
 }});
 const before=mode.endsWith('before-post'),unknown=mode.startsWith('unknown');
 assert.equal(posts,before?0:1);
 assert.equal(result.outcome,before?'rejected':unknown?'uncertain':'sent');
 assert.equal(sql("select a.state||':'||o.status::text from crm_private.resend_correspondence_attempts a join public.integration_outbox o on o.id=a.outbox_id where o.id="+literal(id)+";"),before?'rejected:dead':unknown?'uncertain:dead':'accepted:succeeded');
 activate(true);
 assert.equal(sql("select count(*) from public.integration_outbox where id="+literal(id)+" and status in ('pending','leased','failed');"),'0');
 console.log('PASS actual Worker/Postgres Resend',mode,posts,result.outcome);passed++;
}
service(instagram);
const values=new Map(),kv={async get(k){return values.get(k)??null;},async put(k,v){values.set(k,v);},async delete(k){values.delete(k);}};
const envIg={INSTAGRAM_TOKEN_ENCRYPTION_KEY:'A'.repeat(43),INSTAGRAM_OAUTH_TOKENS:kv};
await storeToken(envIg,{artist_id:artist,integration_key:'vladimir-instagram',instagram_user_id:'17841400000000001',access_token:'synthetic-token',expires_at:Date.now()+50*24*60*60*1000});
for(const mode of modes){
 const id=schedule(day++,'instagram');
 const [job]=rpc('claim_communication_outbox',{p_worker_id:workerId,p_channel:'instagram',p_limit:1,p_lease_seconds:120});
 assert.equal(job.outbox_id,id);assert.equal(job.job_valid,true);
 let posts=0,intentRecorded=false;
 const db={rpc:async(name,params)=>{
   const result=rpc(name,params);
   if(name==='service_begin_communication_send'){
     assert.equal(result.proceed,true);intentRecorded=true;
     if(mode.endsWith('before-post')){activate(false);if(mode.startsWith('restart'))activate(true);}
   }
   if(name==='service_resolve_instagram_booking_card_payload'&&intentRecorded&&mode==='stop-after-final-decision'){
     assert.equal(result[0].delivery_allowed,true);activate(false);
   }
   return result;
 }};
 const result=await processClaimedJob({supabase:db,claimedJob:job,channel:'instagram',workerId,
   prepare:ig.instagramPrepare(db),deliver:ig.instagramDeliver(envIg,db,async(url)=>{
     assert.match(url,/graph.*\/messages$/);posts++;
     if(mode==='stop-after-final-decision'){
       assert.equal(sql("select (manual_confirmation_enabled_from is null)::text from crm_private.booking_card_artist_settings where artist_id="+literal(artist)+";"),'true');
     }else{activate(false);activate(true);}
     if(mode.startsWith('unknown'))throw Error('synthetic lost response');
     return Response.json({message_id:mode==='stop-after-final-decision'?'ig_mid_LOCALRACE1629BOUNDARY':'ig_mid_LOCALRACE1629ACCEPTED'});
   })});
 const before=mode.endsWith('before-post'),unknown=mode.startsWith('unknown');
 assert.equal(posts,before?0:1);
 assert.equal(result.outcome,before||unknown?'failed':'succeeded');
 if(before||unknown)assert.equal(result.errorCode,before?'instagram_booking_card_obsolete':'communication_send_result_unknown');
 assert.equal(sql("select status::text||':'||coalesce(last_error_code,'ok') from public.integration_outbox where id="+literal(id)+";"),before?'failed:instagram_booking_card_obsolete':unknown?'dead:communication_send_result_unknown':'succeeded:ok');
 activate(true);
 if(before){
   // The existing retry policy may reclaim a definitively blocked job, but
   // the old activation epoch cannot authorize it even on a new lease.
   sql("update public.integration_outbox set next_attempt_at=now()-interval '11 days' where id="+literal(id)+";");
   const [retry]=rpc('claim_communication_outbox',{p_worker_id:workerId,p_channel:'instagram',p_limit:1,p_lease_seconds:120});
   assert.equal(retry.outbox_id,id);
   const again=await processClaimedJob({supabase:db,claimedJob:retry,channel:'instagram',workerId,
     prepare:ig.instagramPrepare(db),deliver:ig.instagramDeliver(envIg,db,async()=>{posts++;throw Error('must not send');})});
   assert.equal(again.errorCode,'instagram_booking_card_obsolete');assert.equal(posts,0);
 }
 console.log('PASS actual Worker/Postgres Instagram',mode,posts,result.outcome);passed++;
}
console.log('Actual Worker/Postgres provider race: '+passed+'/'+(2*modes.length)+'; includes two explicit final-decision boundary cases; no external provider requests.');
