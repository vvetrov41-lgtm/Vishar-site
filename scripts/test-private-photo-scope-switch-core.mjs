import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCloudflareAdapter} from './private-photo-scope-protected-adapter.mjs';
import {runScopeSwitch,scopePayload,digest,transition,ENABLE,SCOPE,verifyScopeForAdmit1} from './private-photo-scope-switch-core.mjs';
const ids=Array.from({length:14},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
const [priorId,priorDeploy,onId,onDeploy,offId,offDeploy,user,parent,image]=ids;
const now=1800000000000;
const tuple={user_id:user,actor_profile_id:user,oauth_client_id:'synthetic-client',source:'message',parent_id:parent,image_id:image,issuedMs:now-100,expiresMs:now+600000,target_mode:'owner_selected_existing',target_receipt:'a'.repeat(64)};
const token=scopePayload(tuple,now);
assert.equal(JSON.parse(token).subjects.length,1);
assert.throws(()=>scopePayload({...tuple,expiresMs:now+31*60_000},now),/scope_deadline/);
const bare=[{name:'MCP_PRIVATE_IMAGE_PREVIEW_ENABLED',type:'plain_text',text:'false'},{name:'MCP_PRIVATE_IMAGE_MAX_BYTES',type:'plain_text',text:'1048576'},{name:'existing',type:'service',service:'synthetic'}].sort((a,b)=>a.name.localeCompare(b.name));
const annotations={'workers/tag':'a'.repeat(40),'workers/message':'synthetic dormant','workers/triggered_by':'version_upload'};
const config={compatibility_date:'2026-08-22'};
const modules=['./7549b73e9f9bd058ebeade99c6e5dc87ff0d217d-mozjpeg_dec.wasm','./cdf93d5c982a06e50892239da2e1bd807246e012-mozjpeg_enc.wasm','vishar-mcp.js','./4dc5c0acee09eed6aba45c06f037442c15773664-webp_dec.wasm'].map(name=>({name,content_type:name.endsWith('.wasm')?'application/wasm':'application/javascript+module',content_base64:Buffer.from(name).toString('base64')}));
const inventory=modules.map(m=>({name:m.name,type:m.content_type,bytes:Buffer.from(m.content_base64,'base64').length,sha256:createHash('sha256').update(Buffer.from(m.content_base64,'base64')).digest('hex')})).sort((a,b)=>a.name.localeCompare(b.name));
const prior={id:priorId,main_module:'vishar-mcp.js',modules,config,bindings:bare,annotations};
const snapBase={settingsWithoutBindingsAndAnnotations:{x:false},route:['synthetic'],subdomain:{enabled:false},cron:[],actionProof:{catalogue:224}};
const pins={workerId:'a'.repeat(32),dormantVersion:priorId,dormantDeployment:priorDeploy,dormantAnnotations:annotations,initialScriptAnnotations:annotations,modulesSha:digest(inventory),configSha:digest(config),settingsSha:digest(snapBase.settingsWithoutBindingsAndAnnotations),bindingsSha:digest(bare),routeSha:digest(snapBase.route),subdomainSha:digest(snapBase.subdomain),cronSha:digest(snapBase.cron),actionProofSha:digest(snapBase.actionProof)};
const approval=(op,payload,vid,did)=>{const source='b'.repeat(40),marker=op==='on'?'c'.repeat(40):'d'.repeat(40);return {source,marker,ref:'release/private-crm-rc1811-backend-auth-photo-owner-scope-'+op,operation:op,baselineVersion:vid,baselineDeployment:did,payloadSha:digest(payload),message:`MCP photo owner scope ${op} ${source} marker ${marker}`,firstAttempt:true,ownerVerified:true}};
function fixture({unknown=false}={}){
 let active=priorId,deployment=priorDeploy,latest=priorId,uploads=0,promotes=0,closed=true,stopped=false;
 const custody=[];
 const versions=new Map([[priorId,prior]]),receipts=new Map();
 const port={
  persistOwnReceipt:async ({kind,record,privateDigest})=>{assert.equal(digest(record),privateDigest);custody.push({kind,record});return {persisted:true,kind,privateDigest}},
  verifyAuthority:async()=>true,verifyEligibleOwnerTarget:async()=>true,verifyClosedZeroPermits:async()=>closed,verifyStopped:async()=>stopped,
  version:async id=>structuredClone(versions.get(id)),verifyOnReceipt:async()=>true,verifyPublicCatalogue:async()=>true,
  snapshot:async()=>({...snapBase,traffic:{version:active,deployment},latest,bindings:versions.get(latest).bindings,annotations:versions.get(latest).annotations}),
  uploadInert:async body=>{
   uploads++;const id=uploads===1?onId:offId;
   const resolved=body.bindings.map(b=>b.type==='inherit'?versions.get(b.version_id).bindings.find(x=>x.name===b.name):b).sort((a,b)=>a.name.localeCompare(b.name));
   versions.set(id,{id,main_module:body.main_module,modules:body.modules,config,bindings:resolved,annotations:{...body.annotations,'workers/triggered_by':'version_upload'}});
   latest=id;return {id};
  },
  promote:async id=>{
   promotes++;active=id;deployment=id===onId?onDeploy:offDeploy;
   if(unknown)throw Error('unknown');
   const r={id:deployment,strategy:'percentage',versions:[{version_id:id,percentage:100}]};receipts.set(deployment,r);return r;
  },deployment:async id=>receipts.get(id)
 };
 return {port,stats:()=>({uploads,promotes,active,latest,deployment}),stop:()=>{closed=false;stopped=true},versions,custody,setLatest:id=>{latest=id}};
}
const f=fixture(),onApproval=approval('on',tuple,priorId,priorDeploy);
const on=await runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:f.port,clock:()=>now});
assert.equal(on.version,onId);assert.equal(f.custody.length,1);assert.equal(f.custody[0].record.token,token);assert.deepEqual(f.versions.get(onId).bindings,transition(bare,token));
const receipt={...on,token};
const payload={runtime_version:onId,actor_profile_id:user,oauth_client_id:tuple.oauth_client_id,source:tuple.source,parent_id:parent,image_id:image,expires_at:new Date(now+500000).toISOString()};
assert.equal(await verifyScopeForAdmit1({payload,tuple,receipt,pins,port:f.port,clock:()=>now}),true);
await assert.rejects(()=>verifyScopeForAdmit1({payload:{...payload,image_id:ids[10]},tuple,receipt,pins,port:f.port,clock:()=>now}),/admission_scope_mismatch/);
f.stop();
const offApproval=approval('off',receipt,onId,onDeploy);
const off=await runScopeSwitch({operation:'off',pins,approval:offApproval,receipt,port:f.port,clock:()=>now});
assert.equal(off.version,offId);assert.equal(f.custody.length,2);assert.equal(f.custody[1].kind,'off');assert.deepEqual(f.versions.get(offId).bindings,bare);assert.equal(f.stats().promotes,2);
assert.ok(!f.versions.get(offId).bindings.some(b=>[ENABLE,SCOPE].includes(b.name)));
const unknown=fixture({unknown:true});
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:unknown.port,clock:()=>now}),/PROMOTION_UNKNOWN_NO_RETRY_NO_ROLLBACK/);
assert.equal(unknown.stats().promotes,1);
const negative=fixture();negative.port.verifyPublicCatalogue=async()=>false;
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:negative.port,clock:()=>now}),/PUBLIC_PROOF_FAILED_OWN_ON_STOP_OFF_REQUIRED/);
assert.equal(negative.stats().promotes,1);assert.equal(negative.custody.length,1);
negative.stop();negative.port.verifyPublicCatalogue=async()=>true;
const durable=Object.fromEntries(Object.entries(negative.custody[0].record).filter(([k])=>["version","deployment","token","annotations","approvalSource","approvalMarker","payloadSha"].includes(k)));
await runScopeSwitch({operation:'off',pins,approval:approval('off',durable,onId,onDeploy),receipt:durable,port:negative.port,clock:()=>now});
assert.equal(negative.stats().promotes,2);assert.equal(negative.custody.length,2);
const alias=fixture();
const originalVersion=alias.port.version;
alias.port.version=async id=>{const v=await originalVersion(id);v.modules[1].name='mozjpeg_dec.wasm';return v};
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:alias.port,clock:()=>now}),/module_names/);
assert.equal(alias.stats().uploads,0);
const foreign=fixture();foreign.port.verifyEligibleOwnerTarget=async()=>false;
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:foreign.port,clock:()=>now}),/owner_target_unproved/);assert.equal(foreign.stats().uploads,0);
const lost=fixture();
let afterCustody=0;
lost.port.persistOwnReceipt=async()=>{throw Error('disk unavailable')};
lost.port.verifyPublicCatalogue=async()=>{afterCustody++;return true};
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:lost.port,clock:()=>now}),/OWN_RECEIPT_CUSTODY_UNKNOWN_NO_RETRY_NO_ROLLBACK/);
assert.equal(lost.stats().promotes,1);assert.equal(afterCustody,0);
const expiry=fixture();
expiry.port.verifyPublicCatalogue=async()=>{throw Error('public unknown')};
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:expiry.port,clock:()=>now}),/PUBLIC_PROOF_UNKNOWN_NO_RETRY_NO_ROLLBACK/);
assert.equal(expiry.custody.length,1);assert.equal(expiry.custody[0].record.deployment,onDeploy);
assert.throws(()=>scopePayload({...tuple,actor_profile_id:ids[10]},now),/scope_identity/);
assert.throws(()=>scopePayload({...tuple,target_mode:'arbitrary'},now),/scope_identity/);
console.log('PASS synthetic exact ON/STOP/OFF, immutable modules/other bindings, scoped owner refusal and unknown promotion no rollback/retry');

// Actual failure class: prior API-created inert candidate was never promoted,
// and only its exact scope differs from the live dormant source.
const failedId=ids[11],failedAnnotation={...annotations,'workers/triggered_by':'create_version_api'};
const recovery={id:failedId,annotations:failedAnnotation,scopeDigest:digest(token)};
const recover=fixture();
recover.versions.set(failedId,{...prior,id:failedId,bindings:transition(bare,token),annotations:failedAnnotation});
recover.setLatest(failedId);
const recovered=await runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:recover.port,previousInert:recovery,clock:()=>now});
assert.equal(recovered.version,onId);assert.equal(recover.stats().promotes,1);assert.notEqual(recover.stats().active,failedId);
const wrong=fixture();
wrong.versions.set(failedId,{...prior,id:failedId,bindings:transition(bare,'wrong'),annotations:failedAnnotation});
wrong.setLatest(failedId);
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:wrong.port,previousInert:recovery,clock:()=>now}),/prior_inert_scope_conflict/);
assert.equal(wrong.stats().uploads,0);
// Earlier ON really was promoted and restored; require its durable historical
// identity and expired scope before considering this new bounded attempt.
const expiredToken=JSON.stringify({...JSON.parse(token),issuedMs:now-600000,expiresMs:now-1});
const rolledBack={id:failedId,annotations:failedAnnotation,scopeDigest:digest(expiredToken)};
const rolledFixture=proof=>{
 const r=fixture();r.versions.set(failedId,{...prior,id:failedId,bindings:transition(bare,expiredToken),annotations:failedAnnotation});
 r.setLatest(failedId);r.port.verifyRolledBackReceipt=async()=>proof;return r;
};
const proven=rolledFixture(true);
assert.equal((await runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:proven.port,previousRolledBack:rolledBack,clock:()=>now})).version,onId);
assert.equal(proven.stats().promotes,1);
const unprovenRollback=rolledFixture(false);
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:unprovenRollback.port,previousRolledBack:rolledBack,clock:()=>now}),/rolled_back_receipt_unproved/);
assert.equal(unprovenRollback.stats().uploads,0);
const liveRollback=fixture();liveRollback.versions.set(failedId,{...prior,id:failedId,bindings:transition(bare,token),annotations:failedAnnotation});
liveRollback.setLatest(failedId);liveRollback.port.verifyRolledBackReceipt=async()=>true;
await assert.rejects(()=>runScopeSwitch({operation:'on',pins,approval:onApproval,tuple,port:liveRollback.port,previousRolledBack:{...rolledBack,scopeDigest:digest(token)},clock:()=>now}),/rolled_back_scope_not_expired/);
assert.equal(liveRollback.stats().uploads,0);
let request;
const adapter=createCloudflareAdapter({env:{CLOUDFLARE_ACCOUNT_ID:'787a19ac4890ba7a114d44cabf085588',CLOUDFLARE_API_TOKEN:'synthetic'},pins,readActionProof:async()=>({}),fetchImpl:async(url,options)=>{request={url,options};return {ok:true,json:async()=>({success:true,result:{id:onId}})}}});
assert.deepEqual(await adapter.uploadInert({main_module:'vishar-mcp.js',compatibility_date:config.compatibility_date,usage_model:'standard',modules,bindings:[{name:'existing',type:'inherit',version_id:priorId}],annotations:{'workers/tag':'b'.repeat(40),'workers/message':'synthetic version upload'}}),{id:onId});
assert.match(request.url,/\/workers\/scripts\/vishar-mcp-production\/versions\?bindings_inherit=strict$/);
assert.equal(request.options.method,'POST');assert.equal(request.options.headers['Content-Type'],undefined);
const meta=JSON.parse(request.options.body.get('metadata'));assert.deepEqual(meta.bindings,[{name:'existing',type:'inherit',version_id:'latest'}]);
for(const m of modules){const part=request.options.body.get(m.name);assert.equal(part.name,m.name);assert.equal(part.type,m.content_type);assert.equal(Buffer.from(await part.arrayBuffer()).toString('base64'),m.content_base64)}
console.log('PASS documented multipart upload and exact inert candidate recovery');
