// #1629: direct Gmail provider boundary, mocked network only.
// Run standalone or from the existing Gmail production test workflow.
import assert from 'node:assert/strict';
import { GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, storeRefreshToken } from '../workers/lib/google-gmail.js';
import { __testing as worker } from '../workers/gmail-production.js';

const job = {
  outbox_id:'f1111111-1111-4111-8111-111111111111',
  email_message_id:'f2222222-2222-4222-8222-222222222222',
  artist_id:'a1111111-1111-4111-8111-111111111111',
  client_id:'f3333333-3333-4333-8333-333333333333', enquiry_id:null,
  integration_key:'google_gmail_vladimir', mailbox_email:'vvetrov41@gmail.com',
  to_email:'local-client@example.test', subject:'Your tattoo session is booked',
  body:'No deposit was recorded when this booking was confirmed.',job_valid:true,
};
function kv(){const m=new Map();return {async get(k){return m.get(k)??null;},async put(k,v){m.set(k,v);},async delete(k){m.delete(k);}};}
async function scenario(mode){
 const env={GMAIL_OAUTH_ENABLED:'true',GMAIL_VLADIMIR_ENABLED:'true',GMAIL_KRISTINA_ENABLED:'false',
 GOOGLE_OAUTH_CLIENT_ID:'client-id-1234567890',GOOGLE_OAUTH_CLIENT_SECRET:'x'.repeat(40),
 GMAIL_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64url'),GMAIL_OAUTH_STATE:kv(),GMAIL_OAUTH_TOKENS:kv()};
 await storeRefreshToken(env,{artist_id:job.artist_id,integration_key:job.integration_key,mailbox_email:job.mailbox_email,
 refresh_token:'synthetic-refresh-'+ 'x'.repeat(40),scope:GMAIL_READ_SCOPE+' '+GMAIL_SEND_SCOPE});
 const bookingEpoch=1; let epoch=bookingEpoch,posts=0,resolves=0;const acks=[];
 const db={async backendRpc(name,args){
  if(name==='service_resolve_gmail_outbox_target'){
   resolves++;assert.deepEqual(args,{p_outbox_id:job.outbox_id,p_worker_id:'local-worker'});
   if(resolves>1&&mode==='rpc-failure')throw Error('synthetic resolver outage');
   const target={...job,client_email:job.to_email,delivery_allowed:epoch===bookingEpoch,
    configuration:{booking_card_reply_in_existing_thread:true},
    ...(resolves>1&&mode==='route-change'?{client_email:'other@example.test'}:{}),
    ...(resolves>1&&mode==='identity-change'?{artist_id:'a2222222-2222-4222-8222-222222222222'}:{})};
   if(resolves>1&&mode==='stop-after-final-decision')epoch=0;
   return [target];
  }
  assert.equal(name,'record_email_outbox_result');acks.push(args);return {changed:true};
 }};
 const fetchImpl=async(url,options={})=>{
  url=String(url);
  if(url.includes('oauth2.googleapis.com/token'))return Response.json({access_token:'synthetic-access'});
  if(url.endsWith('/profile'))return Response.json({emailAddress:job.mailbox_email});
  if(url.includes('/threads?'))return Response.json({threads:[]});
  // This is the last provider READ inside sendMessage. Stop after it starts.
  if(url.includes('/messages?')){
   if(['stop','deduplicated'].includes(mode))epoch=0;
   if(mode==='restart'){epoch=0;epoch=2;}
   return Response.json({messages:mode==='deduplicated'?[{id:'existing_sent',threadId:'existing_thread'}]:[]});
  }
  assert.ok(url.endsWith('/messages/send'));assert.equal(options.method,'POST');posts++;
  if(mode==='unknown-after-post'){epoch=0;throw Error('synthetic response lost');}
  if(mode==='accepted-after-post')epoch=0;
  if(mode==='stop-after-final-decision')assert.equal(epoch,0);
  return Response.json({id:'local_sent_1234',threadId:'local_thread_1234'});
 };
 const run=()=>worker.processEmailJob(job,env,db,'local-worker',fetchImpl);
 if(['stop','restart','route-change','identity-change','rpc-failure'].includes(mode)){
  await assert.rejects(run(), /gmail_deposit_email_obsolete|gmail_email_route_changed|gmail_target_scope_invalid|synthetic resolver outage/);
  assert.equal(posts,0);assert.equal(acks.length,0);assert.equal(resolves,2);
 }else if(mode==='unknown-after-post'){
  await assert.rejects(run());assert.equal(posts,1);assert.equal(acks.length,0);assert.equal(resolves,2);
 }else{
  const result=await run();
  assert.equal(result.outcome,mode==='deduplicated'?'deduplicated':'sent');
  assert.equal(posts,mode==='deduplicated'?0:1);
  assert.equal(acks.length,1);assert.equal(acks[0].p_succeeded,true);
  assert.equal(resolves,mode==='deduplicated'?1:2);
 }
 console.log('PASS Gmail booking handoff '+mode);
}
for(const mode of ['stop','restart','route-change','identity-change','rpc-failure','accepted-after-post','unknown-after-post','deduplicated','normal','stop-after-final-decision'])await scenario(mode);
console.log('Direct Gmail handoff 10/10; all provider requests mocked.');

// #1629 follow-up: state-dependent delivery_allowed (deposit, lifecycle, review)
// is re-resolved after the last provider READ and before the POST. Ordinary
// enquiry mail resolves to a constant true and must not pay for a second RPC.
const KINDS = {
  deposit: { enquiry_id: null, configuration: {}, error: 'gmail_deposit_email_obsolete', ack: 'record_email_outbox_result' },
  lifecycle: { enquiry_id: null, configuration: { lifecycle_email: true }, error: 'gmail_lifecycle_email_obsolete', ack: 'record_email_outbox_result' },
  review: { enquiry_id: null, configuration: { review_email: true }, error: 'gmail_email_job_invalid', ack: 'service_record_review_email_sent' },
  ordinary: { enquiry_id: 'e4444444-4444-4444-8444-444444444444', configuration: {}, error: null, ack: 'record_email_outbox_result' },
};
async function kindScenario(kind, mode) {
  const spec = KINDS[kind];
  const kjob = { ...job, enquiry_id: spec.enquiry_id };
  const env={GMAIL_OAUTH_ENABLED:'true',GMAIL_VLADIMIR_ENABLED:'true',GMAIL_KRISTINA_ENABLED:'false',
    GOOGLE_OAUTH_CLIENT_ID:'client-id-1234567890',GOOGLE_OAUTH_CLIENT_SECRET:'x'.repeat(40),
    GMAIL_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64url'),GMAIL_OAUTH_STATE:kv(),GMAIL_OAUTH_TOKENS:kv()};
  await storeRefreshToken(env,{artist_id:kjob.artist_id,integration_key:kjob.integration_key,mailbox_email:kjob.mailbox_email,
    refresh_token:'synthetic-refresh-'+'x'.repeat(40),scope:GMAIL_READ_SCOPE+' '+GMAIL_SEND_SCOPE});
  let allowed=true,posts=0,resolves=0;const acks=[];
  const db={async backendRpc(name,args){
    if(name==='service_resolve_gmail_outbox_target'){
      resolves++;assert.deepEqual(args,{p_outbox_id:kjob.outbox_id,p_worker_id:'local-worker'});
      if(resolves>1&&mode==='rpc-failure')throw Error('synthetic resolver outage');
      return [{...kjob,client_email:kjob.to_email,delivery_allowed:allowed,configuration:spec.configuration,
        ...(resolves>1&&mode==='kind-change'?{configuration:{lifecycle_email:true,review_email:true}}:{})}];
    }
    assert.equal(name,spec.ack);acks.push(args);return {changed:true};
  }};
  const fetchImpl=async(url,options={})=>{
    url=String(url);
    if(url.includes('oauth2.googleapis.com/token'))return Response.json({access_token:'synthetic-access'});
    if(url.endsWith('/profile'))return Response.json({emailAddress:kjob.mailbox_email});
    if(url.includes('/messages?')){ // deterministic RFC822 dedupe lookup: last READ before POST
      if(mode==='flip'||mode==='deduplicated')allowed=false;
      return Response.json({messages:mode==='deduplicated'?[{id:'existing_sent',threadId:'existing_thread'}]:[]});
    }
    assert.ok(url.endsWith('/messages/send'));assert.equal(options.method,'POST');posts++;
    return Response.json({id:'local_sent_1234',threadId:'local_thread_1234'});
  };
  const run=()=>worker.processEmailJob(kjob,env,db,'local-worker',fetchImpl);
  if(['flip','rpc-failure','kind-change'].includes(mode)){
    if(kind==='ordinary'){ // constant-true path: no re-resolve, so nothing can flip it
      assert.equal((await run()).outcome,'sent');assert.equal(posts,1);assert.equal(resolves,1);
    }else{
      const expected=mode==='flip'?spec.error:mode==='kind-change'?'gmail_target_scope_invalid':'synthetic resolver outage';
      await assert.rejects(run(),{message:expected});
      assert.equal(posts,0);assert.equal(acks.length,0);assert.equal(resolves,2);
    }
  }else{
    const result=await run();
    assert.equal(result.outcome,mode==='deduplicated'?'deduplicated':'sent');
    assert.equal(posts,mode==='deduplicated'?0:1);assert.equal(acks.length,1);
    // Deduplicated acks skip the pre-POST resolve; ordinary mail never re-resolves.
    assert.equal(resolves,mode==='deduplicated'||kind==='ordinary'?1:2);
  }
  console.log(`PASS Gmail pre-POST revalidation ${kind} ${mode}`);
}
for(const kind of Object.keys(KINDS))for(const mode of ['normal','flip','deduplicated','rpc-failure','kind-change'])await kindScenario(kind,mode);
console.log('Gmail pre-POST revalidation 20/20; all provider requests mocked.');
