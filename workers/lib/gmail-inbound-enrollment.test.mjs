import test from 'node:test';
import assert from 'node:assert/strict';
import {proveGmailEnrollmentIdentity as prove} from './gmail-inbound-enrollment.js';
const artist='a1111111-1111-4111-8111-111111111111',key='google_gmail_synthetic',mail='studio@example.test';
const mailbox={artist_id:artist,integration_key:key,external_account_label:mail};
const stored={artist_id:artist,integration_key:key,mailbox_email:mail,scope:'openid email https://www.googleapis.com/auth/gmail.readonly'};
const identity={sub:'synthetic-google-subject',email:mail,email_verified:true};
const profile={emailAddress:mail,historyId:'90071992547409931'};
function fixture(i=identity,p=profile,overrides={}){
 const calls=[];
 return {calls,args:{mailbox,stored,accessToken:'synthetic-token',fetchImpl:async(url,init)=>{
   calls.push(url);assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');assert.ok(init.signal instanceof AbortSignal);
   assert.equal(init.headers.authorization,'Bearer synthetic-token');
   return Response.json(calls.length===1?i:p);
 },...overrides}};
}
test('fixed provider endpoints, verified subject and lossless frozen anchor',async()=>{
 const {args,calls}=fixture();
 assert.deepEqual(await prove(args),{state:'identity_verified',provider_subject:identity.sub,history_anchor:profile.historyId,artist_id:artist,integration_key:key,mailbox_email:mail});
 assert.deepEqual(calls,['https://openidconnect.googleapis.com/v1/userinfo','https://gmail.googleapis.com/gmail/v1/users/me/profile']);
});
test('same address with changed subject cannot reuse existing account',async()=>{
 const {args,calls}=fixture(identity,profile,{expectedSubject:'different-account'});
 assert.deepEqual(await prove(args),{state:'review_required',reason:'provider_account_changed'});assert.equal(calls.length,1);
});
test('missing/false identity, wrong address, numeric anchor remain blocked',async()=>{
 for(const i of [{...identity,sub:undefined},{...identity,email_verified:false},{...identity,email_verified:'true'},{...identity,email:'other@example.test'}]){
  const {args,calls}=fixture(i);assert.equal((await prove(args)).reason,'provider_identity_unverified');assert.equal(calls.length,1);
 }
 for(const p of [{...profile,historyId:123},{...profile,historyId:'0'},{...profile,emailAddress:'other@example.test'}]){
  assert.equal((await prove(fixture(identity,p).args)).reason,'profile_anchor_unverified');
 }
});
test('no provider read on wrong artist/key or missing previously granted identity scope',async()=>{
 for(const s of [{...stored,artist_id:'different'},{...stored,integration_key:'other'},{...stored,scope:'email'}]){
  const {args,calls}=fixture(identity,profile,{stored:s});assert.equal((await prove(args)).state,'review_required');assert.equal(calls.length,0);
 }
});
test('provider refusal, redirect, malformed and overlarge response fail closed',async()=>{
 for(const f of [async()=>new Response('private',{status:403}),async()=>new Response(null,{status:302}),async()=>new Response('{'),async()=>new Response('x'.repeat(16385))]){
  assert.deepEqual(await prove(fixture(identity,profile,{fetchImpl:f}).args),{state:'review_required',reason:'identity_unavailable'});
 }
});

test('canonical Google email scope is equivalent to shorthand; no scope expansion',async()=>{
 const {args,calls}=fixture(identity,profile,{stored:{...stored,scope:'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly'}});
 assert.equal((await prove(args)).state,'identity_verified');assert.equal(calls.length,2);
 const denied=fixture(identity,profile,{stored:{...stored,scope:'openid https://www.googleapis.com/auth/gmail.readonly'}});
 assert.equal((await prove(denied.args)).reason,'identity_scope_unverified');assert.equal(denied.calls.length,0);
});

test('stable subject digest matches canonical PostgreSQL domain separation',async()=>{
 const {gmailProviderSubjectDigest}=await import('./gmail-inbound-enrollment.js');
 const {createHash}=await import('node:crypto');
 const d=await gmailProviderSubjectDigest('synthetic-google-subject');
 assert.equal(d,createHash('sha256').update('google:synthetic-google-subject').digest('hex'));
 assert.notEqual(d,await gmailProviderSubjectDigest('another-synthetic-subject'));
 await assert.rejects(gmailProviderSubjectDigest('bad\nsubject'),/gmail_subject_invalid/);
});
