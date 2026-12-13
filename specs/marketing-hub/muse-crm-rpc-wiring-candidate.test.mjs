// Offline candidate wiring tests: no worker routes, secrets or network.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createSupabaseClient,createMuseM08SupabaseClient} from '../../workers/lib/supabase.js';
import {resolveMuseAdmissionSnapshot} from './muse-provider-binding/binding.mjs';
import {runMuseCrmTransaction} from './muse-crm-transaction-candidate.mjs';

const env={SUPABASE_URL:'https://synthetic-routing-test.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_SYNTHETIC'};
const receipt=randomUUID();
const bound=Date.parse('2026-10-01T00:00:00Z');
const now=Date.parse('2026-12-09T00:00:00Z');
const clock=()=>now;
const statusResponse=(data,status=200)=>new Response(JSON.stringify(data),
 {status,headers:{'content-type':'application/json'}});
const credential='opaque-synthetic-0000000000000000';
const policy={
  account_ref:'wire',coverage:'all_distribution',definitions:{views:'views-v1'},
  period_start:'2026-11-29',period_end:'2026-12-06',period_end_at:'2026-12-06T00:00:00.000Z',
  source_surface:'instagram_insights',timezone:'Europe/London',
};
const current={
  v:1,batch_id:'muse-batch-'+randomUUID(),account_ref:policy.account_ref,period_start:policy.period_start,
  period_end:policy.period_end,observed_at:policy.period_end_at,coverage:policy.coverage,
  timezone:policy.timezone,source_surface:policy.source_surface,
  observations:[{metric:'views',definition_id:'views-v1',unit:'count',status:'observed',
    value:0,evidence_ref:'sha256:'+'a'.repeat(64),reason:null}],
};
const prior={...current,batch_id:'muse-batch-'+randomUUID(),
  period_start:'2026-11-22',period_end:'2026-11-29',observed_at:'2026-11-29T00:00:00.000Z'};
const principal={authenticated:true,provider:'muse',credentialId:'synthetic-grant'};
const map={provider:'muse',artist_ref:'artist-a',account_ref:'wire',storage_account:'storage',
  provider_account_id:'instagram-stable-id',verified:true};
const snap=resolveMuseAdmissionSnapshot({principal,nowMs:now,
 grants:[{provider:'muse',credentialId:principal.credentialId,enabled:true,revoked:false,authorization:'owner-approved',
   right:'m08:write',notBeforeMs:bound,expiresMs:now+86400000,artistRef:'artist-a',accountRef:'wire',
   providerAccountId:'instagram-stable-id',bindingEpoch:1,policy}],
 accountMappings:[map],ownership:[{...map,active:true,binding_epoch:1,effective_from_ms:bound}]});
assert(snap);
const resolveCurrent=async candidate=>candidate===credential?{credentialId:principal.credentialId,...snap}:null;
const call=(rpc,mode,input,cred=credential)=>runMuseCrmTransaction(
  {mode,input,credential:cred,resolveCurrent,rpc,clock});

function stub(fn){
 const calls=[];
 return {calls,fetch:async(url,request)=>{
   assert.equal(new URL(url).origin,env.SUPABASE_URL);
   assert.equal(request.method,'POST');
   assert.equal(request.headers.apikey,env.SUPABASE_SECRET_KEY);
   assert.equal(request.headers.Authorization,undefined);
   calls.push({path:new URL(url).pathname,body:JSON.parse(request.body)});
   return fn(url,request);
 }};
}
test('default client cannot reach M08 and M08 client cannot reach existing service mutations',async()=>{
 const x=stub(()=>statusResponse({accepted:true}));
 const shared=createSupabaseClient(env,x.fetch);
 const limited=createMuseM08SupabaseClient(env,x.fetch);
 await assert.rejects(shared.rpc('service_muse_m08_admit',{}),{code:'rpc_not_allowed'});
 await assert.rejects(shared.rpc('service_muse_m08_reconcile',{}),{code:'rpc_not_allowed'});
 await assert.rejects(limited.rpc('create_trusted_enquiry_intake',{}),{code:'rpc_not_allowed'});
 await assert.rejects(limited.rpc('service_store_marketing_creative_observations',{}),{code:'rpc_not_allowed'});
 await assert.rejects(limited.rpc('muse_m08_transaction',{}),{code:'rpc_not_allowed'});
 assert.equal(x.calls.length,0);
 await shared.rpc('create_trusted_enquiry_intake',{});
 assert.equal(x.calls.length,1);
});
test('historical input sends no write, explicit reconciliation sends only exact safe RPC',async()=>{
 const x=stub(()=>statusResponse({status:200,receipt_id:receipt}));
 const {rpc}=createMuseM08SupabaseClient(env,x.fetch);
 assert.equal((await call(rpc,'admit',prior)).status,422);
 assert.equal((await call(rpc,'reconcile',prior,'wrong-credential-00000000000000000')).status,401);
 assert.equal(x.calls.length,0);
 assert.deepEqual(await call(rpc,'reconcile',prior),{status:200,body:{receipt_id:receipt}});
 assert.deepEqual(x.calls,[{path:'/rest/v1/rpc/service_muse_m08_reconcile',body:{
  p_credential_id:principal.credentialId,p_expected_binding:snap.provenance,p_batch:prior}}]);
 assert(!JSON.stringify(x.calls).includes(credential));
});
test('current week uses admit RPC with resolved policy and canonical normalized batch',async()=>{
 const x=stub(()=>statusResponse({status:201,receipt_id:receipt}));
 const {rpc}=createMuseM08SupabaseClient(env,x.fetch);
 assert.deepEqual(await call(rpc,'admit',current),{status:201,body:{receipt_id:receipt}});
 assert.deepEqual(x.calls,[{path:'/rest/v1/rpc/service_muse_m08_admit',body:{
  p_credential_id:principal.credentialId,p_expected_binding:snap.provenance,p_batch:current,p_expected_policy:policy}}]);
});
test('unknown result, ambiguous server failure, and auth failure never automatically repeat a POST',async()=>{
 for(const fn of [()=>{throw Error('private-provider-detail')},()=>statusResponse({private:'provider detail'},500),
                   ()=>statusResponse({private:'provider detail'},401),
                   ()=>new Response('bad json',{status:200})]){
  const x=stub(fn);
  const {rpc}=createMuseM08SupabaseClient(env,x.fetch);
  assert.deepEqual(await call(rpc,'admit',current),{status:503,body:{code:'unavailable'}});
  assert.equal(x.calls.length,1);
 }
});
test('default client retains existing secret-auth retry policy',async()=>{
 let n=0;
 const x=stub(()=>++n===1?statusResponse({},401):statusResponse({ok:true}));
 const {rpc}=createSupabaseClient(env,x.fetch);
 assert.deepEqual(await rpc('create_trusted_enquiry_intake',{}),{ok:true});
 assert.equal(x.calls.length,2);
});
