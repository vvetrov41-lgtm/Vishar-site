// Authorization-only probe. Optional fixed transient tail handshake while dormant.
// No log processing, Worker invocation, deployment, config or data writes.
import { pathToFileURL } from 'node:url';
const ROOT='https://api.cloudflare.com/client/v4';
const ACCOUNT='787a19ac4890ba7a114d44cabf085588';
const BRANCH='refs/heads/agent/platform-telegram-self-service';
const REPO='vvetrov41-lgtm/Vishar-site';
const HEX=/^[a-f0-9]{32}$/;
const SHA=/^[a-f0-9]{40}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TARGETS=[
  ['vishar-telegram-drain-production',['settings','secrets','schedules','subdomain']],
  ['vishar-meta-analytics',['settings','versions']],
  ['tattooai',['settings','versions']],
];
const check=(ok,code)=>{if(!ok)throw Error(code);};
export function verifyContext(env){
  check(env.GITHUB_REPOSITORY===REPO&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&
    env.GITHUB_REF===BRANCH&&env.GITHUB_ACTOR==='vvetrov41-lgtm'&&
    env.GITHUB_TRIGGERING_ACTOR==='vvetrov41-lgtm'&&env.GITHUB_RUN_ATTEMPT==='1'&&
    SHA.test(env.APPROVED_SHA||'')&&env.GITHUB_SHA===env.APPROVED_SHA,'context_rejected');
}
export async function verifyAuthorization({token,expectedId,fetchImpl=fetch,now=Date.now()}){
  check(typeof token==='string'&&token.length>0&&token===token.trim()&&HEX.test(expectedId||''),'credential_missing_or_invalid');
  let count=0;
  async function get(path){
    let response;
    try {
      response=await fetchImpl(ROOT+path,{method:'GET',redirect:'error',
        headers:{Authorization:'Bearer '+token,Accept:'application/json'},
        signal:AbortSignal.timeout(10000)});
    } catch {throw Error('metadata_network_failure');}
    check(response?.ok===true,'metadata_http_failure');
    let body;
    try{body=await response.json();}catch{throw Error('metadata_invalid_response');}
    check(body?.success===true&&body.result!==null&&typeof body.result==='object','metadata_invalid_response');
    count++;
    return body.result;
  }
  const identity=await get('/user/tokens/verify');
  check(identity.status==='active'&&identity.id===expectedId,'token_identity_mismatch');
  const expiry=Date.parse(identity.expires_on||'');
  check(Number.isFinite(expiry)&&expiry>now&&expiry-now<=8*86400000,'token_expiry_invalid');
  if(identity.not_before!==undefined){
    const start=Date.parse(identity.not_before);
    check(Number.isFinite(start)&&start<=now,'token_not_yet_valid');
  }
  for(const [name,resources] of TARGETS){
    const root='/accounts/'+ACCOUNT+'/workers/scripts/'+name+'/';
    const deployments=await get(root+'deployments');
    const versions=(Array.isArray(deployments)?deployments:deployments.deployments)?.[0]?.versions;
    check(Array.isArray(versions)&&versions.length===1&&versions[0].percentage===100&&
      typeof versions[0].version_id==='string'&&UUID.test(versions[0].version_id),'active_version_unavailable');
    const version=versions[0].version_id;
    for(const resource of resources)await get(root+resource);
    const metadata=await get(root+'versions/'+version);
    check(metadata.id===version,'version_identity_mismatch');
  }
  // Only a fixed aggregate, never any token, response body, ID or binding.
  return {status:'metadata_authorized',requests:count,tail_tested:false};
}
// Authenticate with metadata first. The only non-GET operations here create
// and delete ONE transient subscription; no script/settings/secret changes.
// API filter and trace-v1 protocol match the pinned Wrangler implementation.
const scheduler='/accounts/'+ACCOUNT+'/workers/scripts/vishar-telegram-drain-production/';
const fixedEvent='creative_observation_pilot_v1';
// Mirror the pinned Wrangler trace-v1 transport: use the lockfile-resolved
// ws implementation and send its initial debug=false control frame. Do
// not wait for a peer close acknowledgement; always terminate the socket.
export async function handshakeWithoutLogs(url,{WebSocketImpl,timeoutMs=8000}={}){
 const Socket=WebSocketImpl??(await import('ws')).default;
 return new Promise((resolve,reject)=>{
  let socket,finished=false,timer;
  const done=ok=>{
   if(finished)return;
   finished=true;clearTimeout(timer);
   try{socket?.terminate();}catch{ok=false;}
   if(ok)resolve();else reject(Error('tail_handshake_failed'));
  };
  try{
   socket=new Socket(url,'trace-v1',{handshakeTimeout:timeoutMs,followRedirects:false});
   // Keep the error listener through terminate(), including failed upgrade.
   socket.on('error',()=>done(false));
   socket.once('close',()=>done(false));
   timer=setTimeout(()=>done(false),timeoutMs);
   socket.once('open',()=>{
    if(socket.protocol!=='trace-v1'){done(false);return;}
    try{socket.send(JSON.stringify({debug:false}),{binary:false,compress:false,mask:false,fin:true},error=>done(!error));}
    catch{done(false);}
   });
   // No message listener, no log payload or signed URL is retained.
  }catch{done(false);}
 });
}
export async function verifyDormantTail({token,expectedVersion,expectedSource,fetchImpl=fetch,connectImpl=handshakeWithoutLogs,now=Date.now()}){
 check(typeof token==='string'&&token.length>0&&token===token.trim()&&UUID.test(expectedVersion||'')&&SHA.test(expectedSource||''),'tail_pins_invalid');
 let count=0;
 async function request(method,path,body){
  let response;
  try{response=await fetchImpl(ROOT+path,{method,redirect:'error',headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});}
  catch{throw Error('tail_request_failed');}
  check(response?.ok===true,'tail_request_failed');
  let envelope;try{envelope=await response.json();}catch{throw Error('tail_response_invalid');}
  check(envelope?.success===true,'tail_response_invalid');
  count++;return envelope.result;
 }
 function dormant(bindings){
  if(!Array.isArray(bindings))return false;
  const ordinary=bindings.filter(b=>b?.name==='MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED');
  return ordinary.length===1&&ordinary[0].type==='plain_text'&&ordinary[0].text==='false'&&
   !bindings.some(b=>b?.name==='MARKETING_CREATIVE_OBSERVATION_PILOT_AT');
 }
 async function verifyState(){
  const d=await request('GET',scheduler+'deployments');
  const active=(Array.isArray(d)?d:d?.deployments)?.[0];
  check(UUID.test(active?.id||'')&&active.versions?.length===1&&active.versions[0].percentage===100&&active.versions[0].version_id===expectedVersion,'tail_scheduler_drift');
  const list=await request('GET',scheduler+'versions');
  const settings=await request('GET',scheduler+'settings');
  const version=await request('GET',scheduler+'versions/'+expectedVersion);
  check(list?.items?.[0]?.id===expectedVersion&&version?.id===expectedVersion&&version.annotations?.['workers/tag']===expectedSource&&dormant(settings?.bindings)&&dormant(version.resources?.bindings),'tail_scheduler_drift');
  return active.id;
 }
 const before=await verifyState();
 const record=await request('POST',scheduler+'tails',{filters:[{query:fixedEvent},{scriptVersion:expectedVersion}]});
 // Valid provider-issued ID only. Never echo the signed WebSocket URL or ID.
 check(HEX.test(record?.id||''),'tail_response_invalid');
 try{
  let url;try{url=new URL(record.url);}catch{throw Error('tail_response_invalid');}
  check(url.protocol==='wss:'&&!url.username&&!url.password&&!url.port&&!url.hash&&
   (url.hostname.endsWith('.cloudflare.com')||url.hostname.endsWith('.workers.dev'))&&
   Number.isFinite(Date.parse(record.expires_at||''))&&Date.parse(record.expires_at)>now,'tail_response_invalid');
  try{await connectImpl(url.href);}catch{throw Error('tail_handshake_failed');}
 }finally{
  try{await request('DELETE',scheduler+'tails/'+record.id);}catch{throw Error('tail_cleanup_failed');}
 }
 check(await verifyState()===before,'tail_scheduler_drift');
 return {status:'tail_connectivity_verified',requests:count,tail_tested:true,pilot_armed:false};
}
const SAFE_ERRORS=new Set(['context_rejected','credential_missing_or_invalid','metadata_network_failure',
  'metadata_http_failure','metadata_invalid_response','token_identity_mismatch','token_expiry_invalid',
  'token_not_yet_valid','active_version_unavailable','version_identity_mismatch','tail_pins_invalid',
  'tail_scheduler_drift','tail_request_failed','tail_response_invalid','tail_handshake_failed','tail_cleanup_failed']);
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    verifyContext(process.env);
    const result=await verifyAuthorization({token:process.env.CREATIVE_OBSERVATION_READ_TOKEN,
      expectedId:process.env.EXPECTED_TOKEN_ID});
    if(process.env.TAIL_CONNECTIVITY==='true'){
      const tail=await verifyDormantTail({token:process.env.CREATIVE_OBSERVATION_READ_TOKEN,
        expectedVersion:process.env.EXPECTED_SCHEDULER_VERSION,expectedSource:process.env.EXPECTED_SCHEDULER_SOURCE});
      console.log(JSON.stringify({...tail,requests:result.requests+tail.requests}));
    }else{
      check(process.env.TAIL_CONNECTIVITY===undefined||process.env.TAIL_CONNECTIVITY==='false','tail_pins_invalid');
      console.log(JSON.stringify(result));
    }
  }catch(error){
    console.error(SAFE_ERRORS.has(error?.message)?error.message:'authorization_probe_failed');
    process.exitCode=1;
  }
}
