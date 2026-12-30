import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleMuseM08Request,isMuseM08Path} from '../../workers/routes/marketing-muse.mjs';
const now=Date.parse('2026-12-09T00:00:00Z'),bound=Date.parse('2026-10-01T00:00:00Z');
const token='synthetic-muse-token-123456789012345';
const principal={authenticated:true,provider:'muse',credentialId:'synthetic-credential'};
const policy={account_ref:'wire',coverage:'all_distribution',definitions:{views:'views-v1'},period_start:'2026-11-29',period_end:'2026-12-06',period_end_at:'2026-12-06T00:00:00.000Z',source_surface:'instagram_insights',timezone:'Europe/London'};
const mapping={provider:'muse',artist_ref:'artist-a',account_ref:'wire',storage_account:'storage',provider_account_id:'stable-a',verified:true};
const config={token_sha256:createHash('sha256').update(token).digest('hex'),principal,
 grants:[{provider:'muse',credentialId:principal.credentialId,enabled:true,revoked:false,authorization:'owner-approved',right:'m08:write',notBeforeMs:bound,expiresMs:now+10000,artistRef:'artist-a',accountRef:'wire',providerAccountId:'stable-a',bindingEpoch:1,policy}],
 accountMappings:[mapping],ownership:[{...mapping,active:true,binding_epoch:1,effective_from_ms:bound}]};
const input={v:1,batch_id:'muse-batch-11111111-1111-4111-8111-111111111111',account_ref:'wire',period_start:policy.period_start,period_end:policy.period_end,timezone:policy.timezone,source_surface:policy.source_surface,coverage:policy.coverage,observed_at:policy.period_end_at,observations:[{metric:'views',definition_id:'views-v1',unit:'count',status:'observed',value:0,evidence_ref:'sha256:'+'a'.repeat(64),reason:null}]};
const receipt='11111111-1111-4111-8111-111111111111';
const req=(mode='admit',body=JSON.stringify(input),headers={},method='POST',suffix='')=>new Request('https://synthetic.example/internal/marketing-muse/v1/'+mode+suffix,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},...(method==='POST'?{body}:{})});
function harness(patch={},result={status:201,receipt_id:receipt}){
 const calls=[],limits=[];
 const env={MUSE_M08_RECEIVE_ENABLED:'true',MUSE_M08_BINDING:JSON.stringify(config),PUBLIC_WRITE_RATE_LIMIT:{limit:async arg=>{limits.push(arg);return {success:true}}},...patch};
 const dbFactory=()=>({rpc:async(name,args)=>{calls.push({name,args});return result}});
 return {calls,limits,run:r=>handleMuseM08Request(r,env,{clock:()=>now,dbFactory})};
}
test('disabled and unexpected paths never read request or call DB',async()=>{
 const h=harness({MUSE_M08_RECEIVE_ENABLED:undefined});
 assert.equal(isMuseM08Path(req()),true);
 assert.equal((await h.run(req())).status,404);
 const active=harness();
 for(const r of [req('unknown'),req('admit','',{},'GET'),req('admit',JSON.stringify(input),{},'POST','?mode=reconcile')])assert.equal((await active.run(r)).status,404);
 assert.equal(h.calls.length+active.calls.length+h.limits.length+active.limits.length,0);
});
test('invalid token and missing or malformed binding use only pre-auth budget, no DB access',async()=>{
 for(const [patch,r] of [[{},req('admit',JSON.stringify(input),{authorization:'Bearer '+'x'.repeat(40)})],[{MUSE_M08_BINDING:undefined},req()],[{MUSE_M08_BINDING:'{}'},req()],[{MUSE_M08_BINDING:JSON.stringify({...config,ownership:[{...mapping,active:false,binding_epoch:1,effective_from_ms:bound}]})},req()]]){
  const h=harness(patch);assert.equal((await h.run(r)).status,401);assert.equal(h.calls.length,0);assert.deepEqual(h.limits,[{key:'muse-m08-preauth:v1'}]);
 }
});
test('limiter fail closed, bounded actual body and exact content type',async()=>{
 for(const [patch,r,status] of [[{PUBLIC_WRITE_RATE_LIMIT:undefined},req(),503],[{PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:false})}},req(),429],[{},req('admit','x'.repeat(16385)),413],[{},req('admit','{}',{'content-length':'99999'}),413],[{},req('admit','{}',{'content-type':'text/plain'}),415],[{},req('admit','{'),422]]){
  const h=harness(patch);assert.equal((await h.run(r)).status,status);assert.equal(h.calls.length,0);
 }
});
test('current admit uses authoritative scope and never forwards bearer',async()=>{
 const h=harness(),res=await h.run(req());assert.equal(res.status,201);assert.deepEqual(await res.json(),{receipt_id:receipt});assert.equal(res.headers.get('access-control-allow-origin'),null);
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].name,'service_muse_m08_admit');assert.equal(h.calls[0].args.p_expected_binding.providerAccountId,'stable-a');assert.equal(h.calls[0].args.p_credential_id,principal.credentialId);assert(!JSON.stringify(h.calls).includes(token));
});
test('historical writes and caller-supplied artist denied; reconciliation is explicit',async()=>{
 const h=harness({}, {status:200,receipt_id:receipt}),prior={...input,period_start:'2026-11-22',period_end:'2026-11-29',observed_at:'2026-11-29T00:00:00.000Z'};
 assert.equal((await h.run(req('admit',JSON.stringify(prior)))).status,422);
 assert.equal((await h.run(req('admit',JSON.stringify({...input,artist_id:'other'})))).status,422);
 assert.equal(h.calls.length,0);assert.equal((await h.run(req('reconcile',JSON.stringify(prior)))).status,200);
 assert.equal(h.calls[0].name,'service_muse_m08_reconcile');assert(!Object.hasOwn(h.calls[0].args,'p_expected_policy'));
});
test('revocation and uncertain RPC outcome cannot manufacture success',async()=>{
 for(const [mode,out,status] of [['admit',{status:403},403],['reconcile',{status:404},404],['admit',{status:201,receipt_id:'bad'},503],['reconcile',{status:201,receipt_id:receipt},503]]){
  const h=harness({},out),r=await h.run(req(mode));assert.equal(r.status,status);assert.equal(h.calls.length,1);assert(!Object.hasOwn(await r.json(),'receipt_id'));
 }
});

test('slow streaming body is bounded and cannot invoke RPC',async()=>{
 const h=harness();let cancelled=false;
 const body=new ReadableStream({cancel(){cancelled=true;}});
 const request=new Request('https://synthetic.example/internal/marketing-muse/v1/admit',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body,duplex:'half'});
 const res=await h.run(request);assert.equal(res.status,408);assert.equal(cancelled,true);assert.equal(h.calls.length,0);
});

test('pre-auth budget is shared by admit/reconcile and cannot be keyed by attacker inputs',async()=>{
 const h=harness();
 for(const [mode,headers] of [
  ['admit',{authorization:'Bearer '+'x'.repeat(40),'CF-Connecting-IP':'192.0.2.1'}],
  ['reconcile',{authorization:'Bearer '+'y'.repeat(40),'CF-Connecting-IP':'192.0.2.2'}],
  ['admit',{authorization:''}],
 ])assert.equal((await h.run(req(mode,JSON.stringify(input),headers))).status,401);
 assert.equal(h.limits.length,3);
 assert.deepEqual(h.limits,[{key:'muse-m08-preauth:v1'},{key:'muse-m08-preauth:v1'},{key:'muse-m08-preauth:v1'}]);
 assert.equal(h.calls.length,0);
});

test('pre-auth denial never accesses credential binding, authorization, body, clock or DB',async()=>{
 for(const mode of ['admit','reconcile'])for(const [limiter,status] of [
  [undefined,503],[{limit:async()=>({success:false})},429],
  [{limit:async()=>({})},503],[{limit:async()=>{throw Error('synthetic');}},503],
 ]){
  const touched=[];
  const r=req(mode);
  const request={url:r.url,method:r.method,get headers(){touched.push('headers');throw Error('must not read');},get body(){touched.push('body');throw Error('must not read');}};
  const env={MUSE_M08_RECEIVE_ENABLED:'true',PUBLIC_WRITE_RATE_LIMIT:limiter,get MUSE_M08_BINDING(){touched.push('binding');throw Error('must not read');}};
  const res=await handleMuseM08Request(request,env,{clock:()=>{touched.push('clock');return now;},dbFactory:()=>{touched.push('db');throw Error('must not access');}});
  assert.equal(res.status,status);
  assert.deepEqual(touched,[]);
 }
});

test('authorised requests use distinct pre-auth and existing credential budgets',async()=>{
 const h=harness();
 assert.equal((await h.run(req())).status,201);
 assert.deepEqual(h.limits,[{key:'muse-m08-preauth:v1'},{key:'muse-m08:'+principal.credentialId}]);
 assert.equal(h.calls.length,1);
 let calls=0;
 const limited=harness({PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:++calls===1})}});
 assert.equal((await limited.run(req('reconcile'))).status,429);
 assert.equal(calls,2);
 assert.equal(limited.calls.length,0);
});
