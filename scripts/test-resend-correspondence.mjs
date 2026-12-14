// Resend transport for Vladimir's ordinary CRM correspondence: adapter,
// signed receipt verification, queue reservation, Gmail copy reconciliation
// and the processEmailJob integration. Synthetic data only; no network.
import assert from 'node:assert/strict';
import { GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, storeRefreshToken } from '../workers/lib/google-gmail.js';
import { __testing as worker } from '../workers/gmail-production.js';
import { __testing as gateway } from '../workers/lib/gmail-supabase.js';

let passes = 0;
async function test(name, fn) {
  try { await fn(); passes += 1; }
  catch (error) { console.error(`FAIL: ${name}`); throw error; }
}
const encryptionKey = Buffer.alloc(32, 7).toString('base64url');
const syntheticSecret = (prefix = '') => `${prefix}${'x'.repeat(40)}`;
function kv() {
  const values = new Map();
  return {
    async get(key) { return values.get(key) ?? null; },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
  };
}
function oauthEnv() {
  return {
    GMAIL_OAUTH_ENABLED: 'true', GMAIL_VLADIMIR_ENABLED: 'true', GMAIL_KRISTINA_ENABLED: 'false',
    GOOGLE_OAUTH_CLIENT_ID: 'client-id-1234567890', GOOGLE_OAUTH_CLIENT_SECRET: syntheticSecret(),
    GMAIL_TOKEN_ENCRYPTION_KEY: encryptionKey, GMAIL_OAUTH_STATE: kv(), GMAIL_OAUTH_TOKENS: kv(),
  };
}

await test('Worker gateway allow-lists exactly the Resend backend RPCs it calls', () => {
  for (const name of ['service_reserve_resend_correspondence','service_record_resend_correspondence',
    'service_expire_resend_correspondence_reservations','service_list_resend_copy_checks','service_record_resend_mailbox_copy']) {
    assert(gateway.BACKEND_RPCS.has(name), name);
  }
});

const {prepareResendRequest,sendResendCorrespondence,RESEND_MAILBOX}=await import('../workers/lib/resend-correspondence.mjs');
const resendTestId='11111111-1111-4111-8111-111111111111';
const resendTestEnv={VISHAR_ENVIRONMENT:'production',RESEND_CORRESPONDENCE_ENABLED:'true',LEAD_MAGNET_RESEND_API_KEY: 're_'+'synthetic_only_not_live'};
const resendTestTarget={artist_id:'a1111111-1111-4111-8111-111111111111',integration_key:'google_gmail_vladimir',mailbox_email:RESEND_MAILBOX,client_email:'client@example.test',email_message_id:resendTestId,delivery_allowed:true};
const resendTestMessage={toEmail:'client@example.test',emailMessageId:resendTestId,subject:'Test',body:'Test body',htmlBody:'<p>Test</p>',inReplyTo:'<prior@example.test>',references:'<first@example.test> <prior@example.test>'};
const resendTestOptions={preparedAt:1000,now:2000};
await test('Resend correspondence uses fixed From/Reply-To, a blind mailbox copy and only the pinned Vladimir route',()=>{
  const request=prepareResendRequest(resendTestEnv,resendTestTarget,resendTestMessage,resendTestOptions);
  assert.equal(request.key,'crm-email/'+resendTestId);
  assert.deepEqual(request.payload,{from:'Vladimir Vishar <info@vishartattoo.com>',to:['client@example.test'],bcc:[RESEND_MAILBOX],subject:'Test',text:'Test body',html:'<p>Test</p>',reply_to:'info@vishartattoo.com',headers:{'X-Vishar-Email-ID':resendTestId,'In-Reply-To':'<prior@example.test>',References:'<first@example.test> <prior@example.test>'}});
  const plain=prepareResendRequest(resendTestEnv,resendTestTarget,{...resendTestMessage,htmlBody:null,inReplyTo:null,references:null},resendTestOptions);
  assert.deepEqual(Object.keys(plain.payload).sort(),['bcc','from','headers','reply_to','subject','text','to']);
  assert.deepEqual(plain.payload.headers,{'X-Vishar-Email-ID':resendTestId});
  for(const [env,target,message,opts] of [
    [{...resendTestEnv,RESEND_CORRESPONDENCE_ENABLED:'false'},resendTestTarget,resendTestMessage,resendTestOptions],
    [{...resendTestEnv,VISHAR_ENVIRONMENT:'staging'},resendTestTarget,resendTestMessage,resendTestOptions],
    [resendTestEnv,{...resendTestTarget,artist_id:'a2222222-2222-4222-8222-222222222222'},resendTestMessage,resendTestOptions],
    [resendTestEnv,{...resendTestTarget,integration_key:'google_gmail_kristina'},resendTestMessage,resendTestOptions],
    [resendTestEnv,{...resendTestTarget,mailbox_email:'other-mailbox@example.test'},resendTestMessage,resendTestOptions],
    [resendTestEnv,{...resendTestTarget,delivery_allowed:false},resendTestMessage,resendTestOptions],
    [resendTestEnv,resendTestTarget,{...resendTestMessage,toEmail:'other@example.test'},resendTestOptions],
    [resendTestEnv,{...resendTestTarget,client_email:'info@vishartattoo.com'},{...resendTestMessage,toEmail:'info@vishartattoo.com'},resendTestOptions],
    [resendTestEnv,resendTestTarget,{...resendTestMessage,emailMessageId:'22222222-2222-4222-8222-222222222222'},resendTestOptions],
    [resendTestEnv,resendTestTarget,{...resendTestMessage,inReplyTo:'<prior@example.test>\r\nBcc: bad'},resendTestOptions],
    [resendTestEnv,resendTestTarget,{...resendTestMessage,references:'<a@example.test> Bcc:bad'},resendTestOptions],
    [resendTestEnv,resendTestTarget,{...resendTestMessage,subject:'Test\nBcc: bad'},resendTestOptions],
    [resendTestEnv,resendTestTarget,resendTestMessage,{preparedAt:1000,now:1000+23*3600000}],
  ])assert.throws(()=>prepareResendRequest(env,target,message,opts));
});
await test('Resend receipt does not pretend to be a Gmail thread and uses one idempotent request',async()=>{
  let calls=0;
  const receipt=await sendResendCorrespondence(resendTestEnv,resendTestTarget,resendTestMessage,{...resendTestOptions,fetchImpl:async(url,init)=>{
    calls++;assert.equal(url,'https://api.resend.com/emails');assert.equal(init.redirect,'manual');
    assert.equal(init.headers['Idempotency-Key'],'crm-email/'+resendTestId);
    assert.deepEqual(JSON.parse(init.body).bcc,[RESEND_MAILBOX]);
    return Response.json({id:resendTestId});
  }});
  assert.equal(calls,1);assert.deepEqual(receipt,{provider:'resend',providerMessageId:resendTestId,acceptance:'accepted'});
});
await test('Resend ambiguous results never trigger an automatic retry',async()=>{
  for(const result of [()=>{throw Error('timeout')},()=>Response.json({}, {status:503}),()=>Response.json({}, {status:409}),()=>new Response(null,{status:307,headers:{Location:'https://example.invalid'}}),()=>Response.json({id:'invalid'})]){
    let calls=0;await assert.rejects(sendResendCorrespondence(resendTestEnv,resendTestTarget,resendTestMessage,{...resendTestOptions,fetchImpl:async()=>{calls++;return result()}}),/resend_correspondence_uncertain/);
    assert.equal(calls,1);
  }
  await assert.rejects(sendResendCorrespondence(resendTestEnv,resendTestTarget,resendTestMessage,{...resendTestOptions,fetchImpl:async()=>Response.json({},{status:422})}),/resend_correspondence_rejected/);
});

const {verifyResendEvent}=await import('../workers/lib/resend-correspondence-webhook.mjs');
const webhookSecret='whsec_'+Buffer.alloc(32,17).toString('base64');
const webhookNow=1795813200;
const webhookEvent={type:'email.sent',created_at:'2026-11-27T21:00:00Z',data:{email_id:resendTestId,from:'Vladimir Vishar <info@vishartattoo.com>',to:['client@example.test'],message_id:'<provider-rfc@example.test>',subject:'Do not retain'}};
async function webhookHeaders(raw,ts=webhookNow,id='msg_synthetic_webhook',keyBytes=Buffer.alloc(32,17)){
  const key=await crypto.subtle.importKey('raw',keyBytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(id+'.'+ts+'.'+raw))).toString('base64');
  return new Headers({'svix-id':id,'svix-timestamp':String(ts),'svix-signature':'v1,'+sig});
}
await test('verified Resend event yields bounded receipt metadata, not body or subject',async()=>{
 const raw=JSON.stringify(webhookEvent);
 const result=await verifyResendEvent({rawBody:raw,headers:await webhookHeaders(raw),secret:webhookSecret,nowSeconds:webhookNow});
 assert.deepEqual(result,{eventId:'msg_synthetic_webhook',providerMessageId:resendTestId,type:'email.sent',from:'info@vishartattoo.com',to:['client@example.test'],rfcMessageId:'<provider-rfc@example.test>',createdAt:'2026-11-27T21:00:00.000Z'});
});
await test('Resend accepts documented Svix 24-byte signing keys, rejects short or mismatched keys',async()=>{
 const raw=JSON.stringify({...webhookEvent,type:'email.delivered'});
 const keyBytes=Buffer.alloc(24,19);
 const secret='whsec_'+keyBytes.toString('base64');
 const headers=await webhookHeaders(raw,webhookNow,'msg_synthetic_webhook',keyBytes);
 assert.equal((await verifyResendEvent({rawBody:raw,headers,secret,nowSeconds:webhookNow})).type,'email.delivered');
 await assert.rejects(verifyResendEvent({rawBody:raw,headers,secret:'whsec_'+Buffer.alloc(24,20).toString('base64'),nowSeconds:webhookNow}),/signature_invalid/);
 const short=Buffer.alloc(23,19);
 await assert.rejects(verifyResendEvent({rawBody:raw,headers:await webhookHeaders(raw,webhookNow,'msg_synthetic_webhook',short),secret:'whsec_'+short.toString('base64'),nowSeconds:webhookNow}),/webhook_invalid/);
});
await test('Resend webhook denies tampering, stale events and wrong signatures',async()=>{
 const raw=JSON.stringify(webhookEvent);
 const headers=await webhookHeaders(raw);
 await assert.rejects(verifyResendEvent({rawBody:raw+' ',headers,secret:webhookSecret,nowSeconds:webhookNow}),/signature_invalid/);
 await assert.rejects(verifyResendEvent({rawBody:raw,headers,secret:webhookSecret,nowSeconds:webhookNow+301}),/webhook_invalid/);
 await assert.rejects(verifyResendEvent({rawBody:raw,headers,secret:'whsec_'+Buffer.alloc(32,99).toString('base64'),nowSeconds:webhookNow}),/signature_invalid/);
});
await test('Resend webhook ignores unrelated sender or event and rejects injected RFC IDs',async()=>{
 for(const event of [{...webhookEvent,data:{...webhookEvent.data,from:'other@example.test'}},{...webhookEvent,type:'email.opened'}]){
  const raw=JSON.stringify(event);
  assert.equal(await verifyResendEvent({rawBody:raw,headers:await webhookHeaders(raw),secret:webhookSecret,nowSeconds:webhookNow}),null);
 }
 const raw=JSON.stringify({...webhookEvent,data:{...webhookEvent.data,message_id:'<id@example.test>\r\nBcc: bad'}});
 await assert.rejects(verifyResendEvent({rawBody:raw,headers:await webhookHeaders(raw),secret:webhookSecret,nowSeconds:webhookNow}),/webhook_invalid/);
});

await test('correspondence uses the existing guide sending secret and fails closed if absent',()=>{
 const {LEAD_MAGNET_RESEND_API_KEY,...withoutKey}=resendTestEnv;
 assert.throws(()=>prepareResendRequest(withoutKey,resendTestTarget,resendTestMessage,resendTestOptions),/resend_correspondence_disabled/);
 assert.equal(prepareResendRequest({...withoutKey,LEAD_MAGNET_RESEND_API_KEY},resendTestTarget,resendTestMessage,resendTestOptions).key,'crm-email/'+resendTestId);
});

const {resendRouteCandidate,dispatchResendCorrespondence,findResendMailboxCopy,reconcileResendCorrespondence}=await import('../workers/lib/resend-correspondence-queue.mjs');
const queueJob={outbox_id:'22222222-2222-4222-8222-222222222222',email_message_id:resendTestId,attempt_count:0,subject:'Test',body:'Test body',html_body:'<p>Test</p>',thread_context_id:null};
const dispatchArgs=(db,fetchImpl)=>({job:queueJob,env:resendTestEnv,db,target:resendTestTarget,workerId:'test-worker',fetchImpl,subject:'Test',inReplyTo:'<prior@example.test>',references:'<prior@example.test>'});
await test('Resend route candidate is Vladimir-only behind the Worker kill switch',()=>{
 assert.equal(resendRouteCandidate(resendTestEnv,resendTestTarget),true);
 assert.equal(resendRouteCandidate({...resendTestEnv,RESEND_CORRESPONDENCE_ENABLED:'false'},resendTestTarget),false);
 assert.equal(resendRouteCandidate(resendTestEnv,{...resendTestTarget,artist_id:'a2222222-2222-4222-8222-222222222222',integration_key:'google_gmail_kristina',mailbox_email:'other-mailbox@example.test'}),false);
});
await test('database route decides before any provider call; routed=false keeps the Gmail path',async()=>{
 let calls=0;
 const result=await dispatchResendCorrespondence(dispatchArgs({backendRpc:async(name)=>{assert.equal(name,'service_reserve_resend_correspondence');return {routed:false};}},async()=>{calls++;}));
 assert.equal(result,null);assert.equal(calls,0);
});
await test('Resend-only limits never block a job the route keeps on Gmail; routed invalid jobs are rejected unsent',async()=>{
 const longSubject='Re: '+'x'.repeat(600);
 let calls=0;
 const offRoute=await dispatchResendCorrespondence({...dispatchArgs({backendRpc:async()=>({routed:false})},async()=>{calls++;}),subject:longSubject});
 assert.equal(offRoute,null);assert.equal(calls,0);
 const states=[];
 const db={backendRpc:async(name,args)=>{if(name==='service_reserve_resend_correspondence')return {routed:true,reserved:true,email_message_id:resendTestId,prepared_at:new Date(Date.now()-1000).toISOString()};states.push(args.p_state);return {state:args.p_state};}};
 const routed=await dispatchResendCorrespondence({...dispatchArgs(db,async()=>{calls++;}),subject:longSubject});
 assert.equal(routed.outcome,'rejected');assert.deepEqual(states,['rejected']);assert.equal(calls,0);
});
await test('queue reserves before provider call and records uncertainty without fallback',async()=>{
 const events=[];
 const db={backendRpc:async(name,args)=>{events.push([name,args]);if(name==='service_reserve_resend_correspondence')return {routed:true,reserved:true,email_message_id:resendTestId,prepared_at:new Date(Date.now()-1000).toISOString()};return {state:args.p_state};}};
 const result=await dispatchResendCorrespondence(dispatchArgs(db,async()=>{events.push(['provider']);throw Error('timeout');}));
 assert.deepEqual(events.map(x=>x[0]),['service_reserve_resend_correspondence','provider','service_record_resend_correspondence']);
 assert.equal(events[0][1].p_payload_sha256,events[2][1].p_payload_sha256);
 assert.equal(events[0][1].p_subject,'Test');
 assert.equal(events[2][1].p_state,'uncertain');assert.equal(result.outcome,'uncertain');
});
await test('accepted and rejected provider outcomes are recorded exactly once',async()=>{
 for(const [response,state,providerId] of [[()=>Response.json({id:resendTestId}),'accepted',resendTestId],[()=>Response.json({},{status:422}),'rejected',null],[()=>Response.json({},{status:429}),'rejected',null]]){
  const records=[];let calls=0;
  const db={backendRpc:async(name,args)=>{if(name==='service_reserve_resend_correspondence')return {routed:true,reserved:true,email_message_id:resendTestId,prepared_at:new Date().toISOString()};records.push(args);return {state:args.p_state};}};
  const result=await dispatchResendCorrespondence(dispatchArgs(db,async()=>{calls++;return response();}));
  assert.equal(calls,1);assert.equal(records.length,1);assert.equal(records[0].p_state,state);assert.equal(records[0].p_provider_message_id,providerId);
  assert.equal(result.outcome,state==='accepted'?'sent':state);
 }
});
await test('denied or repeated reservation cannot trigger any network send',async()=>{
 for(const reply of [{routed:true,reserved:false},{reserved:true,email_message_id:'33333333-3333-4333-8333-333333333333',prepared_at:new Date().toISOString()},null]){
  let calls=0;
  await assert.rejects(dispatchResendCorrespondence(dispatchArgs({backendRpc:async()=>reply},async()=>{calls++;})),/reservation_denied/);
  assert.equal(calls,0);
 }
});

// Deterministic interleaving: stop/restart commits while the reservation
// response is in flight, or while the simulated provider request is in flight.
for (const mode of ['disabled-before-post','restart-before-post','accepted-after-post','unknown-after-post']) {
 await test('manual booking Resend race: '+mode,async()=>{
  let epoch=1,posts=0,reserved=false;
  const records=[];
  const target={...resendTestTarget,outbox_id:queueJob.outbox_id,client_id:'f3333333-3333-4333-8333-333333333333',
    enquiry_id:null,configuration:{booking_card_reply_in_existing_thread:true}};
  const db={async backendRpc(name,args){
    if(name==='service_reserve_resend_correspondence'){
      assert.equal(reserved,false);reserved=true;
      if(mode==='disabled-before-post')epoch=0;
      if(mode==='restart-before-post')epoch=2;
      return {routed:true,reserved:true,email_message_id:resendTestId,prepared_at:new Date().toISOString()};
    }
    if(name==='service_resolve_gmail_outbox_target'){
      assert.equal(args.p_outbox_id,queueJob.outbox_id);
      assert.equal(args.p_worker_id,'test-worker');
      return [{...target,delivery_allowed:epoch===1}];
    }
    if(name==='service_record_resend_correspondence'){
      records.push(args);return {state:args.p_state};
    }
    throw Error('unexpected RPC '+name);
  }};
  const result=await dispatchResendCorrespondence({...dispatchArgs(db,async()=>{
    posts++;epoch=2; // request has already crossed the simulated provider boundary
    if(mode==='unknown-after-post')throw Error('connection lost after POST');
    return Response.json({id:resendTestId});
  }),target});
  const before=mode.endsWith('before-post');
  assert.equal(posts,before?0:1);
  assert.equal(records.length,1);
  assert.equal(records[0].p_state,before?'rejected':mode==='unknown-after-post'?'uncertain':'accepted');
  assert.equal(result.outcome,before?'rejected':mode==='unknown-after-post'?'uncertain':'sent');
  if(before)assert.equal(result.error_code,'resend_correspondence_booking_card_obsolete');
 });
}

function copyMessage(id,{emailId=resendTestId,from='Vladimir Vishar <info@vishartattoo.com>',to='client@example.test',rfc='<copy@resend.dev>'}={}){
 return {id,threadId:'thread_'+id,payload:{headers:[{name:'From',value:from},{name:'To',value:to},{name:'Message-ID',value:rfc},{name:'X-Vishar-Email-ID',value:emailId}]}};
}
await test('mailbox copy is matched by our exact X-Vishar-Email-ID, sender and recipient only',async()=>{
 const store={copy_other:copyMessage('copy_other',{emailId:'44444444-4444-4444-8444-444444444444'}),copy_real:copyMessage('copy_real')};
 const paths=[];
 const gmailFetch=async(path)=>{paths.push(path);if(path.startsWith('/gmail/v1/users/me/messages?'))return {messages:[{id:'copy_other'},{id:'copy_real'}]};return store[path.split('/').pop().split('?')[0]];};
 assert.deepEqual(await findResendMailboxCopy(gmailFetch,{emailMessageId:resendTestId,clientEmail:'client@example.test',acceptedAt:'2026-12-02T12:00:00Z'}),{gmailMessageId:'copy_real',gmailThreadId:'thread_copy_real',rfcMessageId:'<copy@resend.dev>'});
 assert.equal(new URL('https://x'+paths[0]).searchParams.get('q'),'from:info@vishartattoo.com to:client@example.test after:1796212500 before:1796234400');
 await assert.rejects(findResendMailboxCopy(gmailFetch,{emailMessageId:resendTestId,clientEmail:'client@example.test',acceptedAt:'nope'}),/candidate_invalid/);
 store.copy_real=copyMessage('copy_real',{from:'stranger@example.test'});
 assert.equal(await findResendMailboxCopy(gmailFetch,{emailMessageId:resendTestId,clientEmail:'client@example.test',acceptedAt:'2026-12-02T12:00:00Z'}),null);
 store.copy_real=copyMessage('copy_real',{rfc:'<bad>\r\nBcc: x'});
 assert.equal(await findResendMailboxCopy(gmailFetch,{emailMessageId:resendTestId,clientEmail:'client@example.test',acceptedAt:'2026-12-02T12:00:00Z'}),null);
});
await test('mailbox copy beyond the first listing page is still reached, within a page bound',async()=>{
 const pages=[];
 const fill=(n,p)=>Array.from({length:n},(_,i)=>({id:`busy_${p}_${i}`}));
 const gmailFetch=async(path)=>{
  if(path.startsWith('/gmail/v1/users/me/messages?')){
   const token=new URL('https://x'+path).searchParams.get('pageToken');pages.push(token);
   if(!token)return {messages:fill(25,0),nextPageToken:'page2'};
   if(token==='page2')return {messages:[{id:'copy_real'}],nextPageToken:'page3'};
   return {messages:fill(25,9),nextPageToken:'never'};
  }
  const id=path.split('/').pop().split('?')[0];
  return id==='copy_real'?copyMessage('copy_real'):copyMessage(id,{emailId:'44444444-4444-4444-8444-444444444444'});
 };
 const args={emailMessageId:resendTestId,clientEmail:'client@example.test',acceptedAt:'2026-12-02T12:00:00Z'};
 assert.equal((await findResendMailboxCopy(gmailFetch,args)).gmailMessageId,'copy_real');
 assert.deepEqual(pages,[null,'page2']);
 pages.length=0;
 const endless=async(path)=>path.startsWith('/gmail/v1/users/me/messages?')?(pages.push(1),{messages:fill(25,pages.length),nextPageToken:'more'}):copyMessage('x',{emailId:'44444444-4444-4444-8444-444444444444'});
 assert.equal(await findResendMailboxCopy(endless,args),null);
 assert.equal(pages.length,4);
});
await test('reconciliation expires stale reservations, never sends and opens Gmail only when needed',async()=>{
 const calls=[];let opened=0;
 const db=(candidates)=>({backendRpc:async(name,args)=>{calls.push([name,args]);if(name==='service_list_resend_copy_checks')return candidates;return {};}});
 assert.deepEqual(await reconcileResendCorrespondence({env:resendTestEnv,db:db([]),openGmail:async()=>{opened++;}}),{skipped:false,checked:0,matched:0});
 assert.equal(opened,0);
 assert.deepEqual(calls.map(x=>x[0]),['service_expire_resend_correspondence_reservations','service_list_resend_copy_checks']);
 calls.length=0;
 const gmailFetch=async(path)=>path.startsWith('/gmail/v1/users/me/messages?')?{messages:[{id:'copy_real'}]}:copyMessage('copy_real');
 const result=await reconcileResendCorrespondence({env:resendTestEnv,db:db([{email_message_id:resendTestId,client_email:'client@example.test',accepted_at:'2026-12-02T12:00:00Z'}]),openGmail:async()=>gmailFetch});
 assert.deepEqual(result,{skipped:false,checked:1,matched:1});
 assert.deepEqual(calls.at(-1),['service_record_resend_mailbox_copy',{p_email_message_id:resendTestId,p_gmail_message_id:'copy_real',p_gmail_thread_id:'thread_copy_real',p_rfc_message_id:'<copy@resend.dev>'}]);
 assert.deepEqual(await reconcileResendCorrespondence({env:{...resendTestEnv,RESEND_CORRESPONDENCE_ENABLED:'false'},db:db([]),openGmail:async()=>{throw Error('no');}}),{skipped:true});
});

await test('Vladimir job on the Resend route never calls Gmail send and keeps reply headers',async()=>{
 const env={...oauthEnv(),...resendTestEnv};
 const job={outbox_id:'f1111111-1111-4111-8111-111111111111',email_message_id:'f2222222-2222-4222-8222-222222222222',
  artist_id:'a1111111-1111-4111-8111-111111111111',client_id:'f3333333-3333-4333-8333-333333333333',enquiry_id:'f4444444-4444-4444-8444-444444444444',
  integration_key:'google_gmail_vladimir',mailbox_email:RESEND_MAILBOX,to_email:'local-client@example.test',
  subject:'Re: Your tattoo enquiry',body:'Reply body',thread_context_id:'f5555555-5555-4555-8555-555555555555',attempt_count:0,job_valid:true};
 await storeRefreshToken(env,{artist_id:job.artist_id,integration_key:job.integration_key,mailbox_email:job.mailbox_email,
  refresh_token:syntheticSecret('refresh-'),scope:`${GMAIL_READ_SCOPE} ${GMAIL_SEND_SCOPE}`});
 const rpc=[];
 const db={async backendRpc(name,args){rpc.push([name,args]);
  if(name==='service_resolve_gmail_outbox_target')return [{...job,client_email:job.to_email,delivery_allowed:true}];
  if(name==='service_get_gmail_thread_context')return [{provider_thread_id:'thread_ctx',subject:job.subject}];
  if(name==='service_reserve_resend_correspondence')return {routed:true,reserved:true,email_message_id:job.email_message_id,prepared_at:new Date().toISOString()};
  if(name==='service_record_resend_correspondence')return {state:args.p_state};
  throw Error('unexpected rpc '+name);}};
 let resendBody;
 const fetchImpl=async(url,options={})=>{
  if(String(url).includes('oauth2.googleapis.com/token'))return Response.json({access_token:'synthetic-access'});
  if(String(url).endsWith('/profile'))return Response.json({emailAddress:job.mailbox_email});
  if(String(url).includes('/threads/thread_ctx?'))return Response.json({id:'thread_ctx',messages:[{id:'incoming',internalDate:'1700000000000',payload:{mimeType:'text/plain',headers:[
   {name:'From',value:job.to_email},{name:'To',value:'info@vishartattoo.com'},{name:'Subject',value:job.subject},
   {name:'Message-ID',value:'<client@example.test>'},{name:'References',value:'<copy@resend.dev>'}],body:{data:Buffer.from('Hi').toString('base64url')}}}]});
  if(String(url).includes('/messages?'))return Response.json({resultSizeEstimate:0});
  if(url==='https://api.resend.com/emails'){resendBody=JSON.parse(options.body);return Response.json({id:'99999999-9999-4999-8999-999999999999'});}
  throw Error('unexpected '+url);
 };
 const result=await worker.processEmailJob(job,env,db,'local-worker',fetchImpl);
 assert.deepEqual(result,{outbox_id:job.outbox_id,outcome:'sent',provider:'resend'});
 assert.equal(resendBody.headers['In-Reply-To'],'<client@example.test>');
 assert.equal(resendBody.headers.References,'<copy@resend.dev> <client@example.test>');
 assert.deepEqual(resendBody.to,[job.to_email]);
 const reserve=rpc.find(x=>x[0]==='service_reserve_resend_correspondence')[1];
 assert.equal(reserve.p_thread_context_id,job.thread_context_id);assert.equal(reserve.p_gmail_thread_id,'thread_ctx');
 assert(!rpc.some(x=>x[0]==='record_email_outbox_result'||x[0]==='service_upsert_gmail_thread_context'));

 // A job already sent by Gmail before the route changed stays on the legacy
 // path, which deduplicates instead of sending a second copy. attempt_count
 // stays zero when an expired lease is reclaimed, so it must not gate this.
 const legacy=[];
 const dbRetry={async backendRpc(name){legacy.push(name);
  if(name==='service_resolve_gmail_outbox_target')return [{...job,client_email:job.to_email,delivery_allowed:true}];
  if(name==='service_get_gmail_thread_context')return [{provider_thread_id:'thread_ctx',subject:job.subject}];
  if(name==='service_upsert_gmail_thread_context'||name==='record_email_outbox_result')return {};
  throw Error('unexpected rpc '+name);}};
 const retryFetch=async(url,options)=>String(url).includes('/messages?')?Response.json({messages:[{id:'gmail_sent_1',threadId:'thread_ctx'}]}):fetchImpl(url,options);
 assert.equal((await worker.processEmailJob({...job,attempt_count:0},env,dbRetry,'local-worker',retryFetch)).outcome,'deduplicated');
 assert(!legacy.includes('service_reserve_resend_correspondence'));
});

const {handleResendCorrespondenceWebhook}=await import('../workers/lib/resend-correspondence-webhook-handler.mjs');
await test('signed webhook route fails closed, bounds payload, and forwards only receipt metadata',async()=>{
 const raw=JSON.stringify(webhookEvent);
 const url='https://gmail.vishartattoo.com/v1/webhooks/resend-correspondence';
 const signed=async(body=raw)=>new Request(url,{method:'POST',headers:await webhookHeaders(raw),body});
 const env={RESEND_CORRESPONDENCE_WEBHOOK_SECRET:webhookSecret};
 const calls=[];const rpc=async(name,args)=>{calls.push([name,args]);return 'recorded';};
 assert.equal((await handleResendCorrespondenceWebhook(await signed(),{},rpc,webhookNow)).status,503);
 assert.equal((await handleResendCorrespondenceWebhook(await signed(raw+' '),env,rpc,webhookNow)).status,401);
 assert.equal((await handleResendCorrespondenceWebhook(await signed('x'.repeat(65537)),env,rpc,webhookNow)).status,413);
 assert.equal(await handleResendCorrespondenceWebhook(new Request('https://other.example.test/v1/webhooks/resend-correspondence'),env,rpc,webhookNow),null);
 assert.equal((await handleResendCorrespondenceWebhook(new Request(url),env,rpc,webhookNow)).status,405);
 assert.equal(calls.length,0);
 assert.equal((await handleResendCorrespondenceWebhook(await signed(),env,rpc,webhookNow)).status,200);
 assert.equal(calls[0][0],'service_record_resend_delivery_event');
 assert.equal(calls[0][1].p_provider_message_id,resendTestId);
 assert(!JSON.stringify(calls).includes('Do not retain'));
 for(const result of ['duplicate','ignored','retry','bad']){
  const response=await handleResendCorrespondenceWebhook(await signed(),env,async()=>result,webhookNow);
  assert.equal(response.status,['duplicate','ignored'].includes(result)?200:503);
 }
 assert.equal((await handleResendCorrespondenceWebhook(await signed(),env,async()=>{throw Error('offline');},webhookNow)).status,503);
});

console.log(`Resend correspondence tests passed: ${passes}`);
