// A stored derivative is a distinct immutable object, never an original.
// No external URL, runtime resize, model or credential creation.
import { McpImageContentError, readImageBytes } from './mcp-image-content.js';
import { base64 } from './mcp-image-preview.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
export const STORED_JPEG_CAP = 400 * 1024;
export const STORED_ORIGINAL_CAP = 1024 * 1024;
export const STORED_ALGORITHM = "jpeg-wasm-v1";
const unavailable = () => new McpImageContentError('image_unavailable');
const sha = async b => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), x => x.toString(16).padStart(2,'0')).join('');
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const pathFor = (imageId,objectId,digest) => 'mcp-enquiry-previews/'+imageId+'/'+objectId+'/'+STORED_ALGORITHM+'/'+digest+'.jpg';
const valid = (r,imageId,original) => r && Object.keys(r).length===8 && r.algorithm===STORED_ALGORITHM && r.bucket==='crm-files' &&
  r.mime_type==='image/jpeg' && Number.isSafeInteger(r.byte_size) && r.byte_size>0 && r.byte_size<=STORED_JPEG_CAP &&
  UUID.test(r.object_id) && typeof r.updated_at==='string' && Number.isFinite(Date.parse(r.updated_at)) &&
  HEX.test(r.sha256) && r.path===pathFor(imageId,original.object_id,r.sha256);

export async function readStoredEnquiryDerivative({supabaseUrl,headers,args,original,resolveOriginal,fetchImpl}) {
  if (original.byte_size<=STORED_ORIGINAL_CAP || !UUID.test(args.p_image_id) || !UUID.test(original.object_id) || !original.version) throw unavailable();
  const resolve = async () => {
    const r=await fetchImpl(supabaseUrl+'/rest/v1/rpc/gpt_resolve_stored_enquiry_derivative',{
      method:'POST',headers:{...headers,'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify(args),redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});
    if (r.status!==200 || r.redirected || !r.body) throw unavailable();
    const reader=r.body.getReader();let text='',n=0;const decoder=new TextDecoder('utf8',{fatal:true});
    try {
      while(true){const x=await reader.read();if(x.done)break;n+=x.value.byteLength;if(n>4096)throw unavailable();text+=decoder.decode(x.value,{stream:true});}
      const value=JSON.parse(text+decoder.decode());
      if(!valid(value,args.p_image_id,original))throw unavailable();
      return value;
    } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
  };
  const derivative=await resolve();
  const path=derivative.path.split('/').map(encodeURIComponent).join('/');
  const r=await fetchImpl(supabaseUrl+'/storage/v1/object/authenticated/crm-files/'+path,{
    method:'GET',headers:{...headers,accept:'image/jpeg'},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});
  const {mimeType,bytes}=await readImageBytes(r,{maxBytes:derivative.byte_size});
  if(mimeType!=='image/jpeg'||bytes.length!==derivative.byte_size||await sha(bytes)!==derivative.sha256)throw unavailable();
  if(!same(original,await resolveOriginal())||!same(derivative,await resolve()))throw unavailable();
  return {image:{type:'image',mimeType,data:base64(bytes)},representation:{representation:'preview',
    source:{mime_type:original.mime_type,byte_size:original.byte_size},preview:{mime_type:mimeType,byte_size:bytes.length},
    note:'Stored reduced JPEG; original unchanged. Fine detail may be lost.'}};
}

// Invoked only inside the existing leased reference-image job, never by the MCP
// read token. No new job, model invocation or provider fetch. Confirm exact
// current original revision from DB before and after using already-read bytes.
async function storeDerivative({db,mimeType,sourceBase64,previewer,fetchImpl=fetch,prepared,reserve,finalize}) {
  if(!previewer||!prepared||!UUID.test(prepared.image_id)||!UUID.test(prepared.object_id)||
     !prepared.version||!Number.isSafeInteger(prepared.byte_size)||prepared.byte_size<=STORED_ORIGINAL_CAP||prepared.byte_size>4*1024*1024||
     prepared.algorithm!==STORED_ALGORITHM||prepared.mime_type!==mimeType||!/^[A-Za-z0-9+/]*={0,2}$/.test(sourceBase64)||sourceBase64.length>6*1024*1024)return false;
  const bytes=Uint8Array.from(atob(sourceBase64),c=>c.charCodeAt(0));
  if(bytes.length!==prepared.byte_size)return false;
  const made=await previewer(bytes,mimeType,{maxBytes:STORED_JPEG_CAP});
  const jpg=Uint8Array.from(atob(made.image.data),c=>c.charCodeAt(0));
  if(made.image.mimeType!=='image/jpeg'||jpg.length<4||jpg.length>STORED_JPEG_CAP||jpg[0]!==255||jpg[1]!==216)return false;
  const digest=await sha(jpg),path=pathFor(prepared.image_id,prepared.object_id,digest);
  const plan=await reserve({p_original:prepared,p_sha256:digest,p_byte_size:jpg.length});
  if(plan?.path!==path||!['upload','ready'].includes(plan.status))return false;
  if(plan.status==='ready')return true;
  const response=await fetchImpl(db.url+'/storage/v1/object/crm-files/'+path,{
    method:'POST',headers:{...db.authHeaders,'Content-Type':'image/jpeg','Cache-Control':'private, max-age=0, no-store','x-upsert':'false'},
    body:jpg,redirect:'manual',signal:AbortSignal.timeout(30000)});
  // No overwrite, delete, or blind retry after uncertain upload. Existing
  // reserved record remains inaccessible. Later owner reconciliation exact only.
  if(!response.ok || response.redirected)return false;
  return (await finalize({p_original:prepared,p_sha256:digest,p_byte_size:jpg.length}))?.status==='ready';
}


export async function storeLeasedEnquiryDerivative(input) {
  const {db,job}=input,scope={p_job_id:job.job_id,p_lease_token:job.lease_token};
  return storeDerivative({...input,reserve:x=>db.rpc('service_reserve_enquiry_derivative',{...scope,...x}),
    finalize:x=>db.rpc('service_finalize_enquiry_derivative',{...scope,...x})});
}

// Owner-operated, one exact completed reference; no model, job requeue,
// provider call, scheduler or user-token write. Existing backend db only.
// Caller must provide exact known original UUID/version and parent/file IDs.
export async function produceCompletedEnquiryDerivative({db,selection,previewer,fetchImpl=fetch}) {
  if(!selection||Object.keys(selection).length!==4||!UUID.test(selection.p_enquiry_id)||
     !UUID.test(selection.p_image_id)||!UUID.test(selection.p_object_id)||
     typeof selection.p_version!=='string'||!selection.p_version||selection.p_version.length>128||
     !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(db.url)||!previewer)return false;
  const prepared=await db.rpc('service_prepare_completed_enquiry_derivative',selection);
  const match=prepared&&prepared.image_id===selection.p_image_id&&prepared.object_id===selection.p_object_id&&
    prepared.version===selection.p_version&&prepared.algorithm===STORED_ALGORITHM&&
    Number.isSafeInteger(prepared.byte_size)&&prepared.byte_size>STORED_ORIGINAL_CAP&&prepared.byte_size<=4*1024*1024&&
    typeof prepared.path==='string'&&new RegExp('^clients/[0-9a-f-]{36}/enquiries/'+selection.p_enquiry_id+'/references/'+selection.p_image_id+'\\.(jpg|jpeg|png|webp)$').test(prepared.path);
  if(!match)return false;
  const path=prepared.path.split('/').map(encodeURIComponent).join('/');
  const response=await fetchImpl(db.url+'/storage/v1/object/authenticated/crm-files/'+path,{
    method:'GET',headers:{...db.authHeaders,accept:prepared.mime_type},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});
  const {bytes,mimeType}=await readImageBytes(response,{maxBytes:prepared.byte_size});
  if(bytes.length!==prepared.byte_size||mimeType!==prepared.mime_type)return false;
  return storeDerivative({db,mimeType,sourceBase64:base64(bytes),previewer,fetchImpl,prepared,
    reserve:x=>db.rpc('service_reserve_completed_enquiry_derivative',{...selection,...x}),
    finalize:x=>db.rpc('service_finalize_completed_enquiry_derivative',{...selection,...x})});
}

// Exact one owner-selected orphan/stale derivative. Claim permanently fences
// read/finalize; unknown cleanup is not retried. Existing Storage DELETE path,
// never touches original bytes, verifies derivative digest before deletion.
export async function cleanupStoredEnquiryDerivative({db,path,digest,fetchImpl=fetch}) {
  if(typeof path!=='string'||!HEX.test(digest)||!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(db.url))return false;
  const segments=path.split('/');
  if(segments.length!==5||segments[0]!=='mcp-enquiry-previews'||!UUID.test(segments[1])||!UUID.test(segments[2])||
     segments[3]!==STORED_ALGORITHM||segments[4]!==digest+'.jpg')return false;
  const args={p_path:path,p_sha256:digest};
  const claim=await db.rpc('service_claim_enquiry_derivative_cleanup',args);
  if(claim?.status!=='claimed'||claim.path!==path||claim.sha256!==digest||!Number.isSafeInteger(claim.byte_size)||
     claim.byte_size<1||claim.byte_size>STORED_JPEG_CAP)return false;
  if(claim.object_id!==null) {
    if(!UUID.test(claim.object_id)||typeof claim.updated_at!=='string')return false;
    const escaped=segments.map(encodeURIComponent).join('/');
    const response=await fetchImpl(db.url+'/storage/v1/object/authenticated/crm-files/'+escaped,{
      method:'GET',headers:{...db.authHeaders,accept:'image/jpeg'},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});
    const {bytes,mimeType}=await readImageBytes(response,{maxBytes:claim.byte_size});
    if(mimeType!=='image/jpeg'||bytes.length!==claim.byte_size||await sha(bytes)!==digest)return false;
    if(await db.rpc('service_verify_enquiry_derivative_cleanup',{...args,p_object_id:claim.object_id,p_updated_at:claim.updated_at})!==true)return false;
    const deleted=await fetchImpl(db.url+'/storage/v1/object/crm-files/'+escaped,{
      method:'DELETE',headers:db.authHeaders,redirect:'manual',signal:AbortSignal.timeout(30000)});
    if(!deleted.ok||deleted.redirected)return false;
  }
  return (await db.rpc('service_confirm_enquiry_derivative_cleanup',args))?.status==='cleaned';
}
