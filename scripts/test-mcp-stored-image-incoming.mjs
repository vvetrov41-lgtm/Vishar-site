// One synthetic automatic-ingestion contract fixture. No external fetch/model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import {processCrmAgentJob,storedDerivativeCutoff} from '../workers/lib/crm-agent.js';
const id='11111111-1111-4111-8111-111111111111',lease='22222222-2222-4222-8222-222222222222',
  imageId='33333333-3333-4333-8333-333333333333',objectId='44444444-4444-4444-8444-444444444444';
const url='https://exampleproject.supabase.co',path=`clients/${id}/enquiries/${lease}/references/${imageId}.jpg`;
const cutoff='2027-01-01T20:06:00.000Z';
const env={VISHAR_ENVIRONMENT:'production',CRM_AGENT_ENABLED:'true',CRM_AGENT_VISION_ENABLED:'true',
  CRM_STORED_ENQUIRY_DERIVATIVE_ENABLED:'true',CRM_STORED_ENQUIRY_DERIVATIVE_CLEANUP_ENABLED:'true',CRM_STORED_ENQUIRY_DERIVATIVE_RECEIVED_AFTER:cutoff};
const source=new Uint8Array(1048577), jpeg=new Uint8Array([255,216,255,217]);
const digest=createHash('sha256').update(jpeg).digest('hex'),derivativePath=`mcp-enquiry-previews/${imageId}/${objectId}/jpeg-wasm-v1/${digest}.jpg`;
const original={algorithm:'jpeg-wasm-v1',image_id:imageId,path,object_id:objectId,updated_at:cutoff,version:'fixture-v1',byte_size:source.length,mime_type:'image/jpeg'};
const model={ok:true,provider:'workers_ai',model:'synthetic',json:{image_kind:'photograph_of_skin',existing_tattoo_visible:true,body_area:'forearm',subjects:['fixture'],composition:'fixture',palette:'fixture',quality_limitations:[],summary:'Synthetic reference fixture.'}};

test('only unregistered newly received oversized reference reaches existing derivative store; ordinary vision unchanged',async()=>{
 let prepares=0,codecCalls=0,uploads=0,originalReads=0,visionCalls=0,ready=false,old=false;
 const db={url,authHeaders:{authorization:'Bearer synthetic'},rpc:async(name,args)=>{
   if(name==='service_prepare_new_enquiry_derivative'){prepares++;assert.deepEqual(args,{p_job_id:id,p_lease_token:lease,p_received_after:cutoff});return old||ready?null:original;}
   if(name==='service_reserve_enquiry_derivative'){assert.equal(args.p_original,original);assert.equal(args.p_sha256,digest);assert.equal(args.p_byte_size,jpeg.length);return {status:'upload',path:derivativePath};}
   if(name==='service_finalize_enquiry_derivative'){assert.equal(args.p_original,original);ready=true;return {status:'ready'};}
   if(name==='service_complete_reference_image_job')return {status:'succeeded'};
   if(name==='service_record_ai_run')return null;
   throw Error('Unexpected RPC '+name);
 }};
 const deps={supabase:db,storage:{createSignedUrl:async p=>{assert.equal(p,path);return `${url}/synthetic-private`; }},
   fetchImpl:async(u,o)=>{if(o.method==='GET'){assert.equal(u,`${url}/synthetic-private`);originalReads++;return new Response(source);}
     assert.equal(u,`${url}/storage/v1/object/crm-files/${derivativePath}`);assert.equal(o.method,'POST');assert.equal(o.headers['x-upsert'],'false');assert.deepEqual(o.body,jpeg);uploads++;return new Response('{}');},
   storedImagePreviewer:async(b,m,o)=>{codecCalls++;assert.equal(b.length,source.length);assert.equal(m,'image/jpeg');assert.equal(o.maxBytes,409600);return {image:{mimeType:'image/jpeg',data:Buffer.from(jpeg).toString('base64')}};},
   runTask:async()=>{visionCalls++;return model;}};
 const run=async(e=env,byte_size=source.length)=>processCrmAgentJob(e,{job_id:id,lease_token:lease,job_type:'analyze_reference_image',input:{storage_path:path,mime_type:'image/jpeg',byte_size}},deps);
 assert.equal(storedDerivativeCutoff(env),cutoff);
 for(const e of [{...env,CRM_STORED_ENQUIRY_DERIVATIVE_RECEIVED_AFTER:undefined},{...env,CRM_STORED_ENQUIRY_DERIVATIVE_RECEIVED_AFTER:'2026-12-31T00:00:00.000Z'},{...env,CRM_STORED_ENQUIRY_DERIVATIVE_CLEANUP_ENABLED:'false'}]){assert.equal(storedDerivativeCutoff(e),null);assert.equal((await run(e)).outcome,'succeeded');}
 assert.equal(prepares,0);assert.equal(codecCalls,0);assert.equal(uploads,0);
 assert.equal((await run(env,1048576)).outcome,'succeeded');assert.equal(prepares,0);
 old=true;assert.equal((await run()).outcome,'succeeded');assert.equal(prepares,1);assert.equal(codecCalls,0);
 old=false;assert.equal((await run()).outcome,'succeeded');assert.equal(prepares,2);assert.equal(codecCalls,1);assert.equal(uploads,1);assert.ok(ready);
 assert.equal((await run()).outcome,'succeeded');assert.equal(prepares,3);assert.equal(codecCalls,1);assert.equal(uploads,1);
 assert.equal(originalReads,7);assert.equal(visionCalls,7);
});
