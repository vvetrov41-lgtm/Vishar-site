import test from 'node:test';
import assert from 'node:assert/strict';
import {__testing as worker} from '../gmail-production.js';
import {GMAIL_READ_SCOPE,GMAIL_SEND_SCOPE,loadRefreshToken,storeRefreshToken} from './google-gmail.js';
import {gmailProviderSubjectDigest} from './gmail-inbound-enrollment.js';

// All endpoints are intercepted by the fixture. No live provider or database.
const scope='openid email '+GMAIL_READ_SCOPE+' '+GMAIL_SEND_SCOPE;
function kv(){
 const values=new Map();
 return {values,get:async k=>values.get(k)??null,put:async(k,v)=>{values.set(k,v);},delete:async k=>{values.delete(k);}};
}
function envFixture(){
 return {GMAIL_OAUTH_ENABLED:'true',GMAIL_VLADIMIR_ENABLED:'true',GMAIL_KRISTINA_ENABLED:'true',
  GOOGLE_OAUTH_CLIENT_ID:'synthetic-client-id',GOOGLE_OAUTH_CLIENT_SECRET:'synthetic-only',
  GMAIL_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64url'),
  GMAIL_OAUTH_STATE:kv(),GMAIL_OAUTH_TOKENS:kv(),
  SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',
  SUPABASE_SECRET_KEY:['sb','secret','synthetic-fixture'].join('_'),
  SUPABASE_PUBLISHABLE_KEY:['sb','publishable','synthetic-fixture'].join('_')};
}
async function fixture({env=envFixture(),artist='vladimir',sub='subject-one',verified=true,grant=scope,profileOverride={},identityOverride={}}={}){
 const start=await worker.startOAuth(new URL('https://gmail.vishartattoo.com/oauth/google/start/'+artist),env);
 assert.equal(start.status,302);
 const auth=new URL(start.headers.get('location'));
 const state=auth.searchParams.get('state'),mail=auth.searchParams.get('login_hint');
 const config=worker.artistConfig(artist,env);
 const calls=[];
 const fetchImpl=async(url,init)=>{
  const u=new URL(url);calls.push(u.hostname+u.pathname);
  assert.equal(init.redirect,'manual');
  if(u.hostname==='oauth2.googleapis.com'&&u.pathname==='/token')return Response.json({
    access_token:'synthetic-access',refresh_token:'synthetic-refresh-'+sub,scope:grant});
  if(u.hostname==='gmail.googleapis.com'&&u.pathname==='/gmail/v1/users/me/profile')return Response.json({
    emailAddress:mail,historyId:'12345',...profileOverride});
  if(u.hostname==='openidconnect.googleapis.com'&&u.pathname==='/v1/userinfo')return Response.json({
    sub,email:mail,email_verified:verified,...identityOverride});
  if(u.hostname==='abcdefghijklmnopqrst.supabase.co'&&u.pathname==='/rest/v1/rpc/service_set_gmail_integration'){
    const data=JSON.parse(init.body);
    assert.equal(data.p_artist_id,config.artistId);
    assert.equal(data.p_mailbox_email,mail);
    assert.equal(data.p_integration_key,config.integrationKey);
    assert.deepEqual(data.p_scopes,scope.split(' '));
    assert(!Object.hasOwn(data,'provider_subject_digest'));
    return Response.json(true);
  }
  throw new Error('unexpected fixture route');
 };
 return {env,calls,config,mail,callback:()=>worker.oauthCallback(
  new URL('https://gmail.vishartattoo.com/oauth/google/callback?state='+state+'&code=synthetic-code'),env,fetchImpl)};
}
const rpcCount=f=>f.calls.filter(x=>x.includes('/rest/v1/rpc/')).length;

test('verified subject is retained only inside the encrypted OAuth record',async()=>{
 const f=await fixture();assert.equal((await f.callback()).status,200);assert.equal(rpcCount(f),1);
 const record=await loadRefreshToken(f.env,f.config.artistId);
 assert.equal(record.provider_subject_digest,await gmailProviderSubjectDigest('subject-one'));
 assert(!Object.hasOwn(record,'provider_subject'));assert(!Object.hasOwn(record,'history_anchor'));
 assert.equal(f.env.GMAIL_OAUTH_TOKENS.values.size,1);
 const second=await fixture({env:f.env});assert.equal((await second.callback()).status,200);assert.equal(rpcCount(second),1);
});
test('same address but different stable subject does not replace an established connection',async()=>{
 const f=await fixture();assert.equal((await f.callback()).status,200);
 const before=[...f.env.GMAIL_OAUTH_TOKENS.values.entries()];
 const changed=await fixture({env:f.env,sub:'subject-two'});
 assert.equal((await changed.callback()).status,409);assert.equal(rpcCount(changed),0);
 assert.deepEqual([...f.env.GMAIL_OAUTH_TOKENS.values.entries()],before);
});
test('unverified identity, missing identity scope and invalid anchor leave existing connection unchanged',async()=>{
 const f=await fixture();assert.equal((await f.callback()).status,200);
 const before=[...f.env.GMAIL_OAUTH_TOKENS.values.entries()];
 for(const options of [{verified:false},{grant:GMAIL_READ_SCOPE+' '+GMAIL_SEND_SCOPE},{profileOverride:{historyId:123}},{identityOverride:{email:'wrong@example.test'}}]){
  const denied=await fixture({env:f.env,...options});
  assert.equal((await denied.callback()).status,403);assert.equal(rpcCount(denied),0);
  assert.deepEqual([...f.env.GMAIL_OAUTH_TOKENS.values.entries()],before);
 }
});
test('legacy envelope is compatible, but a malformed established digest is not silently replaced',async()=>{
 const f=await fixture();
 const prior={artist_id:f.config.artistId,integration_key:f.config.integrationKey,mailbox_email:f.mail,refresh_token:'synthetic-old-value',scope};
 await storeRefreshToken(f.env,prior);assert.equal((await f.callback()).status,200);
 await storeRefreshToken(f.env,{...prior,provider_subject_digest:'invalid'});
 const before=[...f.env.GMAIL_OAUTH_TOKENS.values.entries()];
 const denied=await fixture({env:f.env});
 assert.equal((await denied.callback()).status,400);assert.equal(rpcCount(denied),0);
 assert.deepEqual([...f.env.GMAIL_OAUTH_TOKENS.values.entries()],before);
});
test('independent artist connections never compare against or overwrite one another',async()=>{
 const first=await fixture();assert.equal((await first.callback()).status,200);
 const original=await loadRefreshToken(first.env,first.config.artistId);
 const second=await fixture({env:first.env,artist:'kristina',sub:'subject-two'});
 assert.equal((await second.callback()).status,200);
 assert.deepEqual(await loadRefreshToken(first.env,first.config.artistId),original);
 assert.equal((await loadRefreshToken(first.env,second.config.artistId)).provider_subject_digest,await gmailProviderSubjectDigest('subject-two'));
});
