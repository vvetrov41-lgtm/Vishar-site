import assert from 'node:assert/strict';
import {handleMarketingSpendRequest,isMarketingSpendPath} from '../workers/routes/marketing-spend.mjs';
import {ALLOWED_RPCS,READ_ONLY_RPCS,MARKETING_SPEND_RPCS} from '../workers/lib/supabase.js';
import entry from '../workers/tattooai-entry.js';
import {receiveMarketingSpend,MARKETING_SPEND_PATH} from '../workers/lib/marketing-spend-transport.mjs';
const account='act_2128002004809955',secret='s'.repeat(40),now=()=>Date.parse('2026-12-02T10:00:00.000Z');
const identity={account_id:account,currency:'GBP',timezone:'Africa/Cairo'};
const snapshot={version:1,...identity,date_basis:'meta_account_local',since:'2026-12-01',until:'2026-12-02',complete:true,extracted_at:'2026-12-02T09:59:00.000Z',partial_today:true,rows:[{date:'2026-12-01',campaign_id:'3001',adset_id:'2001',ad_id:'1001',spend_minor:1276}]};
const env={MARKETING_SPEND_RECEIVE_ENABLED:'true',MARKETING_SPEND_KEYS:JSON.stringify({[account]:secret})};
const encoder=new TextEncoder(),hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
async function signed({body=JSON.stringify(snapshot),actual=body,ts=String(now()/1000),acct=account,key=secret,path=MARKETING_SPEND_PATH,method='POST',type='application/json'}={}){
 const digest=hex(await crypto.subtle.digest('SHA-256',encoder.encode(body)));
 const k=await crypto.subtle.importKey('raw',encoder.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const signature=hex(await crypto.subtle.sign('HMAC',k,encoder.encode(['vishar-marketing-spend','v1','POST',MARKETING_SPEND_PATH,ts,acct,digest].join('\n'))));
 return new Request('https://crm.example.invalid'+path,{method,body:method==='POST'?actual:undefined,headers:{'content-type':type,'x-vishar-account':acct,'x-vishar-timestamp':ts,'x-vishar-signature':signature}});
}
let writes=0;const deps={now,resolveIdentity:async()=>identity,store:async s=>{writes++;assert.deepEqual(s,snapshot);return 'applied';}};
let r=await receiveMarketingSpend(await signed(),env,deps);
assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'applied',account_id:account,extracted_at:snapshot.extracted_at});
for(const options of [{actual:JSON.stringify({...snapshot,rows:[]})},{key:'x'.repeat(40)},{acct:'act_899170029105750'},{ts:String(now()/1000-301)},{path:MARKETING_SPEND_PATH+'?x=1'},{method:'GET'},{type:'text/plain'},{body:'x'.repeat(1048577)}]){
 r=await receiveMarketingSpend(await signed(options),env,deps);assert.equal(r.status,404);
}
assert.equal((await receiveMarketingSpend(await signed(),{},deps)).status,404);
assert.equal((await receiveMarketingSpend(await signed(),env,{...deps,resolveIdentity:async()=>null})).status,404);
assert.equal((await receiveMarketingSpend(await signed({body:JSON.stringify({...snapshot,complete:false})}),env,deps)).status,400);
assert.equal(writes,1);
assert.equal((await receiveMarketingSpend(await signed(),env,{...deps,store:async()=> 'stale'})).status,409);
assert.equal((await receiveMarketingSpend(await signed(),env,{...deps,store:async()=> 'duplicate'})).status,200);
assert.equal((await receiveMarketingSpend(await signed(),env,{...deps,store:async()=>{throw Error('db');}})).status,503);
console.log('Marketing spend transport: signature, scope, limits and receipt checks passed');

const backendCalls=[];
const backendEnv={...env,SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'legacy-test-key'};
const fetchImpl=async(url,init)=>{
 const name=String(url).split('/').at(-1);backendCalls.push({name,args:JSON.parse(init.body)});
 if(name==='service_marketing_spend_identity')return Response.json(identity);
 if(name==='service_store_marketing_spend_snapshot')return Response.json('applied');
 throw Error('unexpected RPC');
};
for(const name of ['service_marketing_spend_identity','service_store_marketing_spend_snapshot']){
 assert.ok(MARKETING_SPEND_RPCS.has(name));assert.ok(!ALLOWED_RPCS.has(name));assert.ok(!READ_ONLY_RPCS.has(name));
}
assert.ok(isMarketingSpendPath(await signed()));
assert.ok(!isMarketingSpendPath(await signed({path:MARKETING_SPEND_PATH+'/other'})));
r=await handleMarketingSpendRequest(await signed({key:'x'.repeat(40)}),backendEnv,{now,fetchImpl});
assert.equal(r.status,404);assert.equal(backendCalls.length,0);
r=await handleMarketingSpendRequest(await signed(),backendEnv,{now,fetchImpl});
assert.equal(r.status,200);assert.equal(r.headers.get('access-control-allow-origin'),null);
assert.deepEqual(backendCalls,[{name:'service_marketing_spend_identity',args:{p_account_id:account}},{name:'service_store_marketing_spend_snapshot',args:{p_snapshot:snapshot}}]);
r=await entry.fetch(await signed(),{},{});
assert.equal(r.status,404);assert.equal(r.headers.get('access-control-allow-origin'),null);
console.log('Marketing spend route: exact RPC and disabled entrypoint verified');
