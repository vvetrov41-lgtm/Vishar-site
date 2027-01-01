// SOURCE-ONLY proposal for the existing private crm-production operator workflow.
// Not mounted or runnable from the actor MCP. Copy into reviewed canonical
// scripts/ only after a new explicit protected owner marker for this operation.
// Existing protected service key is supplied by GitHub environment; never print it.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import jpegDecoderFactory from '@jsquash/jpeg/codec/dec/mozjpeg_dec.js';
import jpegEncoderFactory from '@jsquash/jpeg/codec/enc/mozjpeg_enc.js';
import webpDecoderFactory from '@jsquash/webp/codec/dec/webp_dec.js';
import {readImageBytes} from '../workers/lib/mcp-image-content.js';
import {createImagePreviewer} from '../workers/lib/mcp-image-preview.js';
import {produceCompletedEnquiryDerivative} from '../workers/lib/mcp-stored-image.js';
import {createSupabaseClient} from '../workers/lib/supabase.js';
const DB='https://vfjexhfdbrjmuxfdvbdx.supabase.co';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{40}$/;
const HEX=/^[0-9a-f]{64}$/;
const RUN=/^[1-9][0-9]{0,19}$/;
const REPO='vvetrov41-lgtm/Vishar-site', WORKFLOW='.github/workflows/private-stored-photo-one-operator.yml';
const sha=x=>createHash('sha256').update(x).digest('hex');
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const keys=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...k].sort().join(',');
async function main(){
  const e=process.env,raw=e.PHOTO_STORED_PAYLOAD||'';
  need(e.GITHUB_REPOSITORY==='vvetrov41-lgtm/Vishar-site'&&e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_RUN_ATTEMPT==='1'
    &&e.GITHUB_ACTOR===e.GITHUB_REPOSITORY_OWNER&&e.GITHUB_TRIGGERING_ACTOR===e.GITHUB_REPOSITORY_OWNER
    &&RUN.test(e.GITHUB_RUN_ID||'')&&e.GITHUB_JOB==='operate'&&e.GITHUB_WORKFLOW_REF===REPO+'/'+WORKFLOW+'@refs/heads/'+e.GITHUB_REF_NAME
    &&e.EVENT_CREATED==='false'&&e.EVENT_FORCED==='false'&&e.DEPLOY_ENABLED==='true'
    &&e.GITHUB_REF_NAME==='release/private-crm-rc1835-stored-photo-one-operator'
    &&SHA.test(e.APPROVED_SHA||'')&&SHA.test(e.GITHUB_SHA||'')&&e.APPROVED_SHA!==e.GITHUB_SHA,'owner operation refused');
  // The protected existing workflow must also verify marker parent/tree,
  // canonical exact SHA, normal CI, actual migrated 503, and environment gate.
  const hash=createHash('sha256').update(raw).digest('hex');
  need(e.PHOTO_STORED_APPROVAL==='STORED_PHOTO_ONE source='+e.APPROVED_SHA+' marker='+e.GITHUB_SHA+' payload='+hash,
    'exact protected approval absent');
  need(e.SUPABASE_URL===DB&&/^sb_secret_[A-Za-z0-9_-]+$/.test(e.SUPABASE_SECRET_KEY||''),'backend target refused');
  let p;try{p=JSON.parse(raw);}catch{throw new Error('payload refused');}
  need(keys(p,['selection','expires_at','decision_ref'])&&keys(p.selection,['p_enquiry_id','p_image_id','p_object_id','p_version'])
    &&UUID.test(p.selection.p_enquiry_id)&&UUID.test(p.selection.p_image_id)&&UUID.test(p.selection.p_object_id)
    &&typeof p.selection.p_version==='string'&&p.selection.p_version.length>=1&&p.selection.p_version.length<=128
    &&typeof p.decision_ref==='string'&&/^[A-Za-z0-9._#/-]{8,80}$/.test(p.decision_ref)
    &&typeof p.expires_at==='string'&&Date.parse(p.expires_at)>Date.now()&&Date.parse(p.expires_at)<=Date.now()+30*60*1000,
    'exact one-photo payload refused');
  // Exact in-progress, first-attempt owner run and immutable marker is checked
  // again in the protected job before the create-only consumption artefact.
  async function github(path){
    need(e.GH_TOKEN,'protected run metadata authority absent');
    const r=await fetch('https://api.github.com/repos/'+REPO+'/'+path,{headers:{Authorization:'Bearer '+e.GH_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)});
    need(r.ok,'run metadata refused');return r.json();
  }
  const exactRun=run=>String(run?.id)===e.GITHUB_RUN_ID&&run.head_sha===e.GITHUB_SHA&&run.head_branch===e.GITHUB_REF_NAME&&run.path===WORKFLOW&&run.event==='push'&&run.run_attempt===1&&run.status==='in_progress'&&run.actor?.login===e.GITHUB_REPOSITORY_OWNER&&run.triggering_actor?.login===e.GITHUB_REPOSITORY_OWNER;
  async function soleOwnerRun(){
    // Preapproved immutable marker, NOT a run ID that is unknown until push.
    // Include every conclusion (even canceled/failed) to detect reuse.
    const q=new URLSearchParams({head_sha:e.GITHUB_SHA,branch:e.GITHUB_REF_NAME,event:'push',per_page:'100'});
    const history=await github('actions/workflows/private-stored-photo-one-operator.yml/runs?'+q);
    need(history.total_count===1&&Array.isArray(history.workflow_runs)&&history.workflow_runs.length===1&&exactRun(history.workflow_runs[0]),'marker run is not unique');
    need(exactRun(await github('actions/runs/'+e.GITHUB_RUN_ID)),'actual owner run refused');
    const [release,canonical]=await Promise.all([github('git/ref/heads/'+e.GITHUB_REF_NAME),github('git/ref/heads/agent/platform-telegram-self-service')]);
    need(release.object?.sha===e.GITHUB_SHA&&canonical.object?.sha===e.APPROVED_SHA,'owner marker or canonical moved');
    return true;
  }
  await soleOwnerRun();
  const receipt=JSON.stringify({schema:1,kind:'vishar-stored-photo-consumed',run_id:e.GITHUB_RUN_ID,attempt:1,source:e.APPROVED_SHA,marker:e.GITHUB_SHA,payload_sha256:hash});
  const name='stored-photo-consumed-'+e.GITHUB_RUN_ID;
  const artifacts=await github('actions/runs/'+e.GITHUB_RUN_ID+'/artifacts?name='+name+'&per_page=100');
  need(Array.isArray(artifacts.artifacts),'consume inventory refused');
  if(process.argv[2]==='prepare-consume') {
    need(artifacts.total_count===0&&artifacts.artifacts.length===0,'already consumed');
    writeFileSync(e.RUNNER_TEMP+'/stored-photo-consumed.json',receipt,{flag:'wx',mode:0o600});
    return;
  }
  // Upload-artifact v4 must have created/finalized this unique immutable receipt
  // in this exact run, without overwrite. Downloaded bytes are compared too.
  need(process.argv[2]==='execute-once'&&RUN.test(e.CONSUMED_ARTIFACT_ID||'')&&HEX.test(e.CONSUMED_ARTIFACT_DIGEST||'')&&artifacts.total_count===1&&artifacts.artifacts.length===1,'durable consume missing');
  const a=artifacts.artifacts[0];
  need(String(a.id)===e.CONSUMED_ARTIFACT_ID&&a.name===name&&a.expired===false&&a.digest==='sha256:'+e.CONSUMED_ARTIFACT_DIGEST&&String(a.workflow_run?.id)===e.GITHUB_RUN_ID&&a.workflow_run?.head_sha===e.GITHUB_SHA,'durable consume unconfirmed');
  need(readFileSync(e.RUNNER_TEMP+'/stored-photo-consumed-readback/stored-photo-consumed.json','utf8')===receipt,'consume bytes unconfirmed');
  // Existing protected management credential is used READ-ONLY, no new SQL RPC.
  // This query contains only exact approved selection IDs and returns metadata.
  need(e.SUPABASE_ACCESS_TOKEN,'readback authority absent');
  const q=x=>"'"+String(x).replaceAll("'","''")+"'";
  const selection=p.selection;
  async function custody(){
    const query=`select r.state,r.algorithm,r.sha256,r.byte_size,r.derivative_object_id::text as object_id,r.derivative_updated_at::text as updated_at,to_jsonb(d)->>'version' as version, d.metadata->>'size' as stored_size,d.metadata->>'mimetype' as mime_type,(r.derivative_object_id=d.id and r.derivative_updated_at=d.updated_at) as same_identity from crm_private.enquiry_image_derivatives r left join storage.objects d on d.bucket_id='crm-files' and d.name=r.path where r.image_id=${q(selection.p_image_id)}::uuid and r.original->>'object_id'=${q(selection.p_object_id)} and r.original->>'version'=${q(selection.p_version)} and r.original->>'path' like '%/enquiries/'||${q(selection.p_enquiry_id)}||'/references/%' and r.algorithm='jpeg-wasm-v1'`;
    const r=await fetch('https://api.supabase.com/v1/projects/vfjexhfdbrjmuxfdvbdx/database/query',{method:'POST',headers:{Authorization:'Bearer '+e.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({query,read_only:true}),redirect:'error',signal:AbortSignal.timeout(15000)});
    need(r.ok,'custody refused');const rows=await r.json();need(Array.isArray(rows)&&rows.length<=1,'custody ambiguous');return rows;
  }
  async function runtime(){
    need(sha(e.CLOUDFLARE_ACCOUNT_ID||'')==='1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'&&e.CLOUDFLARE_API_TOKEN,'runtime readback unavailable');
    async function cf(path){const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/vishar-mcp-production'+path,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15000)});need(r.ok,'runtime unavailable');const j=await r.json();need(j.success===true,'runtime unavailable');return j.result;}
    const ds=await cf('/deployments'),active=(ds.deployments??ds)[0],vs=active?.versions;
    need(active?.strategy==='percentage'&&vs?.length===1&&vs[0].percentage===100&&vs[0].version_id==='bbce9c7d-475a-4630-b0fd-3c4ac71a2ef5','active rollback changed');
    const v=await cf('/versions/'+vs[0].version_id),b=v.resources?.bindings;
    need(v.id===vs[0].version_id&&v.annotations?.['workers/commit_sha']==='c0b83dccc94d55058eaf33bc85f54f4c267f402c'&&Array.isArray(b)&&b.length===18,'active version provenance changed');
    const value=n=>{const a=b.filter(x=>x.name===n);need(a.length<=1,'binding ambiguous');return a[0]?.text;};
    need(value('MCP_PRIVATE_IMAGE_PREVIEW_ENABLED')==='false'&&[undefined,'false'].includes(value('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED'))&&value('MCP_PRIVATE_STORED_DERIVATIVE_ENABLED')===undefined&&value('MCP_PRIVATE_IMAGE_MAX_BYTES')==='1048576','preview switches changed');
  }
  await runtime();
  writeFileSync(e.RUNNER_TEMP+'/stored-photo-execute-spent.json',receipt,{flag:'wx',mode:0o600});
  const require=createRequire(import.meta.url), wasm=n=>new WebAssembly.Module(readFileSync(require.resolve(n)));
  const previewer=createImagePreviewer({
    jpegDecoder:{factory:jpegDecoderFactory,module:wasm('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')},
    jpegEncoder:{factory:jpegEncoderFactory,module:wasm('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')},
    webpDecoder:{factory:webpDecoderFactory,module:wasm('@jsquash/webp/codec/dec/webp_dec.wasm')},
  });
  const db=createSupabaseClient(e);
  const before=await db.rpc('service_prepare_completed_enquiry_derivative',selection);
  need(before?.image_id===selection.p_image_id&&before.object_id===selection.p_object_id&&before.version===selection.p_version&&(await custody()).length===0,'source metadata or empty one-use custody refused');
  let produced=null,originalGets=0;
  const guardedFetch=async (url,options)=>{
    if(options?.method==='GET'){
      need(++originalGets===1&&url===DB+'/storage/v1/object/authenticated/crm-files/'+before.path.split('/').map(encodeURIComponent).join('/')&&Date.parse(p.expires_at)>Date.now(),'source GET not exact');
      await soleOwnerRun();
    }
    return fetch(url,options);
  };
  const codec=async (...args)=>{need(produced===null,'codec replay refused');const x=await previewer(...args);const bytes=Buffer.from(x.image.data,'base64');produced={sha256:sha(bytes),byte_size:bytes.length};return x;};
  const ok=await produceCompletedEnquiryDerivative({db,selection,previewer:codec,fetchImpl:guardedFetch});
  need(ok===true&&originalGets===1&&produced&&produced.byte_size>0&&produced.byte_size<=409600,'HOLD: exact ready result unconfirmed; never retry');
  const after=await db.rpc('service_prepare_completed_enquiry_derivative',selection),rows=await custody(),r=rows[0];
  need(JSON.stringify(before)===JSON.stringify(after)&&rows.length===1&&r.state==='ready'&&r.algorithm==='jpeg-wasm-v1'&&r.sha256===produced.sha256&&r.byte_size===produced.byte_size&&r.stored_size===String(produced.byte_size)&&r.mime_type==='image/jpeg'&&UUID.test(r.object_id)&&typeof r.version==='string'&&r.version.length>0&&Number.isFinite(Date.parse(r.updated_at))&&r.same_identity===true,'ready custody or original revision unconfirmed');
  const derivativePath='mcp-enquiry-previews/'+selection.p_image_id+'/'+selection.p_object_id+'/jpeg-wasm-v1/'+produced.sha256+'.jpg';
  const dr=await fetch(DB+'/storage/v1/object/authenticated/crm-files/'+derivativePath,{method:'GET',headers:{...db.authHeaders,accept:'image/jpeg'},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});
  const stored=await readImageBytes(dr,{maxBytes:produced.byte_size});
  need(stored.mimeType==='image/jpeg'&&stored.bytes.byteLength===produced.byte_size&&sha(stored.bytes)===produced.sha256,'stored bytes unconfirmed');
  need(JSON.stringify(rows)===JSON.stringify(await custody())&&JSON.stringify(before)===JSON.stringify(await db.rpc('service_prepare_completed_enquiry_derivative',selection)),'post-read custody drift');
  await runtime();
  console.log('STORED_PHOTO_ONE exact ready custody and unchanged original metadata confirmed; no provider call.');
}
main().catch(()=>{console.error('STORED_PHOTO_ONE HOLD; no automatic retry.');process.exitCode=2;});
