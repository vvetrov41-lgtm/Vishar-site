// Mounted only through the exact protected owner refs. No default action,
// alternate source, public artifact or credential output.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {digest,runScopeSwitch} from './private-photo-scope-switch-core.mjs';
import {verifyProtectedMarker,createCloudflareAdapter,createEligibleOwnerTargetVerifier} from './private-photo-scope-protected-adapter.mjs';
import {createPrivatePhotoReceiptPort} from './private-photo-scope-receipt-port.mjs';
import {readinessSql,loadCatalogue} from './mcp-catalogue-delta.mjs';
import {assertState} from './private-photo-canary-operator.mjs';
import {LOGICAL_LEDGER_QUERY} from './private-image-apply-gate.mjs';

const REPO='vvetrov41-lgtm/Vishar-site', ROOT='repos/'+REPO+'/';
const CANONICAL='agent/platform-telegram-self-service';
const REF='release/private-crm-rc1811-backend-auth-photo-owner-scope-';
const DB_REF='release/private-crm-rc1800-backend-auth-photo-scope-custody-apply';
const DB_WORKFLOW='.github/workflows/deploy-private-production-database.yml';
const WORKFLOW='.github/workflows/private-photo-scope-switch.yml';
const DB='https://vfjexhfdbrjmuxfdvbdx.supabase.co';
const DB_QUERY='https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query';
const PINS_PATH='specs/photo-canary/ACTUAL-DORMANT-PINS.json';
const CURRENT_LEDGER={"ledger_count":492,"ledger_head":"20261231002600","ledger_sha256":"57ec26d498569cda09c5c0bf39a45143a70dfa3878bb7d5260ad1d585d8d61b1"};
const DB_PIN_PATH='specs/photo-canary/RECEIPT-DB-APPLY-PIN.json';
const CATALOGUE_SOURCE='7408c9c01a64cd23b7b6c8675f9ff853dd093e8a';
const PIN_HASH='79dc6a69571f4e0e432a1ef3672f08d11deb247d631d76428e7ef74406336882';
const UUID=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/, GIT=/^[a-f0-9]{40}$/, RUN=/^[1-9][0-9]{0,19}$/;
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const canonical=x=>JSON.stringify(stable(x));
const sha=x=>createHash('sha256').update(x).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error(code)};
const exactKeys=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...ks].sort().join(',');
const tupleKeys=['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id','issuedMs','expiresMs','target_mode','target_receipt'];
const receiptKeys=['version','deployment','token','annotations','approvalSource','approvalMarker','payloadSha'];
const photoFunctions=[
 'crm_private.image_switch_receipt_canonical','crm_private.image_switch_exact_keys','crm_private.image_switch_uuid_field',
 'crm_private.image_switch_annotations','crm_private.image_switch_validate_on_tuple',
 'public.service_store_image_preview_switch_receipt','public.service_read_image_preview_switch_receipt',
 'public.service_image_preview_switch_custody_state','public.service_admit_image_preview_canary_exact',
 'public.gpt_consume_image_preview_permit','public.service_admit_image_preview_canary','public.service_stop_image_preview_canary',
];
const rpcNames=new Set([
 'service_read_image_preview_canary','service_store_image_preview_switch_receipt',
 'service_read_image_preview_switch_receipt','service_image_preview_switch_custody_state',
]);

export function parseProtectedPayload(raw,op){
 need(typeof raw==='string'&&raw.length>0&&Buffer.byteLength(raw)<=16384,'payload_shape');
 let value;try{value=JSON.parse(raw)}catch{throw Error('payload_shape')}
 // Marker covers these exact canonical bytes and the core covers digest(value).
 // No alternate JSON spelling, duplicate keys, ignored envelope or extra field.
 need(canonical(value)===raw&&sha(raw)===digest(value),'payload_not_canonical');
 need(exactKeys(value,op==='on'?tupleKeys:receiptKeys),'payload_fields');
 if(op==='on'){
  need(value.target_mode==='owner_selected_existing'&&value.source==='enquiry'&&
   UUID.test(value.user_id)&&value.user_id===value.actor_profile_id&&UUID.test(value.oauth_client_id)&&
   UUID.test(value.parent_id)&&UUID.test(value.image_id)&&SHA.test(value.target_receipt),'owner_selected_target_shape');
 }else need(op==='off'&&UUID.test(value.version)&&UUID.test(value.deployment)&&SHA.test(value.payloadSha),'off_receipt_shape');
 return value;
}
export function parseDbPin(p){
 need(exactKeys(p,['run','source','ledger'])&&RUN.test(p.run??'')&&GIT.test(p.source??'')&&
  exactKeys(p.ledger,['ledger_count','ledger_head','ledger_sha256'])&&p.ledger.ledger_count===490&&
  p.ledger.ledger_head==='20261229090000'&&SHA.test(p.ledger.ledger_sha256??''),'receipt_db_apply_not_pinned');
 return p;
}
export function verifyDbReceipt(pin,run,jobs,owner){
 parseDbPin(pin);
 need(String(run?.id)===pin.run&&run.head_sha===pin.source&&run.head_branch===DB_REF&&run.path===DB_WORKFLOW&&
  run.event==='workflow_dispatch'&&run.status==='completed'&&run.conclusion==='success'&&run.run_attempt===1&&
  run.actor?.login===owner&&run.triggering_actor?.login===owner,'receipt_db_run_unproved');
 const exact=(jobs?.jobs??[]).filter(j=>j.name==='Private CRM production database gate'&&j.conclusion==='success');
 need((jobs?.jobs??[]).filter(j=>j.name==='Private CRM encrypted backup transfer'&&j.conclusion==='skipped').length===1,'receipt_db_backup_lane_not_separate');
 need(exact.length===1&&['Verify production state before the PHOTO_SCOPE_CUSTODY apply',
  'Apply production migrations without seed','Read back the PHOTO_SCOPE_CUSTODY apply','Verify production function definitions match the released manifest']
  .every(n=>exact[0].steps?.filter(s=>s.name===n&&s.conclusion==='success').length===1),'receipt_db_job_unproved');
}
function quote(x){need(typeof x==='string'&&x.length<=256,'sql_value');return "'"+x.replaceAll("'","''")+"'";}
export function targetMetadataSql(t){
 need(t.target_mode==='owner_selected_existing'&&t.source==='enquiry'&&UUID.test(t.user_id)&&
  t.user_id===t.actor_profile_id&&UUID.test(t.oauth_client_id)&&UUID.test(t.parent_id)&&UUID.test(t.image_id),'target_sql_shape');
 const u=quote(t.user_id),c=quote(t.oauth_client_id),p=quote(t.parent_id),i=quote(t.image_id);
 // Current positive profile/artist capability, persisted exact Artist selection
 // for the unified OAuth client, consent + session + live refresh-token existence,
 // and exact private ready file. No contact, path, image bytes or broad lookup.
 // OAuth client claim satisfies caller_mfa_satisfied; actual consume independently
 // checks JWT and operational context at the moment of the real read.
 return String.raw`select jsonb_build_object('user_id',p.id::text,'actor_profile_id',p.id::text,
 'oauth_client_id',gc.oauth_client_id,'source','enquiry','parent_id',en.id::text,'image_id',f.id::text,
 'object_id',o.id::text,'object_version',o.version,
 'object_updated_at',to_char(o.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'byte_size',f.byte_size,'mime_type',f.mime_type,'owner_selection_verified',true,
 'owner_acl_verified',true,'oauth_session_verified',true,'existing_synthetic_proved',false) as metadata
 from public.profiles p join auth.users u on u.id=p.id
 join crm_private.artist_access a on a.profile_id=p.id and a.is_active
 join public.artists ar on ar.id=a.artist_id and ar.is_active
 join crm_private.artist_state ast on ast.artist_id=ar.id and ast.is_active
 join public.enquiries en on en.artist_id=ar.id and en.id=${p}::uuid and en.archived_at is null
 join public.enquiry_files f on f.enquiry_id=en.id and f.id=${i}::uuid and f.upload_state='ready'
 join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
 join storage.buckets b on b.id=o.bucket_id and not b.public
 join crm_private.gpt_action_clients gc on gc.oauth_client_id=${c} and gc.is_active and gc.can_manage_crm and gc.binding_mode='profile'
 join crm_private.gpt_profile_artist_contexts ctx on ctx.gpt_client_id=gc.id and ctx.profile_id=p.id and ctx.artist_id=ar.id
 join auth.oauth_clients oc on oc.id::text=gc.oauth_client_id and oc.deleted_at is null and oc.client_type::text='public' and oc.token_endpoint_auth_method='none'
 where p.id=${u}::uuid and p.role='owner' and p.is_active
 and (select count(*) from public.profiles p2 where p2.role='owner' and p2.is_active)=1
 -- The owner-only predicate above makes the live 'manage' capability exactly
 -- equivalent to non-read-only artist access. The Management API read role
 -- cannot execute the postgres-only capability_from_grant function.
 and a.access_level <> 'read_only'::public.artist_access_level
 and exists(select 1 from auth.oauth_consents co where co.client_id=oc.id and co.user_id=p.id and co.revoked_at is null)
 and exists(select 1 from auth.sessions s where s.oauth_client_id=oc.id and s.user_id=p.id and (s.not_after is null or s.not_after>now())
   and exists(select 1 from auth.refresh_tokens rt where rt.session_id=s.id and rt.revoked=false))
 and f.mime_type='image/png' and f.byte_size>1048576 and f.byte_size<=4194304
 and o.metadata->>'size'=f.byte_size::text and o.metadata->>'mimetype'=f.mime_type
 and o.version is not null and o.updated_at is not null`;
}
export function receiptManifestProofSql(manifest){
 const rows=manifest.trim().split('\n').filter(l=>photoFunctions.some(n=>l.startsWith(n+'(')));
 need(rows.length===photoFunctions.length&&photoFunctions.every(n=>rows.filter(l=>l.startsWith(n+'(')).length===1),'receipt_manifest_incomplete');
 const values=rows.map(line=>{const [signature,hash]=line.split('\t');need(signature&&SHA.test(hash),'receipt_manifest_shape');return '('+quote(signature)+','+quote(hash)+')'}).join(',');
 return String.raw`select
 (select count(*)=12 and coalesce(bool_and(x.hash=encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex')),false)
 from (values ${values}) x(signature,hash) join pg_proc p on p.pronamespace::regnamespace::text||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'=x.signature) as functions_exact,
 (select c.relrowsecurity and c.relowner='postgres'::regrole
 and exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and pg_get_constraintdef(k.oid)='PRIMARY KEY (generation, kind)')
 and not exists(select 1 from unnest(array['anon','authenticated','service_role','authenticator']) r
 where has_table_privilege(r,c.oid,'select,insert,update,delete,truncate,references,trigger')
 or has_any_column_privilege(r,c.oid,'select,insert,update,references'))
 and (select count(*)=2 and bool_and(t.tgenabled='O' and t.tgfoid='crm_private.guard_image_preview_canary()'::regprocedure and t.tgqual is null and t.tgattr::text=''
  and ((t.tgname='guard_row' and t.tgtype=27) or (t.tgname='guard_truncate' and t.tgtype=34)))
 from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal)
 from pg_class c where c.oid=to_regclass('crm_private.mcp_image_preview_switch_receipt')) as table_exact`;
}
function git(...args){return execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000}).trim()}
function github(path){
 try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000,maxBuffer:8*1024*1024}))}
 catch{throw Error('github_readback_unknown')}
}
const managementLabels=new Set(['ledger','receipt_manifest','closed_readiness','target_metadata','rolled_back_receipt']);
const sqlErrorCategories=[
 ['42501','permission_denied'],
 ['25006','read_only'],
 ['42703','undefined_column'],
 ['42883','undefined_function'],
 ['42P01','undefined_table'],
 ['42601','syntax_error'],
 ['57014','statement_timeout'],
];
function classifyManagementError(status,bodyText){
 let parsed=null;
 try{parsed=bodyText?JSON.parse(bodyText):null}catch{parsed=null}
 const rawCode=typeof parsed?.code==='string'?parsed.code:'';
 const msg=typeof parsed?.message==='string'?parsed.message.toLowerCase():
  typeof parsed?.error==='string'?parsed.error.toLowerCase():
  typeof bodyText==='string'?bodyText.toLowerCase():'';
 for(const [sqlState,name] of sqlErrorCategories){if(rawCode===sqlState)return name;}
 if(status===429||msg.includes('rate limit')||msg.includes('too many requests'))return 'rate_limited';
 if(status===401)return 'unauthorized';
 if(msg.includes('permission denied'))return 'permission_denied';
 if(status===403)return 'forbidden';
 if(msg.includes('read-only transaction')||msg.includes('read only transaction'))return 'read_only';
 if(msg.includes('statement timeout')||msg.includes('canceling statement'))return 'statement_timeout';
 if(status===404)return 'not_found';
 if(status===400)return 'bad_request';
 if(status>=500)return 'server_error';
 return 'other';
}
export async function managementReadback({label,query,accessToken,fetchImpl=fetch,url=DB_QUERY}){
 const safeLabel=managementLabels.has(label)?label:'unknown';
 let r;
 try{
  r=await fetchImpl(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({query,read_only:true})});
 }catch(err){
  if(err?.name==='TimeoutError')throw Error(`management_${safeLabel}_timeout`);
  if(err?.name==='AbortError')throw Error(`management_${safeLabel}_aborted`);
  throw Error(`management_${safeLabel}_network_error`);
 }
 const status=Number.isInteger(r?.status)&&r.status>=0&&r.status<=999?r.status:0;
 if(!r?.ok){
  let bodyText='';try{bodyText=await r.text()}catch{bodyText=''}
  throw Error(`management_${safeLabel}_http_${status}_${classifyManagementError(status,bodyText)}`);
 }
 let rows;
 try{rows=await r.json()}catch{throw Error(`management_${safeLabel}_http_${status}_invalid_json`)}
 need(Array.isArray(rows),`management_${safeLabel}_http_${status}_non_array`);
 return rows;
}
async function main(){
 const e=process.env,op=e.GITHUB_REF_NAME===REF+'on'?'on':e.GITHUB_REF_NAME===REF+'off'?'off':null;
 need(op&&e.GITHUB_JOB==='switch'&&e.GITHUB_WORKFLOW_REF===REPO+'/'+WORKFLOW+'@refs/heads/'+e.GITHUB_REF_NAME&&RUN.test(e.GITHUB_RUN_ID??''),'operator_ref');
 const pins=JSON.parse(readFileSync(PINS_PATH,'utf8')),pin=parseDbPin(JSON.parse(readFileSync(DB_PIN_PATH,'utf8')));
 const raw=e.PHOTO_SCOPE_PAYLOAD||'',value=parseProtectedPayload(raw,op);
 need(e.SUPABASE_URL===DB&&/^sb_secret_[A-Za-z0-9_-]+$/.test(e.SUPABASE_SECRET_KEY||'')&&e.SUPABASE_ACCESS_TOKEN,'database_authority_missing');
 const headCommit=git('rev-parse','HEAD'),localTreeSha=git('rev-parse','HEAD^{tree}');
 const verifyMarker=()=>verifyProtectedMarker({env:e,gh:github,rawPayload:raw,operation:op,expectedPinSha:PIN_HASH,pins,
  expectedApproval:e.PHOTO_SCOPE_APPROVAL,headCommit,localTreeSha});
 const protectedOwnerLock=async()=>{
  await verifyMarker();
  const run=github(ROOT+'actions/runs/'+e.GITHUB_RUN_ID);
  need(String(run.id)===e.GITHUB_RUN_ID&&run.head_sha===e.GITHUB_SHA&&run.head_branch===e.GITHUB_REF_NAME&&
   run.path===WORKFLOW&&run.event==='push'&&run.run_attempt===1&&run.status==='in_progress'&&
   run.actor?.login===e.GITHUB_REPOSITORY_OWNER&&run.triggering_actor?.login===e.GITHUB_REPOSITORY_OWNER,'own_run_unproved');
  return true;
 };
 async function management(label,query){
  return managementReadback({label,query,accessToken:e.SUPABASE_ACCESS_TOKEN,fetchImpl:fetch,url:DB_QUERY});
 }
 async function rpc(name,body){
  need(rpcNames.has(name),'rpc_denied');
  const r=await fetch(DB+'/rest/v1/rpc/'+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{apikey:e.SUPABASE_SECRET_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
  need(r.ok,'private_rpc_unknown');const text=await r.text();return text?JSON.parse(text):null;
 }
 const verifiedMigrationGate=async()=>{
  verifyDbReceipt(pin,github(ROOT+'actions/runs/'+pin.run),github(ROOT+'actions/runs/'+pin.run+'/jobs?per_page=100'),e.GITHUB_REPOSITORY_OWNER);
  need(['ahead','identical'].includes(github(ROOT+'compare/'+pin.source+'...'+e.APPROVED_SHA).status),'receipt_db_source_not_ancestor');
  const rows=await management('ledger',LOGICAL_LEDGER_QUERY);
  need(rows.length===1&&digest(rows[0])===digest(CURRENT_LEDGER),'receipt_db_ledger_drift');
  const meta=await management('receipt_manifest',receiptManifestProofSql(readFileSync('supabase/function-manifest.tsv','utf8')));
  need(meta.length===1&&meta[0].functions_exact===true&&meta[0].table_exact===true,'receipt_acl_manifest_drift');
  return true;
 };
 const verifyRolledBackReceipt=async prior=>{
  if(prior.id!=='57ac49d0-6067-4aec-a73c-e3214b398f38'||prior.scopeDigest!=='794ff0ef6ee0758e4678ce9c9fc748766871b2a909854f433872241322092673')return false;
  const r=await management('rolled_back_receipt',String.raw`select
    (select count(*)=1 and coalesce(bool_and(record_text::jsonb->>'version'='57ac49d0-6067-4aec-a73c-e3214b398f38'
      and encode(sha256(convert_to((record_text::jsonb->'token')::text,'UTF8')),'hex')='794ff0ef6ee0758e4678ce9c9fc748766871b2a909854f433872241322092673'
      and (record_text::jsonb->'tuple'->>'expiresMs')::bigint<extract(epoch from clock_timestamp())*1000),false)
     from crm_private.mcp_image_preview_switch_receipt where generation=1 and kind='on')
    and not exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2) as proved`);
  const active=await cf.snapshot(),rollback=await cf.deployment(pins.dormantDeployment);
  return r.length===1&&r[0].proved===true&&active.traffic.version===pins.dormantVersion&&active.traffic.deployment===pins.dormantDeployment
    &&rollback.id===pins.dormantDeployment&&rollback.strategy==='percentage'&&rollback.versions?.length===1&&rollback.versions[0].version_id===pins.dormantVersion&&rollback.versions[0].percentage===100;
 };
 const verifyClosedZeroPermits=async()=>{const r=await management('closed_readiness',readinessSql('photo-canary-dormant'));return r.length===1&&r[0].available===true;};
 const verifyStopped=async()=>assertState(await rpc('service_read_image_preview_canary',{})).state==='STOPPED';
 const readTarget=async t=>{await protectedOwnerLock();const rows=await management('target_metadata',targetMetadataSql(t));need(rows.length===1&&rows[0].metadata,'selected_target_unproved');return rows[0].metadata};
 const verifyEligibleOwnerTarget=createEligibleOwnerTargetVerifier(readTarget);
 const readActionProof=async()=>{
  const root='https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/vishar-gpt-actions-production';
  const get=async path=>{const r=await fetch(root+path,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15000)});need(r.ok,'action_readback_unknown');const j=await r.json();need(j.success===true,'action_readback_unknown');return j.result};
  const ds=await get('/deployments'),d=(ds.deployments??ds)[0];
  need(d?.versions?.length===1&&d.versions[0].percentage===100&&d.strategy==='percentage'&&UUID.test(d.id)&&UUID.test(d.versions[0].version_id),'action_traffic_unknown');
  const v=await get('/versions/'+d.versions[0].version_id);need(v.id===d.versions[0].version_id,'action_version_unknown');
  return {deployment:d.id,version:v.id,percentage:100,strategy:d.strategy,annotations:v.annotations};
 };
 const cf=createCloudflareAdapter({env:e,pins,fetchImpl:fetch,readActionProof});
 const readOnlyReceiptIdentity=async receipt=>{
  const d=await cf.deployment(receipt.deployment),v=await cf.version(receipt.version),s=await cf.snapshot();
  return d.id===receipt.deployment&&d.strategy==='percentage'&&d.versions?.length===1&&d.versions[0].version_id===receipt.version&&
   d.versions[0].percentage===100&&v.id===receipt.version&&digest(v.annotations)===digest(receipt.annotations)&&
   s.traffic.version===receipt.version&&s.traffic.deployment===receipt.deployment;
 };
 const custody=createPrivatePhotoReceiptPort({rpc,verifiedMigrationGate,protectedOwnerLock,readOnlyReceiptIdentity});
 let ownCustodyConfirmed=false;
 const verifyOnReceipt=async receipt=>{need(SHA.test(e.PHOTO_SCOPE_ON_DIGEST??''),'on_digest_missing');return custody.verifyOnReceipt(receipt,e.PHOTO_SCOPE_ON_DIGEST)};
 const expectedCatalogue=await loadCatalogue(e.PHOTO_CATALOGUE_ROOT,{privateImage:true});
 need(git('-C',e.PHOTO_CATALOGUE_ROOT,'rev-parse','HEAD')===CATALOGUE_SOURCE&&expectedCatalogue.length===224,'catalogue_source_pin');
 const verifyPublicCatalogue=async()=>{
  const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}};
  const rpcPublic=async method=>{const r=await fetch('https://mcp.vishartattoo.com/mcp',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'content-type':'application/json','mcp-protocol-version':'2026-07-28','mcp-method':method},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{_meta:meta}})});
   need(r.ok&&r.headers.get('content-type')?.includes('application/json'),'public_readback_unknown');return r.json()};
  const [discovery,listing]=await Promise.all([rpcPublic('server/discover'),rpcPublic('tools/list')]);
  need(Array.isArray(discovery?.result?.supportedVersions)&&Array.isArray(listing?.result?.tools),'public_readback_unknown');
  return discovery.result.supportedVersions.includes('2026-07-28')&&isDeepStrictEqual(listing.result.tools,expectedCatalogue);
 };
 await protectedOwnerLock();await verifiedMigrationGate();await custody.preflight(op);
 const approval={source:e.APPROVED_SHA,marker:e.GITHUB_SHA,ref:e.GITHUB_REF_NAME,operation:op,
  baselineVersion:op==='on'?pins.dormantVersion:value.version,baselineDeployment:op==='on'?pins.dormantDeployment:value.deployment,
  payloadSha:digest(value),message:'MCP photo owner scope '+op+' '+e.APPROVED_SHA+' marker '+e.GITHUB_SHA,firstAttempt:true,ownerVerified:true};
 const port={...cf,verifyAuthority:async()=>await protectedOwnerLock()&&await verifiedMigrationGate(),verifyClosedZeroPermits,verifyStopped,
  verifyEligibleOwnerTarget,verifyOnReceipt,verifyPublicCatalogue,verifyRolledBackReceipt,
  persistOwnReceipt:async x=>{const r=await custody.persistOwnReceipt(x);ownCustodyConfirmed=true;return r}};
 try{
  // The former ON was actually promoted then rolled back, not an inert upload.
  const previousRolledBack=op==='on'?{id:'57ac49d0-6067-4aec-a73c-e3214b398f38',annotations:{'workers/tag':'59c65ce662d6b815cda2e89cb33b28dd92867b67','workers/message':'MCP photo owner scope on 59c65ce662d6b815cda2e89cb33b28dd92867b67 marker 3c9d64f0e7598bd13bb5097b7d1ccff140d62a18','workers/triggered_by':'version_upload'},scopeDigest:'794ff0ef6ee0758e4678ce9c9fc748766871b2a909854f433872241322092673'}:undefined;
  const result=await runScopeSwitch({operation:op,pins,approval,tuple:op==='on'?value:undefined,receipt:op==='off'?value:undefined,port,previousRolledBack});
  need(ownCustodyConfirmed,'receipt_custody_unproved');
  // No token, tuple, private digest, client/file IDs or target content in public output.
  console.log('PHOTO_SCOPE_RESULT '+JSON.stringify({operation:op,version:result.version,deployment:result.deployment,custody:'confirmed',catalogue:224}));
 }catch(err){
  if(ownCustodyConfirmed)console.error('OWN_SCOPE_RECEIPT_DURABLY_STORED; STOP/OFF_REQUIRED_FOR_ON');
  throw err;
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(err=>{
 const code=typeof err?.message==='string'&&/^[A-Za-z0-9_]{3,100}$/.test(err.message)?err.message:'scope_operator_refused';
 console.error(code);process.exitCode=1;
});

