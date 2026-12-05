import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {receiveCreativeObservation as receive, CREATIVE_OBSERVATION_PATH as path, CREATIVE_OBSERVATION_PURPOSE as purpose} from '../workers/lib/marketing-creative-observation-transport.mjs';
globalThis.crypto??=webcrypto;
const now=Date.parse('2026-12-04T17:00:00.000Z'),account='act_101',epoch='2026-12-01T00:00:00.123456Z';
const key='synthetic-observation-test-key-only-123456';
const env={MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'true',MARKETING_CREATIVE_OBSERVATION_KEYS:JSON.stringify({[account]:key})};
const artist='00000000-0000-4000-8000-000000000001';
const identity={account_id:account,timezone:'UTC',verified_at:epoch,artist_id:artist};
const snapshot={version:1,account_id:account,timezone:'UTC',ad_id:'201',since:Math.floor(now/1000)-3600,until:Math.floor(now/1000)-60,observed_at:new Date(now).toISOString(),history_complete:false,meta:{pages:1,events:1,other_events:0,terminal_page:true,changes:[{type:'update_ad_creative',at:new Date(now-120000).toISOString(),creative_candidates:{detail:'unrecognized'}}]},operation_readbacks:{status:'unavailable',observations:[],history_complete:false}};
const enc=new TextEncoder(),hex=b=>Buffer.from(b).toString('hex');
async function request({body=JSON.stringify(snapshot),signedBody=body,accountId=account,epochHeader=epoch,signedEpoch=epochHeader,timestamp=String(now/1000),secret=key,domain=purpose,urlPath=path,method='POST',contentType='application/json',extra={}}={}){
 const digest=hex(await crypto.subtle.digest('SHA-256',enc.encode(signedBody)));
 const k=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const signature=hex(await crypto.subtle.sign('HMAC',k,enc.encode([domain,'v1','POST',path,timestamp,accountId,signedEpoch,digest].join('\n'))));
 return new Request('https://example.invalid'+urlPath,{method,headers:{'content-type':contentType,'x-vishar-account':accountId,'x-vishar-timestamp':timestamp,'x-vishar-verified-at':epochHeader,'x-vishar-signature':signature,...extra},...(method==='POST'?{body}:{})});
}
let resolves=0,stores=0;
const deps={now:()=>now,resolveIdentity:async a=>{resolves++;assert.equal(a,account);return identity;},store:async(f,a,e,owner)=>{assert.equal(owner,artist);stores++;assert.equal(a,account);assert.equal(e,epoch);assert.equal(f.facts.length,1);assert.equal(f.history_complete,false);assert.equal(f.facts[0].detail,'unrecognized');assert.ok(!Object.hasOwn(f,'spend_minor'));return 'accepted';}};
const good=await receive(await request(),env,deps);
assert.equal(good.status,200);assert.deepEqual(await good.json(),{status:'accepted',history_complete:false,account_id:account,verified_at:epoch,payload_sha256:hex(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(snapshot))))});
assert.equal(stores,1);
for(const patch of [{domain:'vishar-marketing-spend'},{secret:'wrong-secret-only-for-this-test-123456'},{signedBody:'{}'},{epochHeader:'2026-12-02T00:00:00.123456Z',signedEpoch:epoch},{timestamp:String(now/1000-301)},{accountId:'act_102'},{urlPath:path+'?x=1'},{method:'GET'},{contentType:'text/plain'},{body:'x'.repeat(131073)},{extra:{'content-length':'131073'}}]){
 const before=resolves;assert.equal((await receive(await request(patch),env,deps)).status,404);assert.equal(resolves,before);
}
for(const disabled of [{...env,MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'false'},{MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'true',MARKETING_SPEND_KEYS:JSON.stringify({[account]:key})}]){
 const before=resolves;assert.equal((await receive(await request(),disabled,deps)).status,404);assert.equal(resolves,before);
}
assert.equal((await receive(await request(),env,{...deps,resolveIdentity:async()=>({...identity,verified_at:'2026-12-02T00:00:00.123456Z'})})).status,404);
assert.equal((await receive(await request(),env,{...deps,resolveIdentity:async()=>({...identity,artist_id:undefined})})).status,404);
assert.equal((await receive(await request({body:JSON.stringify({...snapshot,account_id:'act_102'})}),env,deps)).status,400);
assert.equal((await receive(await request({body:JSON.stringify({...snapshot,spend_minor:123})}),env,deps)).status,400);
assert.equal((await receive(await request(),env,{...deps,resolveIdentity:async()=>{throw Error('private detail');}})).status,503);
const failure=await receive(await request(),env,{...deps,store:async()=>{throw Error('private detail');}});
assert.equal(failure.status,503);assert.deepEqual(await failure.json(),{error:'storage_unavailable'});
assert.equal(stores,1);
console.log('Creative observation transport: signed scope, epoch, payload, limits and denial passed');

// Real route adapter: bind the signing secret to a trusted owner and epoch,
// deny before database access, require a limiter, use only fixed RPC names.
const {handleCreativeObservationRequest:handle}=await import('../workers/routes/marketing-creative-observations.mjs');
let rpcCalls=[],limits=0;
const boundEnv={MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'true',
 MARKETING_CREATIVE_OBSERVATION_BINDINGS:JSON.stringify({[account]:{key,artist_id:artist,verified_at:epoch}}),
 PUBLIC_WRITE_RATE_LIMIT:{limit:async({key:k})=>{assert.equal(k,'creative-observation:'+account);limits++;return {success:true};}}};
const adapter={now:()=>now,dbFactory:()=>({rpc:async(name,args)=>{
 rpcCalls.push([name,args]);
 if(name==='service_marketing_creative_observation_identity')return {account_id:account,timezone:'UTC',verified_at:epoch};
 if(name==='service_store_marketing_creative_observations')return 'accepted';
 throw Error('unexpected RPC');
}})};
assert.equal((await handle(await request(),boundEnv,adapter)).status,200);
assert.deepEqual(rpcCalls.map(x=>x[0]),['service_marketing_creative_observation_identity','service_store_marketing_creative_observations']);
assert.equal(rpcCalls[0][1].p_expected_artist_id,artist);
assert.equal(rpcCalls[1][1].p_expected_artist_id,artist);
assert.equal(rpcCalls[1][1].p_expected_verified_at,epoch);
assert.equal(limits,1);
for(const [e,patch] of [[{...boundEnv,MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED:'false'},{}],
 [{...env,PUBLIC_WRITE_RATE_LIMIT:boundEnv.PUBLIC_WRITE_RATE_LIMIT},{}],
 [boundEnv,{epochHeader:'2026-12-02T00:00:00.123456Z'}],[boundEnv,{secret:'incorrect-test-key-1234567890123456'}]]){
 const before=rpcCalls.length;assert.equal((await handle(await request(patch),e,adapter)).status,404);assert.equal(rpcCalls.length,before);
}
for(const e of [{...boundEnv,PUBLIC_WRITE_RATE_LIMIT:undefined},{...boundEnv,PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:false})}}]){
 const before=rpcCalls.length;assert.equal((await handle(await request(),e,adapter)).status,503);assert.equal(rpcCalls.length,before);
}
console.log('Creative observation runtime route: key/artist/epoch binding and fail-closed limiter passed');
