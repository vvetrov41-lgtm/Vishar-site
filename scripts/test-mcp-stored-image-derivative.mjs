import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createImagePreviewer} from '../workers/lib/mcp-image-preview.js';
import {storeLeasedEnquiryDerivative,produceCompletedEnquiryDerivative,cleanupStoredEnquiryDerivative,STORED_JPEG_CAP,STORED_ALGORITHM} from '../workers/lib/mcp-stored-image.js';
import {readPrivateMcpImage,createImageLease} from '../workers/lib/mcp-private-image-read.js';
const require=createRequire(import.meta.url);
const sharp=require('sharp');
const wasm=n=>new WebAssembly.Module(fs.readFileSync(require.resolve(n)));
const module=async n=> (await import(n)).default;
const previewer=createImagePreviewer({
 jpegDecoder:{factory:await module('@jsquash/jpeg/codec/dec/mozjpeg_dec.js'),module:wasm('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')},
 jpegEncoder:{factory:await module('@jsquash/jpeg/codec/enc/mozjpeg_enc.js'),module:wasm('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm')},
 webpDecoder:{factory:await module('@jsquash/webp/codec/dec/webp_dec.js'),module:wasm('@jsquash/webp/codec/dec/webp_dec.wasm')}
});
const parent='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',
 owner='33333333-3333-4333-8333-333333333333',originalId='44444444-4444-4444-8444-444444444444',
 derivativeId='55555555-5555-4555-8555-555555555555',stamp='2027-01-01T00:00:00Z';
const url='https://exampleproject.supabase.co';
const config={supabaseUrl:url,publishableKey:'synthetic.public',accessToken:'synthetic.actor.jwt',source:'enquiry',parentId:parent,imageId:id,maxBytes:1048576,storedDerivative:true};
test('actual bounded JPEG store, immutable selection, same actor read and deny stale/revoked original',async()=>{
 const raw=Buffer.alloc(640*640*3);let state=2463534242;
 for(let i=0;i<raw.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;raw[i]=state&255;}
 const png=await sharp(raw,{raw:{width:640,height:640,channels:3}}).png().toBuffer();
 assert.ok(png.length>1048576 && png.length<4194304);
 const path='clients/'+owner+'/enquiries/'+parent+'/references/'+id+'.png';
 const original={bucket:'crm-files',path,mime_type:'image/png',byte_size:png.length,object_id:originalId,updated_at:stamp,version:'v1'};
 const prepared={algorithm:STORED_ALGORITHM,image_id:id,path,object_id:originalId,updated_at:stamp,version:'v1',byte_size:png.length,mime_type:'image/png'};
 let derivative=null,jpeg=null,uploadCount=0,ready=false;
 const db={url,authHeaders:{authorization:'Bearer synthetic.service'},rpc:async(name,args)=>{
   assert.deepEqual(args.p_original,prepared);
   const p='mcp-enquiry-previews/'+id+'/'+originalId+'/'+STORED_ALGORITHM+'/'+args.p_sha256+'.jpg';
   if(name==='service_reserve_enquiry_derivative'){
     if(ready)return {status:'ready',path:p};
     derivative={algorithm:STORED_ALGORITHM,bucket:'crm-files',path:p,mime_type:'image/jpeg',byte_size:args.p_byte_size,object_id:derivativeId,updated_at:stamp,sha256:args.p_sha256};
     return {status:'upload',path:p};
   }
   assert.equal(name,'service_finalize_enquiry_derivative');ready=true;return {status:'ready'};
 }};
 const upload=async(u,opts)=>{assert.equal(u,url+'/storage/v1/object/crm-files/'+derivative.path);assert.equal(opts.headers['x-upsert'],'false');
   assert.equal(opts.headers.authorization,'Bearer synthetic.service');jpeg=Buffer.from(opts.body);uploadCount++;return new Response('{}');};
 const input={db,job:{job_id:'fixture',lease_token:'lease'},mimeType:'image/png',sourceBase64:png.toString('base64'),previewer,prepared,fetchImpl:upload};
 assert.equal(await storeLeasedEnquiryDerivative(input),true);
 assert.equal(uploadCount,1);assert.equal((await sharp(jpeg).metadata()).format,'jpeg');assert.ok(jpeg.length<=STORED_JPEG_CAP);
 // Recheck selection without a second decode, using exact already-produced bytes.
 assert.equal(await storeLeasedEnquiryDerivative({...input,previewer:async()=>({image:{mimeType:'image/jpeg',data:jpeg.toString('base64')}})}),true);
 assert.equal(uploadCount,1);
 const selection={p_enquiry_id:parent,p_image_id:id,p_object_id:originalId,p_version:'v1'};
 const completedDb={...db,rpc:async(name,args)=>{
   if(name==='service_prepare_completed_enquiry_derivative'){assert.deepEqual(args,selection);return prepared;}
   assert.equal(name,'service_reserve_completed_enquiry_derivative');assert.deepEqual(args.p_original,prepared);
   return {status:'ready',path:derivative.path};
 }};
 assert.equal(await produceCompletedEnquiryDerivative({db:completedDb,selection,previewer:async()=>({image:{mimeType:'image/jpeg',data:jpeg.toString('base64')}}),
   fetchImpl:async(u,o)=>{assert.equal(u,url+'/storage/v1/object/authenticated/crm-files/'+path);assert.equal(o.method,'GET');return new Response(png,{headers:{'content-type':'image/png'}});}}),true);
 let mode='allow',reads=0,originalReads=0;
 const fetcher=async(u,o)=>{
   assert.equal(o.headers.authorization,'Bearer synthetic.actor.jwt');assert.equal(o.redirect,'manual');
   if(u.endsWith('/rpc/gpt_resolve_private_image')){
      originalReads++;
      if(mode==='deny')return new Response('{}',{status:403});
      return Response.json(mode==='stale'&&originalReads>1?{...original,version:'v2'}:original);
   }
   if(u.endsWith('/rpc/gpt_resolve_stored_enquiry_derivative'))return Response.json(derivative);
   assert.equal(u,url+'/storage/v1/object/authenticated/crm-files/'+derivative.path);
   reads++;return new Response(jpeg,{headers:{'content-type':'image/jpeg'}});
 };
 const lease=createImageLease(),held=async()=>{try{return await readPrivateMcpImage({...config,lease},fetcher);}finally{lease.release();}};
 const result=await held();
 assert.equal(result.image.type,'image');assert.equal(result.image.data,jpeg.toString('base64'));assert.equal(result.representation.representation,'preview');
 assert.equal(reads,1);
 mode='deny';originalReads=0;await assert.rejects(held(),e=>e.code==='image_unavailable');assert.equal(reads,1);
 mode='stale';originalReads=0;await assert.rejects(held(),e=>e.code==='image_unavailable');
 mode='allow';originalReads=0;await assert.rejects(readPrivateMcpImage({...config,storedDerivative:false},fetcher),e=>e.code==='image_too_large');
 const other=createImageLease();other.acquire();
 try {await assert.rejects(held(),e=>e.code==='image_busy');}finally{other.release();}
 mode='allow';originalReads=0;
 await assert.rejects(readPrivateMcpImage({...config,maxBytes:900000,lease},fetcher),e=>e.code==='image_too_large');
 let deleted=0,verified=false,confirmed=false;
 const cleanupDb={...db,rpc:async(name,args)=>{
   assert.equal(args.p_path,derivative.path);assert.equal(args.p_sha256,derivative.sha256);
   if(name==='service_claim_enquiry_derivative_cleanup')return {status:'claimed',path:derivative.path,sha256:derivative.sha256,byte_size:jpeg.length,object_id:derivativeId,updated_at:stamp};
   if(name==='service_verify_enquiry_derivative_cleanup'){assert.equal(args.p_object_id,derivativeId);verified=true;return true;}
   assert.equal(name,'service_confirm_enquiry_derivative_cleanup');assert.equal(deleted,1);confirmed=true;return {status:'cleaned'};
 }};
 assert.equal(await cleanupStoredEnquiryDerivative({db:cleanupDb,path,digest:derivative.sha256,fetchImpl:async()=>{throw Error('original path must not be read/deleted');}}),false);
 assert.equal(await cleanupStoredEnquiryDerivative({db:cleanupDb,path:derivative.path,digest:derivative.sha256,fetchImpl:async(u,o)=>{
   if(o.method==='GET'){assert.equal(u,url+'/storage/v1/object/authenticated/crm-files/'+derivative.path);return new Response(jpeg,{headers:{'content-type':'image/jpeg'}});}
   assert.equal(o.method,'DELETE');assert.ok(verified);assert.equal(u,url+'/storage/v1/object/crm-files/'+derivative.path);deleted++;return new Response('{}');
 }}),true);assert.equal(confirmed,true);
});
