import test from 'node:test';
import assert from 'node:assert/strict';
import {runMetaInboundCapture,metaCaptureScopes} from './muse-meta-capture.js';
const a='a1111111-1111-4111-8111-111111111111',b='a2222222-2222-4222-8222-222222222222';
const env={VISHAR_ENVIRONMENT:'production',MUSE_META_CAPTURE_ENABLED:'true',MUSE_META_CAPTURE_ARTIST_IDS:a+','+b};
test('disabled by default and staging never calls the backend',async()=>{
 for(const e of [{},{...env,VISHAR_ENVIRONMENT:'staging'},{...env,MUSE_META_CAPTURE_ENABLED:'false'},{...env,MUSE_META_CAPTURE_ENABLED:true}]){
  assert.deepEqual(await runMetaInboundCapture(e,{rpc:async()=>assert.fail('unexpected backend call')}),{state:'disabled'});
 }
});
test('explicit valid unique artist IDs required; no discovered/default scope',async()=>{
 for(const ids of [undefined,'',a+','+a,a+','+b+','+a,a+',',a.toUpperCase(),'all']){
  assert.equal(metaCaptureScopes({...env,MUSE_META_CAPTURE_ARTIST_IDS:ids}).state,'review_required');
  assert.equal((await runMetaInboundCapture({...env,MUSE_META_CAPTURE_ARTIST_IDS:ids},{rpc:async()=>assert.fail('unexpected backend call')})).reason,'scope_invalid');
 }
});
test('exact RPC per artist/channel, only counts leave module',async()=>{
 const calls=[];
 const r=await runMetaInboundCapture(env,{rpc:async(name,args)=>{calls.push([name,args]);return {state:'captured',count:2,coverage:'partial'};}});
 assert.deepEqual(calls,[a,b].flatMap(artist=>['whatsapp','instagram'].map(channel=>['service_capture_muse_meta_refs',{p_artist:artist,p_channel:channel,p_limit:20}])));
 assert.deepEqual(r,{state:'completed',coverage:'partial',attempted:4,captured:8,disabled:0,failed:0});
});
test('failure isolated, malformed receipts fail closed, no retry or provider details',async()=>{
 let n=0;
 const r=await runMetaInboundCapture(env,{rpc:async()=>{n++;if(n===1)throw Error('private diagnostic');if(n===2)return {state:'disabled'};if(n===3)return {state:'captured',count:21,coverage:'partial'};return {state:'captured',count:1,coverage:'partial'};}});
 assert.equal(n,4);assert.deepEqual(r,{state:'review_required',coverage:'partial',attempted:4,captured:1,disabled:1,failed:2});
});
test('no false complete coverage or accidental payload fields',async()=>{
 for(const value of [{state:'captured',count:0,coverage:'fresh'},{state:'captured',count:0,coverage:'partial',body:'synthetic'},{state:'disabled',extra:true}]){
  const r=await runMetaInboundCapture({...env,MUSE_META_CAPTURE_ARTIST_IDS:a},{rpc:async()=>value});
  assert.equal(r.failed,2);assert.equal(r.captured,0);assert.equal(r.coverage,'partial');
 }
});
