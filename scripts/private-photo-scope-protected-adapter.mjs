// Unmounted outer adapter draft. No executable entrypoint; no default network.
// Actual dormant pins, owner proof, private CRM receipt custody migration,
// existing protected approval and cost/headroom must be supplied by reviewed
// future integration before this adapter can call runScopeSwitch.
import {createHash} from 'node:crypto';
import {digest} from './private-photo-scope-switch-core.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GIT=/^[0-9a-f]{40}$/;
const SHA=/^[0-9a-f]{64}$/;
const repo='vvetrov41-lgtm/Vishar-site',canonical='agent/platform-telegram-self-service';
const worker='vishar-mcp-production',accountHash='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c';
const need=(v,c)=>{if(!v)throw Error(c)};
const has=(o,k)=>Object.hasOwn(o,k);
const ghPath='repos/'+repo+'/';
export async function verifyProtectedMarker({env,gh,rawPayload,operation,expectedPinSha,pins,expectedApproval,headCommit,localTreeSha}){
 need(env.GITHUB_REPOSITORY===repo&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_ACTOR===env.GITHUB_REPOSITORY_OWNER&&env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_REPOSITORY_OWNER&&env.GITHUB_RUN_ATTEMPT==='1'&&env.EVENT_CREATED==='false'&&env.EVENT_FORCED==='false','owner_ref_guard');
 const ref='release/private-crm-rc1811-backend-auth-photo-owner-scope-'+operation;
 need(['on','off'].includes(operation)&&env.GITHUB_REF_NAME===ref&&GIT.test(env.APPROVED_SHA??'')&&GIT.test(env.GITHUB_SHA??'')&&env.GITHUB_SHA!==env.APPROVED_SHA&&headCommit===env.APPROVED_SHA,'marker_ref');
 need(SHA.test(expectedPinSha??'')&&digest(pins)===expectedPinSha,'immutable_pins_missing');
 need(env.DEPLOY_ENABLED==='true','deploy_disabled');
 // Exact raw secret payload is separately bound to approval. No raw data in
 // marker, GitHub logs, public artifact metadata or error messages.
 need(typeof rawPayload==='string'&&rawPayload.length>0&&rawPayload.length<=16_384,'payload_missing');
 const payloadSha=sha(rawPayload);
 const expected=`PHOTO_SCOPE ${operation} source=${env.APPROVED_SHA} marker=${env.GITHUB_SHA} pins=${expectedPinSha} payload=${payloadSha}`;
 need(expectedApproval===expected,'approval_mismatch');
 const [baseRef,releaseRef,marker,base]=await Promise.all([
  gh(ghPath+'git/ref/heads/'+canonical),gh(ghPath+'git/ref/heads/'+ref),
  gh(ghPath+'git/commits/'+env.GITHUB_SHA),gh(ghPath+'git/commits/'+env.APPROVED_SHA)]);
 need(baseRef.object?.sha===env.APPROVED_SHA&&releaseRef.object?.sha===env.GITHUB_SHA&&marker.sha===env.GITHUB_SHA&&marker.parents?.length===1&&marker.parents[0].sha===env.APPROVED_SHA&&marker.tree?.sha===base.tree?.sha&&base.tree?.sha===localTreeSha&&marker.message?.trim()===`MCP photo owner scope ${operation} ${env.APPROVED_SHA} payload ${payloadSha} pins ${expectedPinSha}`,'source_or_marker_changed');
 const runs=(await gh(ghPath+'actions/runs?head_sha='+env.APPROVED_SHA+'&event=push&per_page=100')).workflow_runs;
 for(const name of ['Static Validation','CRM and booking validation','Vishar skills integrity']){
  const exact=runs.filter(r=>r.name===name&&r.head_sha===env.APPROVED_SHA&&r.head_branch===canonical&&r.event==='push');
  need(exact.length>0&&exact.every(r=>r.status==='completed'&&r.conclusion==='success'),'exact_ci_missing');
 }
 return true;
}
function readModuleConfig(v){
 // Unknown provider keys/config are not guessed. Actual reviewed immutable
 // projection must include every semantic config field. Future live pin adapter
 // supplies a positively reviewed mapping; this draft fails if any new unknown.
 const config={};
 for(const k of ['compatibility_date','compatibility_flags','usage_model','limits','placement'])if(has(v,k))config[k]=v[k];
 need(typeof config.compatibility_date==='string'&&v.main_module==='vishar-mcp.js','version_shape');
 need(Array.isArray(v.modules)&&Array.isArray(v.bindings)&&v.annotations,'version_resource_projection_missing');
 // Modern exact observed API env is the binding-name map, duplicating the
 // resolved binding array. Validate every field and count before omission.
 // Official version create rejects simultaneous env and bindings.
 need(v.env&&typeof v.env==='object'&&!Array.isArray(v.env),'resolved_env_missing');
 const sorted=b=>[...b].sort((a,z)=>a.name.localeCompare(z.name));
 const envBindings=Object.entries(v.env).map(([name,b])=>{need(b&&typeof b==='object'&&!Array.isArray(b)&&!has(b,'name'),'resolved_env_shape');return {name,...b}});
 need(envBindings.length===v.bindings.length&&digest(sorted(envBindings))===digest(sorted(v.bindings)),'resolved_env_not_exact_duplicate');
 // Do not silently omit unknown fields that could be runtime metadata.
 const metadataKeys=new Set(['id','number','created_on','modules','annotations','source','author_id','author_email','urls','startup_time_ms','bindings','env','main_module',...Object.keys(config)]);
 need(Object.keys(v).every(k=>metadataKeys.has(k)),'unreviewed_version_metadata');
 return {id:v.id,main_module:v.main_module,modules:v.modules,bindings:v.bindings,annotations:v.annotations,config};
}
const traffic=x=>{const d=(x.deployments??x)[0];need(d?.strategy==='percentage'&&d.versions?.length===1&&d.versions[0].percentage===100&&UUID.test(d.id??'')&&UUID.test(d.versions[0].version_id??''),'traffic_not_exact');return {version:d.versions[0].version_id,deployment:d.id}};
export function createCloudflareAdapter({env,pins,fetchImpl,readActionProof}){
 need(typeof fetchImpl==='function'&&typeof readActionProof==='function'&&sha(env.CLOUDFLARE_ACCOUNT_ID||'')===accountHash&&typeof env.CLOUDFLARE_API_TOKEN==='string'&&env.CLOUDFLARE_API_TOKEN.length>0,'cloudflare_authority_missing');
 need(/^[a-f0-9]{32}$/.test(pins.workerId??''),'worker_pin');
 const root='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID+'/workers';
 const script='/scripts/'+worker,versions='/workers/'+pins.workerId+'/versions';
 async function call(path,method='GET',body){
  const url=root+path;need(new URL(url).origin==='https://api.cloudflare.com','api_origin');
  const r=await fetchImpl(url,{method,redirect:'error',signal:AbortSignal.timeout(25000),headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  need(r.ok,'cloudflare_unconfirmed');
  const json=await r.json();need(json?.success===true,'cloudflare_unconfirmed');return json.result;
 }
 return {
  version:async id=>{need(UUID.test(id),'version_id');return readModuleConfig(await call(versions+'/'+id+'?include=modules'))},
  snapshot:async()=>{
   const [deployments,latest,settings,cron,subdomain,route,actionProof]=await Promise.all([call(script+'/deployments'),call(versions),call(script+'/settings'),call(script+'/schedules'),call(script+'/subdomain'),call('/domains?service='+worker),readActionProof()]);
   const {bindings,annotations,...settingsWithoutBindingsAndAnnotations}=settings;
   return {traffic:traffic(deployments),latest:(latest.items??latest)[0]?.id,bindings,annotations,settingsWithoutBindingsAndAnnotations,cron,subdomain,route,actionProof};
  },
  uploadInert:async body=>{
   // Use the same documented non-deploying multipart endpoint as Wrangler.
   // The newer JSON Create Version API emits create_version_api instead of
   // version_upload, which the existing durable receipt schema rejects.
   const {modules,bindings,...metadata}=body;
   need(Object.keys(metadata).every(k=>['main_module','compatibility_date','compatibility_flags','usage_model','annotations'].includes(k)),'multipart_config_unsupported');
   need(Array.isArray(modules)&&modules.length===4&&Array.isArray(bindings),'multipart_shape');
   // Legacy Upload Version resolves inherit only against latest. The core
   // verifies that exact latest version and every non-scope binding first.
   const form=new FormData();
   form.set('metadata',JSON.stringify({...metadata,bindings:bindings.map(b=>b.type==='inherit'?{type:'inherit',name:b.name,version_id:'latest'}:b)}));
   for(const m of modules)form.set(m.name,new File([Buffer.from(m.content_base64,'base64')],m.name,{type:m.content_type}));
   const r=await fetchImpl(root+script+'/versions?bindings_inherit=strict',{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},body:form});
   need(r.ok,'cloudflare_unconfirmed');
   const json=await r.json();need(json?.success===true,'cloudflare_unconfirmed');return json.result;
  },
  promote:id=>{need(UUID.test(id),'version_id');return call(script+'/deployments?force=false','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}]})},
  deployment:id=>{need(UUID.test(id),'deployment_id');return call(script+'/deployments/'+id)}
 };
}

// Read-only target guard: exact selected private file metadata, never bytes,
// path, URL, client name/contact or a broad listing. The existing protected
// fixture verifier/RPC adapter must prove current actor ACL and OAuth consent,
// and the exact target selection from private owner approval. No new data or
// provider call. target_receipt binds this canonical metadata, not pixels.
export function verifySelectedTargetSnapshot(tuple,snapshot){
 const fields=['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id','object_id','object_version','object_updated_at','byte_size','mime_type','owner_selection_verified','owner_acl_verified','oauth_session_verified','existing_synthetic_proved'];
 need(snapshot&&typeof snapshot==='object'&&!Array.isArray(snapshot)&&Object.keys(snapshot).sort().join(',')===fields.sort().join(','),'target_metadata_shape');
 for(const k of ['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id'])need(snapshot[k]===tuple[k],'target_identity_mismatch');
 need(tuple.user_id===tuple.actor_profile_id&&UUID.test(tuple.user_id)&&UUID.test(tuple.parent_id)&&UUID.test(tuple.image_id)&&UUID.test(snapshot.object_id??''),'target_identity');
 need(snapshot.owner_selection_verified===true&&snapshot.owner_acl_verified===true&&snapshot.oauth_session_verified===true,'owner_or_oauth_unproved');
 need(typeof snapshot.object_version==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(snapshot.object_version)&&typeof snapshot.object_updated_at==='string'&&Number.isFinite(Date.parse(snapshot.object_updated_at))&&Number.isInteger(snapshot.byte_size)&&snapshot.byte_size>1048576&&snapshot.byte_size<=4194304,'target_object_metadata');
 // First owner-selected existing test is a PNG enquiry file only. Existing
 // genuinely synthetic fixtures remain possible with positive extra proof.
 if(tuple.target_mode==='owner_selected_existing')need(tuple.source==='enquiry'&&snapshot.mime_type==='image/png'&&snapshot.existing_synthetic_proved===false,'selected_existing_mode_refused');
 else need(tuple.target_mode==='existing_synthetic'&&snapshot.existing_synthetic_proved===true&&['image/png','image/jpeg'].includes(snapshot.mime_type),'synthetic_target_unproved');
 need(SHA.test(tuple.target_receipt??'')&&digest(snapshot)===tuple.target_receipt,'target_receipt_mismatch');
 return true;
}
export function createEligibleOwnerTargetVerifier(readExactTargetMetadata){
 need(typeof readExactTargetMetadata==='function','target_read_authority_missing');
 return async tuple=>{
  // Deliberately pass only exact lookup scope, not broad search criteria.
  const snapshot=await readExactTargetMetadata({user_id:tuple.user_id,actor_profile_id:tuple.actor_profile_id,oauth_client_id:tuple.oauth_client_id,source:tuple.source,parent_id:tuple.parent_id,image_id:tuple.image_id,target_mode:tuple.target_mode});
  return verifySelectedTargetSnapshot(tuple,snapshot);
 };
}
