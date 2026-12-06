import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyAuthorization,verifyContext} from './verify-creative-observation-readonly-auth.mjs';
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
const wf=readFileSync(new URL('../.github/workflows/creative-observation-readonly-auth.yml',import.meta.url),'utf8');
assert.equal((wf.match(/secrets\.CREATIVE_OBSERVATION_READ_TOKEN/g)||[]).length,1);
assert.equal((wf.match(/environment: creative-observation-readonly/g)||[]).length,1);
assert.ok(wf.includes("github.event_name == 'workflow_dispatch'")&&wf.includes("github.sha == inputs.approved_sha"));
assert.ok(wf.includes("github.run_attempt == 1")&&wf.includes("needs: offline"));
assert.ok(wf.includes('persist-credentials: false'));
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
