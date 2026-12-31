import assert from 'node:assert/strict';
import {enablePushFromGesture} from '../admin/src/lib/web-push/device-opt-in.mjs';
import {handleWebPush} from '../workers/routes/crm-web-push.mjs';
const [profile,artist,session,newSession,version]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
const owner={actorProfileId:profile,artistId:artist,sessionId:session};
const publicKey=new Uint8Array(65);publicKey[0]=4;
let live=true,local=0,remote=0;
const reg={pushManager:{getSubscription:async()=>null,subscribe:async()=>{local++;return {toJSON:()=>({endpoint:'https://web.push.apple.com/synthetic-endpoint-123456'})}}}};
const permission={requestPermission:async()=>{live=false;return 'granted'}};
const api={subscribe:async()=>{remote++;return {accepted:true}}};
assert.equal((await enablePushFromGesture(reg,permission,publicKey,api,{pilotAllowed:true,isGesture:()=>true,owner,isCurrent:()=>live})).state,'stale_session_no_retry');
assert.equal(local,0);assert.equal(remote,0);
live=true;
const changed={pushManager:{getSubscription:async()=>null,subscribe:async()=>{local++;live=false;return {toJSON:()=>({endpoint:'https://web.push.apple.com/synthetic-endpoint-123456'})}}}};
assert.equal((await enablePushFromGesture(changed,{requestPermission:async()=> 'granted'},publicKey,api,{pilotAllowed:true,isGesture:()=>true,owner,isCurrent:()=>live})).state,'stale_session_no_retry');
assert.equal(local,1);assert.equal(remote,0);
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const claims={sub:profile,session_id:newSession,role:'authenticated',aal:'aal2',exp:Math.floor(Date.now()/1000)+60};
const token=encode({alg:'ES256'})+'.'+encode(claims)+'.synthetic-signature';
const env={CRM_WEB_PUSH_CONTROL_ENABLED:'true',SUPABASE_URL:'https://synthetic.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_synthetic',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',CRM_WEB_PUSH_KEY_VERSION:version,PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:true})}};
let registerRpc=0;
const fetchImpl=async(url,opts)=>{
 if(url.endsWith('/auth/v1/user'))return Response.json({id:profile,role:'authenticated',is_anonymous:false});
 if(url.endsWith('/service_web_push_context')){assert.equal(JSON.parse(opts.body).p_session,newSession);return Response.json({actorProfileId:profile,artistId:artist,keyVersion:version,eligible:true})}
 if(url.endsWith('/service_web_push_register'))registerRpc++;
 throw Error('unexpected RPC');
};
for(const expected of [owner,{...owner,sessionId:newSession,actorProfileId:newSession},{...owner,sessionId:newSession,artistId:newSession}]){
 const request=new Request('https://api.vishartattoo.com/crm/web-push',{method:'POST',headers:{Origin:'https://crm.vishartattoo.com',Authorization:'Bearer '+token,'CF-Connecting-IP':'192.0.2.1','Content-Type':'application/json'},body:JSON.stringify({action:'register',expected,subscription:{}})});
 assert.equal((await handleWebPush(request,env,{fetchImpl})).status,409);
}
assert.equal(registerRpc,0);
console.log('PASS stale permission/subscription and same-profile new-session/foreign-owner/artist intent rejected before registration RPC');
