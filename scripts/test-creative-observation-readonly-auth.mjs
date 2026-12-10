import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyAuthorization,verifyContext,verifyDormantTail,handshakeWithoutLogs} from './verify-creative-observation-readonly-auth.mjs';
const id='a'.repeat(32),sha='b'.repeat(40),version='11111111-1111-4111-8111-111111111111';
const now=Date.parse('2026-12-06T00:00:00Z');
const ctx={GITHUB_REPOSITORY:'vvetrov41-lgtm/Vishar-site',GITHUB_EVENT_NAME:'workflow_dispatch',
 GITHUB_REF:'refs/heads/agent/platform-telegram-self-service',GITHUB_ACTOR:'vvetrov41-lgtm',
 GITHUB_TRIGGERING_ACTOR:'vvetrov41-lgtm',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,APPROVED_SHA:sha};
verifyContext(ctx);
for(const key of Object.keys(ctx))assert.throws(()=>verifyContext({...ctx,[key]:'wrong'}),/context_rejected/);
const root='https://api.cloudflare.com/client/v4';
const account='/accounts/787a19ac4890ba7a114d44cabf085588/workers/scripts/';
const expected=[root+'/user/tokens/verify'];
for(const [worker,paths] of [
 ['vishar-telegram-drain-production',['deployments','settings','secrets','schedules','subdomain','versions/'+version]],
 ['vishar-meta-analytics',['deployments','settings','versions','versions/'+version]],
 ['tattooai',['deployments','settings','versions','versions/'+version]],
])for(const path of paths)expected.push(root+account+worker+'/'+path);
function fake({mutate=(body)=>body,failAt=-1,throwAt=-1,invalidJsonAt=-1}={}){
 const calls=[];
 return {calls,fetchImpl:async(url,options)=>{
   const index=calls.length;
   calls.push(url);
   assert.equal(url,expected[index]);
   assert.equal(options.method,'GET');
   assert.equal(options.redirect,'error');
   assert.equal(options.body,undefined);
   assert.equal(options.headers.Authorization,'Bearer example-observer-token');
   if(index===throwAt)throw Error('synthetic sensitive detail');
   let result={};
   if(index===0)result={id,status:'active',expires_on:'2026-12-13T00:00:00Z'};
   else if(url.endsWith('/deployments'))result={deployments:[{versions:[{percentage:100,version_id:version}]}]};
   else if(url.endsWith('/versions/'+version))result={id:version};
   const body=mutate({success:true,result},index,url);
   return {ok:index!==failAt,json:async()=>{if(index===invalidJsonAt)throw Error('synthetic raw response');return body;}};
 }};
}
const run=f=>verifyAuthorization({token:'example-observer-token',expectedId:id,now,fetchImpl:f.fetchImpl});
let f=fake();
assert.deepEqual(await run(f),{status:'metadata_authorized',requests:15,tail_tested:false});
assert.deepEqual(f.calls,expected);
for(const [change,reason] of [
 [{status:'disabled'},'token_identity_mismatch'],[{id:'c'.repeat(32)},'token_identity_mismatch'],
 [{expires_on:'2026-12-05T00:00:00Z'},'token_expiry_invalid'],
 [{expires_on:'2027-01-01T00:00:00Z'},'token_expiry_invalid'],
 [{expires_on:undefined},'token_expiry_invalid'],
 [{not_before:'2026-12-07T00:00:00Z'},'token_not_yet_valid'],
]){
 f=fake({mutate:(body,i)=>i===0?{...body,result:{...body.result,...change}}:body});
 await assert.rejects(run(f),new RegExp(reason));assert.equal(f.calls.length,1);
}
for(let i=0;i<expected.length;i++){
 for(const [key,reason] of [['failAt','metadata_http_failure'],['throwAt','metadata_network_failure'],['invalidJsonAt','metadata_invalid_response']]){
   f=fake({[key]:i});await assert.rejects(run(f),new RegExp(reason));assert.equal(f.calls.length,i+1);
 }
 f=fake({mutate:(body,j)=>j===i?{...body,success:false}:body});
 await assert.rejects(run(f),/metadata_invalid_response/);assert.equal(f.calls.length,i+1);
}
for(const bad of ['../../tails','',null]){
 f=fake({mutate:(body,i)=>i===1?{...body,result:{deployments:[{versions:[{percentage:100,version_id:bad}]}]}}:body});
 await assert.rejects(run(f),/active_version_unavailable/);assert.equal(f.calls.length,2);
}
f=fake({mutate:(body,i)=>i===1?{...body,result:{deployments:[{versions:[{percentage:50,version_id:version}]}]}}:body});
await assert.rejects(run(f),/active_version_unavailable/);
f=fake({mutate:(body,i,url)=>url.endsWith('/versions/'+version)?{...body,result:{id:'wrong'}}:body});
await assert.rejects(run(f),/version_identity_mismatch/);
for(const [token,expectedId] of [['',id],[' x ',id],['example-observer-token','invalid']]){
 f=fake();await assert.rejects(verifyAuthorization({token,expectedId,now,fetchImpl:f.fetchImpl}),/credential_missing_or_invalid/);
 assert.equal(f.calls.length,0);
}
// Dormant-only transport test. Exact API methods, two filters, cleanup, no
// output of signed connection URLs. Every dependency is synthetic.
const scheduler=root+account+'vishar-telegram-drain-production/';
const deployment='22222222-2222-4222-8222-222222222222';
const tailId='d'.repeat(32), tailUrl='wss://tail.developers.workers.dev/example';
const dormant=[{name:'MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED',type:'plain_text',text:'false'}];
function fakeTail({armed=false,drift=false,failConnect=false,failDelete=false,badUrl=false}={}){
 const calls=[];let connects=0;
 const fetchImpl=async(url,opts)=>{
  calls.push({url,method:opts.method,body:opts.body});
  assert.equal(opts.headers.Authorization,'Bearer example-observer-token');
  assert.equal(opts.redirect,'error');
  let result;
  if(url===scheduler+'deployments')result={deployments:[{id:deployment,versions:[{version_id:version,percentage:100}]}]};
  else if(url===scheduler+'versions')result={items:[{id:version}]};
  else if(url===scheduler+'settings')result={bindings:armed||drift&&calls.length>6?[...dormant,{name:'MARKETING_CREATIVE_OBSERVATION_PILOT_AT',type:'plain_text',text:'example'}]:dormant};
  else if(url===scheduler+'versions/'+version)result={id:version,annotations:{'workers/tag':sha},resources:{bindings:dormant}};
  else if(url===scheduler+'tails'&&opts.method==='POST'){
   assert.deepEqual(JSON.parse(opts.body),{filters:[{query:'creative_observation_pilot_v1'},{scriptVersion:version}]});
   result={id:tailId,url:badUrl?'https://example.invalid':tailUrl,expires_at:'2026-12-06T00:20:00Z'};
  }else if(url===scheduler+'tails/'+tailId&&opts.method==='DELETE'){
   if(failDelete)return {ok:false};result={};
  }else throw Error('unexpected synthetic request');
  return {ok:true,json:async()=>({success:true,result})};
 };
 const run=()=>verifyDormantTail({token:'example-observer-token',expectedVersion:version,expectedSource:sha,now,fetchImpl,connectImpl:async url=>{connects++;assert.equal(url,tailUrl);if(failConnect)throw Error('example failure');}});
 return {calls,run,connects:()=>connects};
}
let t=fakeTail();
assert.deepEqual(await t.run(),{status:'tail_connectivity_verified',requests:10,tail_tested:true,pilot_armed:false});
assert.deepEqual(t.calls.map(c=>c.method),['GET','GET','GET','GET','POST','DELETE','GET','GET','GET','GET']);
assert.equal(t.connects(),1);
for(const [options,reason] of [[{armed:true},'tail_scheduler_drift'],[{drift:true},'tail_scheduler_drift'],[{failConnect:true},'tail_handshake_failed'],[{failDelete:true},'tail_cleanup_failed'],[{badUrl:true},'tail_response_invalid']]){
 t=fakeTail(options);await assert.rejects(t.run(),new RegExp(reason));
 if(options.armed)assert.ok(t.calls.every(c=>c.method==='GET'));
 else assert.equal(t.calls.filter(c=>c.method==='DELETE').length,1);
}
// Real transport contract, using only an in-memory EventEmitter double.
class MockSocket {
 static instances=[];
 constructor(url,protocol,options){
  assert.equal(url,tailUrl);assert.equal(protocol,'trace-v1');
  assert.equal(options.followRedirects,false);assert.ok(options.handshakeTimeout>0);
  this.protocol=protocol;this.handlers=new Map();this.terminated=0;
  MockSocket.instances.push(this);queueMicrotask(()=>this.emit('open'));
 }
 on(name,fn){assert.notEqual(name,'message');this.handlers.set(name,fn);}
 once(name,fn){this.on(name,fn);}
 emit(name,...args){this.handlers.get(name)?.(...args);}
 send(message,options,callback){
  assert.equal(message,'{"debug":false}');
  assert.deepEqual(options,{binary:false,compress:false,mask:false,fin:true});
  callback();
 }
 terminate(){this.terminated++;this.emit('close');this.emit('error',Error('synthetic shutdown'));}
}
await handshakeWithoutLogs(tailUrl,{WebSocketImpl:MockSocket,timeoutMs:50});
assert.equal(MockSocket.instances.at(-1).terminated,1);
class BadSocket extends MockSocket{constructor(...args){super(...args);this.protocol='wrong';}}
class SendFailure extends MockSocket{send(message,options,callback){callback(Error('synthetic send failure'));}}
class HangingSocket extends MockSocket{emit(name,...args){if(name!=='open')super.emit(name,...args);}}
class EarlyClose extends MockSocket{emit(name,...args){super.emit(name==='open'?'close':name,...args);}}
for(const Socket of [BadSocket,SendFailure,HangingSocket,EarlyClose]){
 await assert.rejects(handshakeWithoutLogs(tailUrl,{WebSocketImpl:Socket,timeoutMs:25}),/tail_handshake_failed/);
 assert.equal(MockSocket.instances.at(-1).terminated,1);
}
const wf=readFileSync(new URL('../.github/workflows/creative-observation-readonly-auth.yml',import.meta.url),'utf8');
assert.equal((wf.match(/secrets\.CREATIVE_OBSERVATION_READ_TOKEN/g)||[]).length,1);
assert.equal((wf.match(/environment: creative-observation-readonly/g)||[]).length,1);
assert.ok(wf.includes("github.event_name == 'workflow_dispatch'")&&wf.includes("github.sha == inputs.approved_sha"));
assert.ok(wf.includes("github.run_attempt == 1")&&wf.includes("needs: offline"));
assert.ok(wf.includes('persist-credentials: false'));
assert.ok(wf.includes('npm ci --ignore-scripts'));
assert.ok(wf.includes('8.23.1'));
// Execute the exact shell-quoted Node expression syntax without loading ws.
const dependencyAssertion=wf.split('\n').find(line=>line.includes('ws/package.json'));
assert.ok(dependencyAssertion);
const expression=dependencyAssertion.match(/node -p '([^']+)'/)[1];
assert.equal(expression,'require("ws/package.json").version');
assert.equal(Function('require','return '+expression)(name=>{assert.equal(name,'ws/package.json');return {version:'8.23.1'};}),'8.23.1');
assert.ok(wf.indexOf('npm ci --ignore-scripts')<wf.indexOf('secrets.CREATIVE_OBSERVATION_READ_TOKEN'));
assert.ok(wf.indexOf('npm ci --ignore-scripts')<wf.indexOf('Verify exact current canonical SHA and clean checkout'));
assert.ok(wf.includes('branches: [main, agent/platform-telegram-self-service]'));
assert.ok(wf.includes('git/ref/heads/main'));
assert.ok(wf.includes('contents/$path?ref=$registration_sha'));
assert.ok(wf.includes('test "$registered" = "$(git rev-parse "HEAD:$path")"'));
const gate=wf.slice(wf.indexOf('Verify exact current canonical SHA and clean checkout'),
  wf.indexOf('Verify isolated token identity and metadata GET authorization'));
for(const path of ['.github/workflows/creative-observation-readonly-auth.yml',
 'scripts/verify-creative-observation-readonly-auth.mjs','scripts/test-creative-observation-readonly-auth.mjs'])
 assert.ok(gate.includes(path));
assert.doesNotMatch(gate,/secrets\.|CREATIVE_OBSERVATION_READ_TOKEN/);
assert.doesNotMatch(wf,/crm-production|CLOUDFLARE_API_TOKEN|pull_request_target|workflow_run|\n  push:|\n  schedule:|wrangler|upload-artifact/);
console.log('Creative observation authorization-only synthetic checks passed.');
