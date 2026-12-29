import assert from 'node:assert/strict';
import {handleWebPush,scheduledWebPush} from '../workers/routes/crm-web-push.mjs';
const [profile,artist,session,version,device,deviceVersion]=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const claims={sub:profile,session_id:session,role:'authenticated',aal:'aal2',exp:Math.floor(Date.now()/1000)+60};
const token=encode({alg:'ES256'})+'.'+encode(claims)+'.synthetic-signature';
const env={CRM_WEB_PUSH_CONTROL_ENABLED:'true',SUPABASE_URL:'https://synthetic.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_synthetic',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',CRM_WEB_PUSH_KEY_VERSION:version,PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:true})}};
const owned={active:true,actorProfileId:profile,artistId:artist,deviceId:device,deviceVersion,endpointSha256:'a'.repeat(64)};
const calls=[];
const fetchImpl=async(url,opts)=>{
 assert.equal(opts.redirect,'manual');
 calls.push(url);
 if(url.endsWith('/auth/v1/user'))return Response.json({id:profile,role:'authenticated',is_anonymous:false});
 const data=JSON.parse(opts.body);
 if(url.endsWith('/service_web_push_context')){assert.deepEqual(data,{p_profile:profile,p_session:session,p_aal:'aal2'});return Response.json({actorProfileId:profile,artistId:artist,keyVersion:version,eligible:false})}
 if(url.endsWith('/service_web_push_device_status'))return Response.json(owned);
 if(url.endsWith('/service_web_push_revoke')){assert.equal(data.p_profile,profile);assert.equal(data.p_artist,artist);assert.equal(data.p_aal,'aal2');return Response.json({revoked:true,...owned})}
 throw Error('unexpected RPC');
};
function req(method,body,auth=token,origin='https://crm.vishartattoo.com'){
 return new Request('https://api.vishartattoo.com/crm/web-push',{method,headers:{Origin:origin,Authorization:'Bearer '+auth,'CF-Connecting-IP':'192.0.2.1',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
}
assert.equal((await handleWebPush(req('GET'),{}, {fetchImpl})).status,404);
assert.equal((await handleWebPush(req('GET',null,token,'https://evil.test'),env,{fetchImpl})).status,403);
assert.equal(calls.length,0);
const result=await handleWebPush(req('GET'),env,{fetchImpl});
assert.equal(result.status,200);assert.equal((await result.json()).device.deviceId,device);
const revoke=await handleWebPush(req('POST',{action:'revoke',device:owned,expected:{actorProfileId:profile,artistId:artist,sessionId:session}}),env,{fetchImpl});assert.equal((await revoke.json()).revoked,true);
const prior=calls.length;
assert.equal((await handleWebPush(req('POST',{action:'revoke',device:{...owned,actorProfileId:'foreign'},expected:{actorProfileId:profile,artistId:artist,sessionId:session}}),env,{fetchImpl})).status,503);
assert.equal(calls.length,prior+2); // Auth + context only
const delegated=encode({alg:'ES256'})+'.'+encode({...claims,client_id:'foreign'})+'.synthetic';
const before=calls.length;assert.equal((await handleWebPush(req('GET',null,delegated),env,{fetchImpl})).status,401);assert.equal(calls.length,before+1);
let redirectCalls=0;
const authRedirect=async(url,opts)=>{redirectCalls++;assert.equal(opts.redirect,'manual');return new Response(null,{status:302,headers:{Location:'https://evil.test/redirect'}})};
assert.equal((await handleWebPush(req('GET'),env,{fetchImpl:authRedirect})).status,401);assert.equal(redirectCalls,1);
const rpcRedirect=async(url,opts)=>{redirectCalls++;assert.equal(opts.redirect,'manual');if(url.endsWith('/auth/v1/user'))return Response.json({id:profile,role:'authenticated',is_anonymous:false});return new Response(null,{status:307,headers:{Location:'https://evil.test/redirect'}})};
redirectCalls=0;assert.equal((await handleWebPush(req('GET'),env,{fetchImpl:rpcRedirect})).status,503);assert.equal(redirectCalls,2);
assert.deepEqual(await scheduledWebPush({}, {fetchImpl}),{state:'off'});
console.log('PASS exact route OFF/origin/verified identity/context/revoke/delegated denial and independent scheduler OFF, synthetic Auth/RPC only');
