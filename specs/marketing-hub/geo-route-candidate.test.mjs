// One focused branch-only gateway test: real parser/merge + local fake Auth/RPC.
// Not PG17, live session, production proof or a second service.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {handleGeoImportCandidate} from '../../workers/routes/marketing-geo-import-candidate.mjs';
const text=await readFile(new URL('../../scripts/fixtures/geo-hub-export-v1.synthetic.json',import.meta.url),'utf8');
const doc=JSON.parse(text);
const actor='11111111-1111-4111-8111-111111111111',artist='22222222-2222-4222-8222-222222222222';
const env={MARKETING_GEO_IMPORT_ENABLED:'true',SUPABASE_URL:'https://synthetic-test.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SECRET_KEY:'sb_secret_synthetic',
  PUBLIC_WRITE_RATE_LIMIT:{limit:async({key})=>{assert.ok(['geo-import:'+actor,'geo-import-ip:192.0.2.1'].includes(key));return {success:true};}}};
let auth=0,snap=0,commit=0,uncertain=false;
const fetchImpl=async(url,opts)=>{
  assert.equal(opts.redirect,'manual');
  if(url.endsWith('/auth/v1/user')){auth++;assert.equal(opts.headers.apikey,env.SUPABASE_PUBLISHABLE_KEY);assert.ok(opts.headers.Authorization.startsWith('Bearer '));return Response.json({id:actor,role:'authenticated',is_anonymous:false});}
  const args=JSON.parse(opts.body);assert.equal(args.p_actor,actor);assert.equal(args.p_artist,artist);assert.equal(args.p_property,doc.property);
  assert.equal(opts.headers.apikey,env.SUPABASE_SECRET_KEY);assert.equal(opts.headers.Authorization,undefined);
  if(url.endsWith('/service_marketing_geo_snapshot_candidate')){snap++;return Response.json({artist_id:artist,property:doc.property,project:doc.profile,domains:doc.records[0].domains,generation:'0',entries:[]});}
  if(url.endsWith('/service_marketing_geo_commit_candidate')){commit++;assert.equal(args.p_generation,'0');assert.equal(args.p_entries.length,1);
    if(uncertain)throw Error('lost acknowledgement');
    return Response.json({property:doc.property,generation_before:'0',generation:'1',added_rows:1,superseded_rows:0});}
  throw Error('unexpected route');
};
const request=(extra={})=>new Request('https://api.vishartattoo.com/crm/marketing-geo-import',{method:'POST',headers:{Origin:'https://app.vishartattoo.com','CF-Connecting-IP':'192.0.2.1',Authorization:'Bearer '+'x'.repeat(48),'Content-Type':'application/json','X-Vishar-Artist':artist,'X-Vishar-Property':doc.property,'X-Vishar-Week':doc.period.start,...extra},body:text});
const run=(req,config=env)=>handleGeoImportCandidate(req,config,{fetchImpl,now:()=>Date.parse('2026-12-27T12:00:00Z')});
assert.equal((await run(request(),{...env,MARKETING_GEO_IMPORT_ENABLED:'false'})).status,404);
assert.equal((await run(request({Origin:'https://lookalike.example'}))).status,403);
assert.equal((await run(request({Origin:'https://crm.vishartattoo.com'}))).status,403);
assert.deepEqual([auth,snap,commit],[0,0,0]);
assert.equal((await run(request({'X-Vishar-Property':'wrong'}))).status,400);
assert.deepEqual([auth,snap,commit],[1,0,0]);
const good=await run(request());assert.equal(good.status,200);assert.deepEqual(await good.json(),{status:'confirmed',added:1,same:0,replaced:0,property:doc.property,generation:'1'});
uncertain=true;const lost=await run(request());assert.equal(lost.status,503);assert.deepEqual(await lost.json(),{error:'commit_unconfirmed'});
assert.deepEqual([auth,snap,commit],[3,2,2]);
console.log('PASS one real parser/merge gateway fixture: OFF/origin, property admission, exact actor and no commit replay');
