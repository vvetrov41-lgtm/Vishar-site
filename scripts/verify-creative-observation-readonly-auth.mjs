// Authorization-only probe. No tail, no deployment, no config or data writes.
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
const SAFE_ERRORS=new Set(['context_rejected','credential_missing_or_invalid','metadata_network_failure',
  'metadata_http_failure','metadata_invalid_response','token_identity_mismatch','token_expiry_invalid',
  'token_not_yet_valid','active_version_unavailable','version_identity_mismatch']);
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    verifyContext(process.env);
    const result=await verifyAuthorization({token:process.env.CREATIVE_OBSERVATION_READ_TOKEN,
      expectedId:process.env.EXPECTED_TOKEN_ID});
    console.log(JSON.stringify(result));
  }catch(error){
    console.error(SAFE_ERRORS.has(error?.message)?error.message:'authorization_probe_failed');
    process.exitCode=1;
  }
}
