import test from 'node:test';
import assert from 'node:assert/strict';
import {createGmailInboundStore,runScheduledGmailInboundCapture} from './gmail-inbound-store.js';
const artist='a1111111-1111-4111-8111-111111111111';
const binding='b1111111-1111-4111-8111-111111111111';
const scope={artist_id:artist,integration_key:'google_gmail_synthetic',mailbox_email:'studio@example.test'};
const env={VISHAR_ENVIRONMENT:'production',GMAIL_READ_ENABLED:'true',GMAIL_INBOUND_CAPTURE_ENABLED:'true'};
const now=Date.parse('2026-01-01T00:00:00Z');
function setup(overrides={}){
 const calls=[];
 const args={env,mailbox:{artist_id:artist,integration_key:scope.integration_key,external_account_label:scope.mailbox_email},
   stored:scope,profile:{emailAddress:scope.mailbox_email},accessToken:'synthetic-token',remaining:3,now,
   rpc:async(name,p)=>{calls.push([name,p]);return name==='service_claim_muse_gmail_page'?
    {state:'claimed',...scope,binding_id:binding,revision:'0',lease_epoch:'1',lease_until:'2026-01-01T00:01:00Z',checkpoint:{start:'100',page:null}}:'committed';},
   fetchImpl:async(url,init)=>{calls.push(['read',new URL(url).origin,init.method]);return new Response(JSON.stringify({historyId:'200',history:[{id:'150',messagesAdded:[{message:{id:'msg1',threadId:'thr1'}}]}]}));},
   ...overrides};
 return {args,calls};
}
test('all opt-in gates required, no RPC or provider call by default',async()=>{
 for(const e of [{}, {...env,GMAIL_INBOUND_CAPTURE_ENABLED:undefined},{...env,VISHAR_ENVIRONMENT:'staging'},{...env,GMAIL_READ_ENABLED:'false'},{...env,GMAIL_INBOUND_CAPTURE_ENABLED:true}]){
  const {args,calls}=setup({env:e});assert.deepEqual(await runScheduledGmailInboundCapture(args),{state:'disabled'});assert.deepEqual(calls,[]);
 }
});
test('existing budget preserved',async()=>{
 const {args,calls}=setup({remaining:2});
 assert.deepEqual(await runScheduledGmailInboundCapture(args),{state:'review_required',reason:'budget_deferred'});assert.deepEqual(calls,[]);
});
test('real Worker calls fixed RPCs and exact scoped fields, no token in RPC',async()=>{
 const {args,calls}=setup();
 assert.deepEqual(await runScheduledGmailInboundCapture(args),{state:'committed',more:false,candidate_count:1});
 assert.deepEqual(calls,[['service_claim_muse_gmail_page',{p_artist:artist,p_integration_key:scope.integration_key,p_mailbox_email:scope.mailbox_email}],
 ['read','https://gmail.googleapis.com','GET'],['service_finish_muse_gmail_page',{p_binding:binding,p_revision:'0',p_epoch:'1',p_cursor:'100',p_page:null,p_next_cursor:'200',p_next_page:null,p_refs:[{message_id:'msg1',thread_id:'thr1'}]}]]);
});
test('missing DB RPC or denied claim is review, not empty',async()=>{
 const {args,calls}=setup({rpc:async()=>{throw new Error('private diagnostic');}});
 assert.deepEqual(await runScheduledGmailInboundCapture(args),{state:'review_required',reason:'claim_unavailable'});assert.deepEqual(calls,[]);
});
test('gap uses the fenced RPC without advancing cursor',async()=>{
 const calls=[];const store=createGmailInboundStore(async(name,p)=>{calls.push([name,p]);return 'recorded';});
 assert.equal(await store.reportGap({binding_id:binding,revision:'3',lease_epoch:'4',expected:{start:'200',page:'next'},reason:'history_expired'}),'recorded');
 assert.deepEqual(calls,[['service_record_muse_gmail_gap',{p_binding:binding,p_revision:'3',p_epoch:'4',p_cursor:'200',p_page:'next'}]]);
});
