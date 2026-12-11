import test from 'node:test';
import assert from 'node:assert/strict';
import {createGitHubEvidenceReader} from './github-evidence.mjs';
import {observeSource} from './observe-source.mjs';
const plan={repository:'test-owner/test-private',pr:'6',workflowId:'7',runId:'8',attempt:'1',
 sha:'a'.repeat(40),reviewHead:'b'.repeat(40),workflowPath:'.github/workflows/verify.yml'};
const root='/repos/'+plan.repository;
const opts={plan,repository:plan.repository,installationToken:'synthetic.installation-token'};
test('one exact authenticated GitHub metadata GET',async()=>{
 const read=createGitHubEvidenceReader({...opts,fetchImpl:async (url,config)=>{
   assert.equal(String(url),'https://api.github.com'+root+'/actions/runs/8/attempts/1/jobs?per_page=100');
   assert.equal(config.method,'GET');assert.equal(config.redirect,'error');
   assert.equal(new Headers(config.headers).get('authorization'),'Bearer synthetic.installation-token');
   return Response.json({total_count:1,jobs:[{id:9}]});
 }});
 assert.deepEqual(await read(root+'/actions/runs/8/attempts/1/jobs?per_page=100'),{total_count:1,jobs:[{id:9}]});
});
test('observer receives provider responses without authorizing publication',async()=>{
 const reads=[];const read=createGitHubEvidenceReader({...opts,fetchImpl:async u=>{reads.push(u);return Response.json({id:12,full_name:plan.repository,private:false});}});
 const out=await observeSource({...plan,repoId:'12',jobId:'9',tree:'c'.repeat(40),reviewBase:'d'.repeat(40),workflowBlob:'e'.repeat(40),reviewIds:['10'],jobName:'test',workerSha256:'f'.repeat(64)},read);
 assert.deepEqual(out,{status:'hold',reason:'repository_scope',authorized:false});
 assert.deepEqual(reads,['https://api.github.com'+root]);
});
test('no read outside selected exact evidence records',async()=>{
 let calls=0;const read=createGitHubEvidenceReader({...opts,fetchImpl:async()=>{calls++;return Response.json({});}});
 for(const path of [root+'/actions/runs/9',root+'/pulls/7',root+'/git/ref/heads/develop',root+'/actions/artifacts/4/zip',
   root+'/contents/'+plan.workflowPath+'?ref='+plan.reviewHead,'https://example.test'+root,'/repos/other/test-private',root+'?x=1'])await assert.rejects(read(path),/outside exact/);
 assert.equal(calls,0);
});
test('plan cannot change configured repository or injection target',()=>{
 for(const changes of [{repository:'test-owner/another'},{installationToken:'bad\r\nheader'},{plan:{...plan,workflowPath:'.github/workflows/../x'}},{plan:{...plan,runId:'8?x=1'}}])
   assert.throws(()=>createGitHubEvidenceReader({...opts,...changes}),/invalid source reader/);
});
test('redirect, unexpected format and oversized provider records fail without leaking replies',async()=>{
 for(const make of [()=>new Response('private provider payload',{status:403}),()=>new Response(null,{status:302,headers:{location:'https://example.test'}}),
   ()=>new Response('private provider payload',{headers:{'content-type':'text/plain'}}),
   ()=>new Response('{"x":"'+ 'a'.repeat(1024*1024)+'"}',{headers:{'content-type':'application/json'}}),
   ()=>{throw Error('private provider payload');}]){
   let calls=0;const read=createGitHubEvidenceReader({...opts,fetchImpl:async()=>{calls++;return make();}});
   await assert.rejects(read(root),e=>e.message==='GitHub evidence unavailable');
   assert.equal(calls,1);
 }
});

test('exact PR metadata pins merge SHA representation without changing other reads',async()=>{
 const seen=[];const read=createGitHubEvidenceReader({...opts,fetchImpl:async(url,config)=>{
   seen.push([String(url),new Headers(config.headers).get('x-github-api-version')]);
   return Response.json({merge_commit_sha:plan.sha});
 }});
 assert.equal((await read(root+'/pulls/6')).merge_commit_sha,plan.sha);
 await read(root+'/pulls/6/reviews?per_page=100');await read(root+'/actions/runs/8');
 assert.deepEqual(seen,[['https://api.github.com'+root+'/pulls/6','2022-11-28'],['https://api.github.com'+root+'/pulls/6/reviews?per_page=100','2026-03-10'],['https://api.github.com'+root+'/actions/runs/8','2026-03-10']]);
});
