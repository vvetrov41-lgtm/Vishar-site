// Run once on the dedicated, freshly reset local #1629 Supabase stack.
// Rollback rehearsal: exact integration-base Worker + migrated local database.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const base='5424b6bf751f32ee407e01fed69f603c497b8ca2';
const archived=resolve(process.argv[2]??'');
assert.ok(process.argv[2], 'provide exact base git archive directory');
for(const file of ['workers/gmail-production.js','workers/instagram-production.js','workers/lib/communications-drain.js','workers/lib/resend-correspondence-queue.mjs','workers/lib/instagram.js','admin/src/components/BookingCardStatusLine.tsx','admin/src/lib/session-pricing.ts']){
 assert.deepEqual(readFileSync(resolve(archived,file)),execFileSync('git',['show',base+':'+file]),'exact base '+file);
}
const old=async file=>import(pathToFileURL(resolve(archived,file)).href);
const {dispatchResendCorrespondence}=await old('workers/lib/resend-correspondence-queue.mjs');
const {storeToken}=await old('workers/lib/instagram.js');
const {__testing:ig}=await old('workers/instagram-production.js');
const {__testing:gmail}=await old('workers/gmail-production.js');
const {processClaimedJob}=await old('workers/lib/communications-drain.js');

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
 record_email_outbox_result:['scalar','p_outbox_id','p_worker_id','p_succeeded','p_provider_message_id','p_error_code'],
 service_expire_resend_correspondence_reservations:['scalar'],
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
function book(day){
 const result=JSON.parse(sql("begin;set local role authenticated;set local request.jwt.claims = "+literal(JSON.stringify({sub:actor,role:'authenticated'}))+";select public.schedule_appointment_with_price("+literal(artist)+",'f7211111-1111-4111-8111-111111111111','tattoo_session',date_trunc('day',now())+interval '"+day+" days 11 hours',date_trunc('day',now())+interval '"+day+" days 18 hours','confirmed','f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);commit;"));
 return result.appointment_id;
}
function jobFor(session,channel){
 const id=sql("select o.id from crm_private.booking_cards b join public.integration_outbox o on o.dedupe_key="+literal(channel+':booking_card:')+"||b.id::text where b.session_id="+literal(session)+" and b.superseded_at is null;");
 assert.match(id,/^[a-f0-9-]{36}$/);return id;
}

const workerId='rollback-base-worker';
const db={backendRpc:async(name,args)=>rpc(name,args),rpc:async(name,args)=>rpc(name,args)};
const envResend={VISHAR_ENVIRONMENT:'production',RESEND_CORRESPONDENCE_ENABLED:'true',LEAD_MAGNET_RESEND_API_KEY:['re','synthetic_only_not_live'].join('_')};
const values=new Map(),kv={async get(k){return values.get(k)??null;},async put(k,v){values.set(k,v);},async delete(k){values.delete(k);}};
const envIg={INSTAGRAM_TOKEN_ENCRYPTION_KEY:'A'.repeat(43),INSTAGRAM_OAUTH_TOKENS:kv};
await storeToken(envIg,{artist_id:artist,integration_key:'vladimir-instagram',instagram_user_id:'17841400000000001',access_token:'synthetic-token',expires_at:Date.now()+50*24*60*60*1000});
const due=id=>sql("update public.integration_outbox set next_attempt_at=now()-interval '10 days' where id="+literal(id)+";");
const state=id=>sql("select status::text||':'||coalesce(last_error_code,'ok') from public.integration_outbox where id="+literal(id)+";");
const claimEmail=id=>{due(id);const [job]=rpc('claim_email_outbox',{p_worker_id:workerId,p_limit:1,p_lease_seconds:120});assert.equal(job.outbox_id,id);return job;};
const claimIg=id=>{due(id);const [job]=rpc('claim_communication_outbox',{p_worker_id:workerId,p_channel:'instagram',p_limit:1,p_lease_seconds:120});assert.equal(job.outbox_id,id);return job;};
const status=id=>JSON.parse(sql("begin;set local role authenticated;set local request.jwt.claims="+literal(JSON.stringify({sub:actor,role:'authenticated'}))+";select public.get_session_booking_card_status("+literal(id)+");commit;"));
let passed=0,posts=0;
const deny=async()=>{posts++;throw Error('unexpected external request');};
const check=(name,fn)=>{fn();console.log('PASS '+name);passed++;};
activate(true);
const emailPending=book(210),emailLeased=book(211),emailReserved=book(212);
const ep=jobFor(emailPending,'email'),el=jobFor(emailLeased,'email'),er=jobFor(emailReserved,'email');
sql("update public.integration_outbox set next_attempt_at=now()+interval '1 day' where id in ("+[ep,el,er].map(literal).join(',')+");");
const leased=claimEmail(el),reservedJob=claimEmail(er);
assert.equal(leased.job_valid,true);assert.equal(reservedJob.job_valid,true);
const reservation=rpc('service_reserve_resend_correspondence',{p_outbox_id:er,p_worker_id:workerId,p_payload_sha256:'b'.repeat(64),p_subject:reservedJob.subject});
assert.equal(reservation.reserved,true);
const activeUi=status(emailPending);
service(instagram);
const igPending=book(213),igLeased=book(214);
const ip=jobFor(igPending,'instagram'),il=jobFor(igLeased,'instagram');
sql("update public.integration_outbox set next_attempt_at=now()+interval '1 day' where id in ("+[ip,il].map(literal).join(',')+");");
const igJob=claimIg(il);assert.equal(igJob.job_valid,true);

// 1) Stop before code rollback; keep the migration and ledger.
activate(false);
const stoppedUi=status(emailPending);
check('stop committed and old active status now blocked',()=>{
 assert.equal(activeUi.card_kind,'tattoo_manual_confirmed');assert.equal(stoppedUi.eligible,false);assert.equal(stoppedUi.reason,'deposit_not_paid_for_session');
});
// 2) Reconcile old reserved work without replay. Simulate an expired lease and
// missing provider acknowledgement, not a definitive failure.
sql("update crm_private.resend_correspondence_attempts set prepared_at=now()-interval '11 minutes' where outbox_id="+literal(er)+";update public.integration_outbox set lease_expires_at=now()-interval '1 minute' where id="+literal(er)+";");
check('abandoned Resend reservation terminal uncertain',()=>{
 assert.equal(rpc('service_expire_resend_correspondence_reservations',{}),1);
 assert.equal(state(er),'dead:resend_correspondence_uncertain');
 assert.equal(sql("select state from crm_private.resend_correspondence_attempts where outbox_id="+literal(er)+";"),'uncertain');
});
// 3) Previous code only starts after stop and in-flight reconciliation. A
// retained leased job presented to the old worker must be denied by DB.
for(const [name,job] of [['leased',leased],['pending',claimEmail(ep)]]){
 if(name==='pending')assert.equal(job.job_valid,false);
 try{await gmail.processEmailJob(job,envResend,db,workerId,deny);assert.fail('old Gmail should block');}
 catch(e){assert.match(e.message,/^gmail_(deposit_email_obsolete|email_job_invalid)$/);await db.backendRpc('record_email_outbox_result',{p_outbox_id:job.outbox_id,p_worker_id:workerId,p_succeeded:false,p_error_code:e.message});}
 check('previous Gmail '+name+' manual job does not send',()=>assert.equal(posts,0));
}
for(const [name,job] of [['leased',igJob],['pending',claimIg(ip)]]){
 const result=await processClaimedJob({supabase:db,claimedJob:job,channel:'instagram',workerId,prepare:ig.instagramPrepare(db),deliver:ig.instagramDeliver(envIg,db,deny)});
 check('previous Instagram '+name+' manual job does not send',()=>{assert.equal(result.outcome,'failed');assert.equal(result.errorCode,'instagram_booking_card_obsolete');assert.equal(posts,0);});
}
// 4) Restart has a new epoch and does not revive these old cards.
activate(true);
check('restart preserves old epoch denial',()=>{
 for(const id of [emailPending,emailLeased,emailReserved,igPending,igLeased])assert.equal(status(id).eligible,false);
 assert.equal(state(er),'dead:resend_correspondence_uncertain');
});
activate(false);
// Ordinary paid confirmation must still work on the prior Worker with the
// migrated schema. Create it while manual mode is off.
function pay(id,request){
 sql("begin;set local role authenticated;set local request.jwt.claims="+literal(JSON.stringify({sub:actor,role:'authenticated'}))+";select public.record_session_receipt("+literal(id)+","+literal(request)+",'deposit',250,'cash');commit;");
}
const paidIg=book(215);pay(paidIg,'f7411111-1111-4111-8111-111111111195');
const pi=jobFor(paidIg,'instagram');
const paidJob=claimIg(pi);
const igResult=await processClaimedJob({supabase:db,claimedJob:paidJob,channel:'instagram',workerId,prepare:ig.instagramPrepare(db),deliver:ig.instagramDeliver(envIg,db,async()=>{posts++;return Response.json({message_id:'ig_mid_ROLLBACK1629PAID'});})});
check('previous Instagram paid card still works with migration',()=>{assert.equal(igResult.outcome,'succeeded');assert.equal(state(pi),'succeeded:ok');});
// Make email the latest actual channel again; keep Instagram code/settings unchanged.
service("select public.service_record_gmail_client_history("+literal(artist)+",'f7211111-1111-4111-8111-111111111111',now(),'inbound');");
const paidEmail=book(216);pay(paidEmail,'f7411111-1111-4111-8111-111111111196');
const pe=jobFor(paidEmail,'email'),pj=claimEmail(pe);
const [target]=rpc('service_resolve_gmail_outbox_target',{p_outbox_id:pe,p_worker_id:workerId});
const sent=await dispatchResendCorrespondence({job:pj,target,env:envResend,db,workerId,subject:pj.subject,fetchImpl:async()=>{posts++;return Response.json({id:'f7411111-1111-4111-8111-111111111197'});}});
check('previous Resend paid card still works with migration',()=>{assert.equal(sent.outcome,'sent');assert.equal(state(pe),'succeeded:ok');assert.equal(posts,2);});
console.log('Rollback previous Worker scenarios: '+passed+'/9; zero manual provider POSTs, two synthetic paid POSTs.');
// Regression: actual first deposit after the stop/supersession and code
// rollback. The historical unpaid card stays dead. Only the provably
// never-authorized email can get a new ordinary paid confirmation.
pay(emailReserved,'f7411111-1111-4111-8111-111111111198');
pay(emailPending,'f7411111-1111-4111-8111-111111111199');
const lateUnknown=status(emailReserved),lateUnsent=status(emailPending);
check('late unknown: paid snapshot exists, original uncertainty retained',()=>{
 assert.equal(lateUnknown.card_kind,'tattoo_deposit_paid');
 assert.equal(Number(lateUnknown.deposit_paid),250);assert.equal(Number(lateUnknown.remaining_balance),730);
 assert.ok(lateUnknown.card);
 assert.equal(lateUnknown.deliveries.length,1);
 assert.equal(lateUnknown.deliveries[0].status,'skipped');
 assert.equal(lateUnknown.deliveries[0].skip_reason,'prior_manual_confirmation_uncertain');
 assert.equal(state(er),'dead:resend_correspondence_uncertain');
});
check('late known unsent: ordinary paid confirmation exactly once',()=>{
 assert.equal(lateUnsent.card_kind,'tattoo_deposit_paid');
 assert.equal(Number(lateUnsent.deposit_paid),250);assert.equal(Number(lateUnsent.remaining_balance),730);
 assert.ok(lateUnsent.card);
 assert.equal(lateUnsent.deliveries.length,1);assert.equal(lateUnsent.deliveries[0].status,'queued');
 assert.equal(sql("select count(*) from crm_private.booking_cards b join public.integration_outbox o on o.dedupe_key='email:booking_card:'||b.id::text where b.session_id="+literal(emailPending)+" and b.card_kind='tattoo_deposit_paid' and b.superseded_at is null;"),'1');
 assert.equal(sql("select count(*) from public.integration_outbox where id="+literal(ep)+" and status='dead' and manual_confirmation_email_authorized_at is null;"),'1');
});
check('all original manual cards remain obsolete and receipt replay is idempotent',()=>{
 pay(emailReserved,'f7411111-1111-4111-8111-111111111198');
 pay(emailPending,'f7411111-1111-4111-8111-111111111199');
 assert.deepEqual(status(emailReserved),lateUnknown);
 assert.deepEqual(status(emailPending),lateUnsent);
 assert.equal(sql("select count(*) from crm_private.booking_cards where session_id in ("+[emailPending,emailReserved].map(literal).join(',')+") and card_kind='tattoo_manual_confirmed' and (superseded_at is null or crm_private.manual_booking_card_send_allowed(id));"),'0');
 assert.equal(sql("select count(*) from public.payment_transactions where idempotency_key in ('f7411111-1111-4111-8111-111111111198','f7411111-1111-4111-8111-111111111199');"),'2');
});
writeFileSync(resolve(archived,'admin/src/test/rollback-status-fixtures.json'),JSON.stringify({active:activeUi,stopped:stoppedUi,paid:status(paidEmail),lateUnknown,lateUnsent},null,2));
const replacement=jobFor(emailPending,'email'),replacementJob=claimEmail(replacement);
const [replacementTarget]=rpc('service_resolve_gmail_outbox_target',{p_outbox_id:replacement,p_worker_id:workerId});
const replacementResult=await dispatchResendCorrespondence({job:replacementJob,target:replacementTarget,env:envResend,db,workerId,subject:replacementJob.subject,fetchImpl:async()=>{posts++;return Response.json({id:'f7411111-1111-4111-8111-111111111190'});}});
check('previous Resend sends only new ordinary paid confirmation (mock)',()=>{assert.equal(replacementResult.outcome,'sent');assert.equal(state(replacement),'succeeded:ok');assert.equal(posts,3);});
console.log('Rollback readiness: '+passed+'/13; zero original manual POSTs; three synthetic ordinary paid POSTs.');
