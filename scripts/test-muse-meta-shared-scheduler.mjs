import test from 'node:test';
import assert from 'node:assert/strict';
import {createProductionScheduler} from '../workers/telegram-production-scheduler.js';

const artist='a1111111-1111-4111-8111-111111111111';
const config={VISHAR_ENVIRONMENT:'production',MUSE_META_CAPTURE_ENABLED:'true',
 MUSE_META_CAPTURE_ARTIST_IDS:artist,SUPABASE_URL:'https://example.supabase.co',
 SUPABASE_SERVICE_ROLE_KEY:'unit-test-key-with-no-production-access'};
test('actual scheduler: explicit opt-in, exact backend RPCs and isolated failure',async()=>{
 const previous=globalThis.fetch;
 const calls=[],siblings=[];
 const base={fetch(){},scheduled(_c,_e,ctx){ctx.waitUntil(Promise.resolve(siblings.push('base')));}};
 const scheduler=createProductionScheduler(base);
 function tick(env){let settled;scheduler.scheduled({},env,{waitUntil(p){settled=p;}});return settled;}
 try{
  globalThis.fetch=async(url,init)=>{
   calls.push([String(url),JSON.parse(init.body)]);
   assert.equal(init.method,'POST');
   return Response.json({state:'captured',count:1,coverage:'partial'});
  };
  await tick({...config,MUSE_META_CAPTURE_ENABLED:undefined});
  await tick({...config,VISHAR_ENVIRONMENT:'staging'});
  assert.equal(calls.length,0);
  await tick(config);
  assert.deepEqual(calls,['whatsapp','instagram'].map(p_channel=>[
    'https://example.supabase.co/rest/v1/rpc/service_capture_muse_meta_refs',
    {p_artist:artist,p_channel,p_limit:20}
  ]));
  calls.length=0;
  globalThis.fetch=async(url,init)=>{
   calls.push(JSON.parse(init.body).p_channel);
   if(calls.length===1)throw Error('synthetic network failure');
   return Response.json({state:'disabled'});
  };
  await assert.rejects(tick(config),e=>e.code==='muse_meta_capture_failed');
  assert.deepEqual(calls,['whatsapp','instagram']);
  assert.equal(siblings.length,4);
  calls.length=0;
  await assert.rejects(tick({...config,MUSE_META_CAPTURE_ARTIST_IDS:'all'}),e=>e.code==='muse_meta_capture_failed');
  assert.equal(calls.length,0);
 }finally{globalThis.fetch=previous;}
});
