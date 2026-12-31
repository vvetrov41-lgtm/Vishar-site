// Source-only future protected operator. No entry point, default fetch, key,
// permission, live IDs or unapproved executable marker. Inject exact protected
// authority once the actual dormant version and owner gate have been pinned.
import {createHash} from 'node:crypto';
const fail=c=>{throw Error(c)};
const req=(v,c)=>{if(!v)fail(c)};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{64}$/;
const GIT=/^[0-9a-f]{40}$/;
const sha=v=>createHash('sha256').update(v).digest('hex');
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export const digest=v=>sha(JSON.stringify(stable(v)));
export const ENABLE='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED',SCOPE='MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE';
const GLOBAL='MCP_PRIVATE_IMAGE_PREVIEW_ENABLED',MAX='MCP_PRIVATE_IMAGE_MAX_BYTES';
const pinUUID=x=>typeof x==='string'&&UUID.test(x);
const keys=(o,ks)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...ks].sort().join(',');
function bindingSet(b){
 req(Array.isArray(b)&&b.length>0&&b.every(x=>typeof x?.name==='string'&&typeof x.type==='string')&&new Set(b.map(x=>x.name)).size===b.length,'binding_inventory');
 // No redacted/unresolved/opaque secrets permitted for exact value equality.
 req(b.every(x=>x.type!=='secret_text'&&x.type!=='inherit'&&x.type!=='secret_key'),'unresolved_binding');
 return [...b].sort((a,z)=>a.name.localeCompare(z.name));
}
const plain=(name,text)=>({name,type:'plain_text',text});
function baseBindings(list){
 const b=bindingSet(list),m=new Map(b.map(x=>[x.name,x]));
 req(m.get(GLOBAL)?.type==='plain_text'&&m.get(GLOBAL).text==='false'&&m.get(MAX)?.type==='plain_text'&&m.get(MAX).text==='1048576','global_preview_or_cap');
 req(!m.has(ENABLE)&&!m.has(SCOPE),'baseline_not_off');
 return b;
}
export function scopePayload(tuple,now=Date.now()){
 req(keys(tuple,['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id','issuedMs','expiresMs','target_mode','target_receipt']), 'scope_fields');
 req(pinUUID(tuple.user_id)&&pinUUID(tuple.actor_profile_id)&&tuple.user_id===tuple.actor_profile_id&&pinUUID(tuple.parent_id)&&pinUUID(tuple.image_id)&&typeof tuple.oauth_client_id==='string'&&/^[A-Za-z0-9._:/-]{1,256}$/.test(tuple.oauth_client_id)&&['enquiry','project','message'].includes(tuple.source)&&['owner_selected_existing','existing_synthetic'].includes(tuple.target_mode)&&SHA.test(tuple.target_receipt),'scope_identity');
 req(Number.isSafeInteger(now)&&Number.isSafeInteger(tuple.issuedMs)&&Number.isSafeInteger(tuple.expiresMs)&&tuple.issuedMs<=now&&tuple.expiresMs>now+30_000&&tuple.expiresMs-tuple.issuedMs<=30*60_000,'scope_deadline');
 const subject=sha(JSON.stringify(['vishar-photo-canary-scope-v1',tuple.user_id.toLowerCase(),tuple.oauth_client_id,tuple.source,tuple.parent_id.toLowerCase(),tuple.image_id.toLowerCase()]));
 return JSON.stringify({v:1,issuedMs:tuple.issuedMs,expiresMs:tuple.expiresMs,subjects:[subject]});
}
export function transition(off,token){
 const b=baseBindings(off);
 if(token===null)return b;
 req(typeof token==='string'&&token.length<=512,'scope_token');
 return bindingSet([...b,plain(ENABLE,'true'),plain(SCOPE,token)]);
}
function moduleInventory(v){
 req(Array.isArray(v?.modules)&&v.modules.length===4,'module_inventory');
 const expected=['mozjpeg_dec.wasm','mozjpeg_enc.wasm','vishar-mcp.js','webp_dec.wasm'];
 const modules=v.modules.map(m=>{
  req(typeof m?.name==='string'&&typeof m.content_type==='string'&&typeof m.content_base64==='string','module_missing');
  const bytes=Buffer.from(m.content_base64,'base64');
  req(bytes.length>0&&bytes.toString('base64')===m.content_base64,'module_bytes');
  return {name:m.name,type:m.content_type,bytes:bytes.length,sha256:sha(bytes)};
 }).sort((a,b)=>a.name.localeCompare(b.name));
 const normalized=modules.map(x=>{
  // Cloudflare modern version API returns raw ./<hash>-<wasm>.wasm.
  // Preserve raw identity for the module digest and upload; normalize only
  // the closed inventory check, never silently accept duplicate aliases.
  if(x.name==='vishar-mcp.js')return x.name;
  const m=/^(?:\.\/)?[0-9a-f]{40}-(mozjpeg_dec\.wasm|mozjpeg_enc\.wasm|webp_dec\.wasm)$/.exec(x.name);
  if(m)return m[1];
  if(/^(mozjpeg_dec\.wasm|mozjpeg_enc\.wasm|webp_dec\.wasm)$/.test(x.name))return x.name;
  fail('module_name_unsupported');
 });
 req(new Set(modules.map(x=>x.name)).size===4&&new Set(normalized).size===4&&normalized.sort().join(',')===expected.sort().join(','),'module_names');
 return modules;
}
function exactAnnotations(a,expected){req(digest(a)===digest(expected),'annotation_conflict')}
function annotation(tag,message){return {'workers/tag':tag,'workers/message':message,'workers/triggered_by':'version_upload'}}
function expectedMeta(v){
 // Adapter must project resource fields separately from mutable provider
 // identity/annotations. The entire normalized immutable config is pinned.
 req(v?.main_module==='vishar-mcp.js'&&v?.config&&typeof v.config==='object'&&!Array.isArray(v.config),'version_config_missing');
 req(Object.keys(v.config).every(k=>['compatibility_date','compatibility_flags','usage_model','limits','placement'].includes(k))&&typeof v.config.compatibility_date==='string','version_config_unsupported');
 return digest(v.config);
}
function verifyVersion(v,id,pins,expectedBindings,expectedAnnotations){
 req(v?.id===id&&pinUUID(id),'version_id_drift');
 req(digest(moduleInventory(v))===pins.modulesSha&&expectedMeta(v)===pins.configSha,'module_or_config_drift');
 req(digest(bindingSet(v.bindings))===digest(expectedBindings),'version_binding_drift');
 exactAnnotations(v.annotations,expectedAnnotations);
}
function verifyPins(p){
 req(keys(p,['workerId','dormantVersion','dormantDeployment','dormantAnnotations','initialScriptAnnotations','modulesSha','configSha','settingsSha','bindingsSha','routeSha','subdomainSha','cronSha','actionProofSha']), 'missing_pins');
 req(typeof p.workerId==='string'&&/^[a-f0-9]{32}$/.test(p.workerId)&&pinUUID(p.dormantVersion)&&pinUUID(p.dormantDeployment)&&['modulesSha','configSha','settingsSha','bindingsSha','routeSha','subdomainSha','cronSha','actionProofSha'].every(k=>SHA.test(p[k])),'unresolved_pins');
 req(keys(p.dormantAnnotations,['workers/tag','workers/message','workers/triggered_by'])&&keys(p.initialScriptAnnotations,['workers/tag','workers/message','workers/triggered_by']),'unresolved_annotations');
}
function readTraffic(s,version,deployment,latest){
 req(s?.traffic?.version===version&&s.traffic.deployment===deployment&&s.latest===latest,'traffic_or_latest_conflict');
}
function verifySettings(s,pins,b,expectedAnnotations){
 req(digest(s.settingsWithoutBindingsAndAnnotations)===pins.settingsSha&&digest(bindingSet(s.bindings))===digest(b),'settings_or_bindings_conflict');
 exactAnnotations(s.annotations,expectedAnnotations);
 for(const [k,v] of [['route',pins.routeSha],['subdomain',pins.subdomainSha],['cron',pins.cronSha],['actionProof',pins.actionProofSha]])req(digest(s[k])===v,k+'_conflict');
}
function matchingReceipt(r,id){
 req(pinUUID(r?.id),'deployment_receipt_missing');
 if(Object.hasOwn(r,'versions'))req(r.versions?.length===1&&r.versions[0].version_id===id&&r.versions[0].percentage===100,'deployment_receipt_conflict');
 return r.id;
}
// Durable create-only custody is mandatory immediately after the provider's
// own positive receipt has been authenticated. The protected adapter must
// independently fsync, re-read and echo the exact canonical private digest.
async function preserveReceipt(port,kind,record){
 const privateDigest=digest(record);
 let proof;
 try{proof=await port.persistOwnReceipt({kind,record,privateDigest})}
 catch{fail('OWN_RECEIPT_CUSTODY_UNKNOWN_NO_RETRY_NO_ROLLBACK')}
 req(keys(proof,['persisted','kind','privateDigest'])&&proof.persisted===true&&proof.kind===kind&&proof.privateDigest===privateDigest,'OWN_RECEIPT_CUSTODY_UNKNOWN_NO_RETRY_NO_ROLLBACK');
}
async function ownReceipt(port,r,id){
 const receipt=matchingReceipt(r,id),record=await port.deployment(receipt);
 req(record?.id===receipt&&record.strategy==='percentage'&&record.versions?.length===1&&record.versions[0].version_id===id&&record.versions[0].percentage===100,'deployment_receipt_unconfirmed');
 return receipt;
}
function body(v,sourceBindings,desired,sourceVersion,tag,message){
 // Every unchanged existing binding inherits from this exact immutable prior.
 // Only the two allowlisted ON values are literal new bindings; OFF omits both.
 const old=new Map(sourceBindings.map(b=>[b.name,b]));
 return {...v.config,main_module:v.main_module,modules:v.modules.map(m=>({name:m.name,content_type:m.content_type,content_base64:m.content_base64})),
  bindings:desired.map(b=>old.has(b.name)&&digest(old.get(b.name))===digest(b)?{type:'inherit',name:b.name,version_id:sourceVersion}:b),
  annotations:{'workers/tag':tag,'workers/message':message}};
}
function checkApproval(approval,op,pins,tokenHash){
 req(keys(approval,['source','marker','ref','operation','baselineVersion','baselineDeployment','payloadSha','message','firstAttempt','ownerVerified']),'approval_fields');
 req(GIT.test(approval.source)&&GIT.test(approval.marker)&&approval.source!==approval.marker&&approval.operation===op&&approval.firstAttempt===true&&approval.ownerVerified===true&&approval.payloadSha===tokenHash&&approval.ref==='release/private-crm-rc1811-backend-auth-photo-owner-scope-'+op&&approval.message===`MCP photo owner scope ${op} ${approval.source} marker ${approval.marker}`,'approval_mismatch');
 req(pinUUID(approval.baselineVersion)&&pinUUID(approval.baselineDeployment),'approval_baseline_missing');
 if(op==='on')req(approval.baselineVersion===pins.dormantVersion&&approval.baselineDeployment===pins.dormantDeployment,'approval_baseline_drift');
}
export async function runScopeSwitch({operation,pins,approval,tuple,receipt,port,previousInert,previousRolledBack,clock=Date.now}){
 verifyPins(pins);req(operation==='on'||operation==='off','operation_invalid');
 // Protected outer adapter MUST verify canonical ref, immutable owner marker,
 // normal CI and one-run lock itself: booleans here are not user authorization.
 req(port&&typeof port.verifyAuthority==='function'&&typeof port.persistOwnReceipt==='function','authority_missing');
 const baseline=await port.version(pins.dormantVersion),off=baseBindings(baseline.bindings);
 req(digest(off)===pins.bindingsSha,'baseline_binding_pin');
 verifyVersion(baseline,pins.dormantVersion,pins,off,pins.dormantAnnotations);
 let token,desired,sourceVersion,sourceDeployment,sourceAnnotations,sourceBindings,sourceObject;
 if(operation==='on'){
  token=scopePayload(tuple,clock());desired=transition(off,token);
  checkApproval(approval,'on',pins,digest(tuple));
  sourceVersion=pins.dormantVersion;sourceDeployment=pins.dormantDeployment;sourceAnnotations=pins.initialScriptAnnotations;sourceBindings=off;sourceObject=baseline;
  // Independent trusted read of current authenticated owner mapping + positive
  // explicit owner-selected existing target or existing synthetic fixture custody, exact private tuple. No enumeration, new target creation or guess.
  req(await port.verifyEligibleOwnerTarget(tuple)===true,'owner_target_unproved');
 }else{
  req(keys(receipt,['version','deployment','token','annotations','approvalSource','approvalMarker','payloadSha'])&&pinUUID(receipt.version)&&pinUUID(receipt.deployment)&&SHA.test(receipt.payloadSha)&&GIT.test(receipt.approvalSource)&&GIT.test(receipt.approvalMarker),'on_receipt_missing');
  req(await port.verifyOnReceipt(receipt)===true,'on_receipt_untrusted');
  token=receipt.token;sourceVersion=receipt.version;sourceDeployment=receipt.deployment;sourceAnnotations=receipt.annotations;sourceBindings=transition(off,token);desired=off;
  checkApproval(approval,'off',pins,digest(receipt));req(approval.baselineVersion===sourceVersion&&approval.baselineDeployment===sourceDeployment,'off_baseline_drift');
  sourceObject=await port.version(sourceVersion);verifyVersion(sourceObject,sourceVersion,pins,sourceBindings,sourceAnnotations);
 }
 const authority=async()=>{
  req(await port.verifyAuthority(approval)===true,'protected_authority_lost');
  if(operation==='on'){
    req(scopePayload(tuple,clock())===token,'scope_expired');
    req(await port.verifyClosedZeroPermits()===true,'database_not_closed');
  }else req(await port.verifyStopped()===true,'database_stop_unproved');
 };
 const checkSource=async(latest=sourceVersion,settingsBindings=sourceBindings,settingsAnnotations=sourceAnnotations)=>{
   const s=await port.snapshot();readTraffic(s,sourceVersion,sourceDeployment,latest);verifySettings(s,pins,settingsBindings,settingsAnnotations);
   verifyVersion(await port.version(sourceVersion),sourceVersion,pins,sourceBindings,operation==='on'?pins.dormantAnnotations:sourceAnnotations);
 };
 await authority();
 // Recover only the positively identified, never-promoted earlier upload.
 // It is not approved for traffic. All module/config/other bindings and
 // the active dormant deployment still have to match the original pins.
 if(previousRolledBack!==undefined&&operation==='on'){
  req(previousInert===undefined&&keys(previousRolledBack,['id','annotations','scopeDigest'])&&pinUUID(previousRolledBack.id)&&SHA.test(previousRolledBack.scopeDigest),'rolled_back_shape');
  req(typeof port.verifyRolledBackReceipt==='function'&&await port.verifyRolledBackReceipt(previousRolledBack)===true,'rolled_back_receipt_unproved');
  const prior=await port.version(previousRolledBack.id), priorToken=prior.bindings?.find(b=>b.name===SCOPE)?.text;
  req(typeof priorToken==='string'&&digest(priorToken)===previousRolledBack.scopeDigest,'rolled_back_scope_conflict');
  let parsed;try{parsed=JSON.parse(priorToken)}catch{fail('rolled_back_scope_invalid')}
  req(Number.isSafeInteger(parsed.expiresMs)&&parsed.expiresMs<=clock(),'rolled_back_scope_not_expired');
  const priorBindings=transition(off,priorToken);
  verifyVersion(prior,previousRolledBack.id,pins,priorBindings,previousRolledBack.annotations);
  await checkSource(previousRolledBack.id,priorBindings,previousRolledBack.annotations);
 }else if(previousInert!==undefined&&operation==='on'){
  req(keys(previousInert,['id','annotations','scopeDigest'])&&pinUUID(previousInert.id)&&SHA.test(previousInert.scopeDigest),'prior_inert_shape');
  const prior=await port.version(previousInert.id);
  const priorToken=prior.bindings?.find(b=>b.name===SCOPE)?.text;
  req(typeof priorToken==='string'&&digest(priorToken)===previousInert.scopeDigest,'prior_inert_scope_conflict');
  const priorBindings=transition(off,priorToken);
  verifyVersion(prior,previousInert.id,pins,priorBindings,previousInert.annotations);
  await checkSource(previousInert.id,priorBindings,previousInert.annotations);
 }else await checkSource();
 const targetAnnotation=annotation(approval.source,approval.message);
 // No route, cron, service, CPU or code change; use the non-deploying Upload Version endpoint.
 let created;
 try{created=await port.uploadInert(body(sourceObject,sourceBindings,desired,sourceVersion,approval.source,approval.message))}
 catch{fail('UPLOAD_UNKNOWN_NO_RETRY')}
 req(pinUUID(created?.id)&&created.id!==sourceVersion&&created.id!==pins.dormantVersion,'UPLOAD_RECEIPT_UNKNOWN_NO_RETRY');
 const candidate=created.id;
 // Provider settings describe latest uploaded candidate even before traffic.
 await checkSource(candidate,desired,targetAnnotation);
 verifyVersion(await port.version(candidate),candidate,pins,desired,targetAnnotation);
 await authority();
 await checkSource(candidate,desired,targetAnnotation);
 verifyVersion(await port.version(candidate),candidate,pins,desired,targetAnnotation);
 if(operation==='on')req(scopePayload(tuple,clock())===token,'scope_expired_before_traffic');
 let own;
 try{own=await ownReceipt(port,await port.promote(candidate),candidate)}
 catch{fail('PROMOTION_UNKNOWN_NO_RETRY_NO_ROLLBACK')}
 // The exact own receipt is durable BEFORE any subsequent expiry, public
 // proof, control-plane or authority checks. Unknown custody never retries.
 const ownMetadata={version:candidate,deployment:own,annotations:targetAnnotation,approvalSource:approval.source,approvalMarker:approval.marker,payloadSha:approval.payloadSha};
 await preserveReceipt(port,operation,{...ownMetadata,token,tuple:operation==='on'?tuple:null,priorOnReceipt:operation==='off'?receipt:null,sourceVersion,sourceDeployment});
 // Only our own positively authenticated promotion receipt may establish result.
 try{
  const s=await port.snapshot();readTraffic(s,candidate,own,candidate);verifySettings(s,pins,desired,targetAnnotation);
  verifyVersion(await port.version(candidate),candidate,pins,desired,targetAnnotation);
  await authority();
  const final=await port.snapshot();readTraffic(final,candidate,own,candidate);verifySettings(final,pins,desired,targetAnnotation);
 }catch{
  // After any unexplained readback drift/expiry, no automatic overwrite. The
  // operator can verify DB STOP and use exact separately authorized OFF gate.
  fail('POST_PROMOTION_UNKNOWN_NO_RETRY_NO_ROLLBACK');
 }
 // The public catalogue proof is read-only. A known negative after a
 // durable ON receipt must not perform an automatic rollback that leaves
 // the retained binding metadata impossible to clean up. The existing
 // protected DB STOP and exact fresh OFF gate are the only cleanup path.
 let publicOk;
 try{publicOk=await port.verifyPublicCatalogue(candidate,own)}catch{fail('PUBLIC_PROOF_UNKNOWN_NO_RETRY_NO_ROLLBACK')}
 if(publicOk!==true){
  if(publicOk===false&&operation==='on')fail('PUBLIC_PROOF_FAILED_OWN_ON_STOP_OFF_REQUIRED');
  fail('PUBLIC_PROOF_FAILED_STOPPED_NO_RETRY');
 }
 // Catalogue observation is followed by exact control-plane readback.
 // Any concurrent same-version foreign deployment or scope expiry is HOLD.
 try{
  await authority();
  const final=await port.snapshot();readTraffic(final,candidate,own,candidate);verifySettings(final,pins,desired,targetAnnotation);
  verifyVersion(await port.version(candidate),candidate,pins,desired,targetAnnotation);
 }catch{fail('FINAL_READBACK_UNKNOWN_NO_RETRY_NO_ROLLBACK')}
 // Output only receipt metadata; token and private tuple remain protected.
 return ownMetadata;
}

// Future existing DB operator admit1 precondition. Does not call the RPC.
// Must be used inside its existing protected lock immediately before mutation.
export async function verifyScopeForAdmit1({payload,tuple,receipt,pins,port,clock=Date.now}){
 verifyPins(pins);
 req(await port.verifyOnReceipt(receipt)===true&&await port.verifyEligibleOwnerTarget(tuple)===true,'admission_authority_unproved');
 const token=scopePayload(tuple,clock());
 req(receipt.token===token&&receipt.payloadSha===digest(tuple)&&payload.runtime_version===receipt.version&&payload.actor_profile_id===tuple.actor_profile_id&&payload.oauth_client_id===tuple.oauth_client_id&&payload.source===tuple.source&&payload.parent_id===tuple.parent_id&&payload.image_id===tuple.image_id,'admission_scope_mismatch');
 const expiry=Date.parse(payload.expires_at);
 req(Number.isFinite(expiry)&&expiry>clock()&&expiry<=tuple.expiresMs,'admission_expiry');
 req(await port.verifyClosedZeroPermits()===true,'admission_not_closed');
 const baseline=await port.version(pins.dormantVersion),off=baseBindings(baseline.bindings);
 req(digest(off)===pins.bindingsSha,'admission_baseline_drift');verifyVersion(baseline,pins.dormantVersion,pins,off,pins.dormantAnnotations);
 const expected=transition(off,token),live=await port.snapshot();
 readTraffic(live,receipt.version,receipt.deployment,receipt.version);verifySettings(live,pins,expected,receipt.annotations);
 verifyVersion(await port.version(receipt.version),receipt.version,pins,expected,receipt.annotations);
 req(scopePayload(tuple,clock())===token&&expiry>clock(),'admission_expired');
 return true;
}
