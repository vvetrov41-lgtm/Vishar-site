import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {cleanupStoredEnquiryDerivative,STORED_ALGORITHM} from '../workers/lib/mcp-stored-image.js';
test('late exact object after verified absence, no retry of unknown same identity',async()=>{
  // Synthetic JPEG signature bytes only; this fixture exercises custody/digest,
  // not visual decoding. Actual SQL state assertions are in late-upload-fixture.sql.
  const bytes=Buffer.from([255,216,255,224,1,2,3,4,255,217]);
  const digest=createHash('sha256').update(bytes).digest('hex');
  const path='mcp-enquiry-previews/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/'+STORED_ALGORITHM+'/'+digest+'.jpg';
  const late='33333333-3333-4333-8333-333333333333', unknown='44444444-4444-4444-8444-444444444444';
  const stamp='2027-01-01T00:00:00Z',url='https://exampleproject.supabase.co';
  let state='cleaned', object=null, expired=false, claimed=null, deletes=0, seen=new Set();
  const db={url,authHeaders:{authorization:'Bearer synthetic.service'},rpc:async(name,args)=>{
    assert.equal(args.p_path,path);assert.equal(args.p_sha256,digest);
    if(name==='service_claim_enquiry_derivative_cleanup'){
      if((state==='cleaned'&&!object)||(state==='cleanup'&&!expired)||(object&&seen.has(object)))return {status:'refused'};
      state='cleanup';claimed=object;if(object)seen.add(object);
      return {status:'claimed',path,sha256:digest,byte_size:bytes.length,object_id:object,updated_at:object?stamp:null};
    }
    if(name==='service_verify_enquiry_derivative_cleanup')return object===claimed&&args.p_object_id===object&&args.p_updated_at===stamp;
    assert.equal(name,'service_confirm_enquiry_derivative_cleanup');
    if(object)return {status:'refused'};
    state='cleaned';return {status:'cleaned'};
  }};
  let uncertain=false;
  const fetchImpl=async(u,o)=>{
    assert.equal(o.headers.authorization,'Bearer synthetic.service');
    if(o.method==='GET'){assert.equal(u,url+'/storage/v1/object/authenticated/crm-files/'+path);return new Response(bytes,{headers:{'content-type':'image/jpeg'}});}
    assert.equal(o.method,'DELETE');assert.equal(u,url+'/storage/v1/object/crm-files/'+path);deletes++;
    if(uncertain)return new Response('{}',{status:503});
    object=null;return new Response('{}');
  };
  const run=()=>cleanupStoredEnquiryDerivative({db,path,digest,fetchImpl});
  assert.equal(await run(),false); assert.equal(deletes,0);
  object=late;assert.equal(await run(),true);assert.equal(deletes,1);
  assert.equal(await run(),false);assert.equal(deletes,1);
  object=unknown;uncertain=true;assert.equal(await run(),false);assert.equal(deletes,2);
  expired=true;assert.equal(await run(),false);assert.equal(deletes,2);
  object=null;assert.equal(await run(),true);assert.equal(deletes,2);
  assert.equal(await run(),false);assert.equal(deletes,2);
});
