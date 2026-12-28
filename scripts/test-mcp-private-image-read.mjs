import test from 'node:test';
import assert from 'node:assert/strict';
import {readPrivateMcpImage} from '../workers/lib/mcp-private-image-read.js';
const parent='11111111-1111-4111-8111-111111111111', id='22222222-2222-4222-8222-222222222222';
const owner='33333333-3333-4333-8333-333333333333';
const object='44444444-4444-4444-8444-444444444444';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const config={supabaseUrl:'https://exampleproject.supabase.co',publishableKey:'sb_publishable_synthetic',accessToken:'actor.synthetic.jwt',source:'enquiry',parentId:parent,imageId:id,maxBytes:1024};
const locator={bucket:'crm-files',path:'clients/'+owner+'/enquiries/'+parent+'/references/'+id+'.png',mime_type:'image/png',byte_size:png.length,object_id:object,updated_at:'2026-12-14T11:00:00Z',version:'v1'};
const unavailable = promise=>assert.rejects(promise,e=>e.code==='image_unavailable'&&e.message==='The original CRM image is unavailable.');
function port({first=locator,second=first,storageStatus=200,bytes=png,mime='image/png'}={}){
 const calls=[];
 const fetcher=async(url,options)=>{
   calls.push({url,options});
   assert.equal(options.headers.authorization,'Bearer actor.synthetic.jwt');
   assert.equal(options.headers.apikey,'sb_publishable_synthetic');
   assert.equal(options.redirect,'manual');
   assert.equal(options.cache,'no-store');
   if(url.endsWith('/rpc/gpt_resolve_private_image')){
     const v=calls.length===1?first:second;
     return typeof v==='number'?new Response('private error',{status:v}):Response.json(v);
   }
   return new Response(bytes,{status:storageStatus,headers:{'content-type':mime}});
 };
 return {calls,fetcher};
}
test('one actor token, fixed private Storage GET, recheck, original bytes',async()=>{
 const p=port();
 const result=await readPrivateMcpImage(config,p.fetcher);
 assert.equal(result.type,'image');assert.deepEqual(Buffer.from(result.data,'base64'),png);
 assert.equal(p.calls.length,3);
 assert.equal(p.calls[1].url,config.supabaseUrl+'/storage/v1/object/authenticated/'+locator.bucket+'/'+locator.path);
 assert.equal(p.calls[1].options.method,'GET');
 for(const c of [p.calls[0],p.calls[2]]) assert.deepEqual(JSON.parse(c.options.body),{p_source:'enquiry',p_parent_id:parent,p_image_id:id});
});
test('project and stored message use only canonical paths',async()=>{
 for(const [source,entry] of [['project',{...locator,path:'clients/'+owner+'/projects/'+parent+'/healed/'+id+'.png'}],['message',{...locator,bucket:'communication-media',path:'artists/'+owner+'/messages/'+id+'.png'}]]){
   const p=port({first:entry});assert.equal((await readPrivateMcpImage({...config,source},p.fetcher)).data,png.toString('base64'));
 }
});
test('wrong source, invalid ID, secret key or URL fail before network',async()=>{
 for(const patch of [{source:'gmail'},{source:'client'},{parentId:'../'},{imageId:'x'},{supabaseUrl:'https://attacker.example'},{publishableKey:'sb_secret_hidden'},{maxBytes:0}]){
   const p=port();await unavailable(readPrivateMcpImage({...config,...patch},p.fetcher));assert.equal(p.calls.length,0);
 }
});
test('resolver refusals never fetch Storage',async()=>{
 for(const first of [401,403,404,500,null,[]]){
   const p=port({first});await unavailable(readPrivateMcpImage(config,p.fetcher));assert.equal(p.calls.length,1);
 }
});
test('invalid or misdirected locator never fetches Storage',async()=>{
 for(const patch of [{bucket:'other'},{path:'https://attacker.example/x.png'},{path:locator.path.replace(parent,owner)},{path:locator.path.replace(id,owner)},{path:locator.path.replace('/references/','/../')},{mime_type:'image/jpeg'},{byte_size:0},{object_id:'x'},{extra:'secret'}]){
   const p=port({first:{...locator,...patch}});await unavailable(readPrivateMcpImage(config,p.fetcher));assert.equal(p.calls.length,1);
 }
});
test('configured cap rejects oversize without Storage call',async()=>{
 const p=port();await assert.rejects(readPrivateMcpImage({...config,maxBytes:1},p.fetcher),e=>e.code==='image_too_large');assert.equal(p.calls.length,1);
});
test('Storage denial, wrong MIME and short bytes are unavailable',async()=>{
 for(const args of [{storageStatus:403},{mime:'image/jpeg'},{bytes:png.subarray(0,12)}]){
   const p=port(args);await unavailable(readPrivateMcpImage(config,p.fetcher));assert.equal(p.calls.length,2);
 }
});
test('post-download reauthorization, changed object or manifest refuses image',async()=>{
 for(const second of [403,{...locator,version:'v2'},{...locator,object_id:owner},{...locator,updated_at:'2026-12-14T11:01:00Z'},{...locator,byte_size:png.length+1}]){
   const p=port({second});await unavailable(readPrivateMcpImage(config,p.fetcher));assert.equal(p.calls.length,3);
 }
});
test('metadata response bounded and upstream exception hidden',async()=>{
 await unavailable(readPrivateMcpImage(config,async()=>Response.json({data:'x'.repeat(5000)})));
 await unavailable(readPrivateMcpImage(config,async()=>{throw Error('private credential details');}));
});

test('redirects from resolver or storage fail closed without following Location',async()=>{
 for(const stage of ['resolver','storage','recheck']){
  const p=port(); let count=0;
  const fetcher=async(url,options)=>{
   count++; assert.equal(options.redirect,'manual');
   if(count===({resolver:1,storage:2,recheck:3})[stage]) return new Response(null,{status:302,headers:{location:'https://untrusted.example/secret'}});
   return p.fetcher(url,options);
  };
  await unavailable(readPrivateMcpImage(config,fetcher));
  assert.equal(count,({resolver:1,storage:2,recheck:3})[stage]);
 }
});
