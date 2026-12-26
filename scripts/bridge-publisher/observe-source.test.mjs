import test from 'node:test';
import assert from 'node:assert/strict';
import {observeSource} from './observe-source.mjs';
const h=c=>c.repeat(40);
const p={repository:'owner/private',repoId:'123',pr:'6',workflowId:'42',runId:'43',jobId:'44',attempt:'1',
sha:h('a'),tree:h('b'),reviewHead:h('c'),reviewBase:h('d'),workflowBlob:h('e'),workflowPath:'.github/workflows/ci.yml',jobName:'test',reviewIds:['45','46'],workerSha256:'f'.repeat(64)};
function fixture(mutate=()=>{}){
 const repo={id:123,full_name:p.repository,private:true,visibility:'private'};
 const ref={ref:'refs/heads/main',object:{sha:p.sha}};
 const run={id:43,workflow_id:42,run_attempt:1,path:p.workflowPath,event:'push',head_branch:'main',head_sha:p.sha,
 status:'completed',conclusion:'success',repository:{id:123},head_repository:{id:123}};
 const records={
  '':repo,'/git/ref/heads/main':ref,
  ['/git/commits/'+p.sha]:{sha:p.sha,tree:{sha:p.tree}},
  ['/git/commits/'+p.reviewHead]:{sha:p.reviewHead,tree:{sha:p.tree}},
  '/pulls/6':{number:6,merged:true,merge_commit_sha:p.sha,head:{sha:p.reviewHead,repo:{id:123}},base:{sha:p.reviewBase,ref:'main',repo:{id:123}}},
  '/actions/workflows/42':{id:42,path:p.workflowPath},
  ['/contents/'+p.workflowPath+'?ref='+p.sha]:{type:'file',sha:p.workflowBlob,path:p.workflowPath},
  '/actions/runs/43':run,
  '/actions/runs/43/attempts/1/jobs?per_page=100':{total_count:1,jobs:[{id:44,run_id:43,run_attempt:1,head_sha:p.sha,name:'test',status:'completed',conclusion:'success'}]},
  '/pulls/6/reviews?per_page=100':[{id:45,commit_id:p.reviewHead,state:'COMMENTED',user:{id:99}},{id:46,commit_id:p.reviewHead,state:'COMMENTED',user:{id:99}}],
  '/actions/runs/43/artifacts?per_page=100':{total_count:0,artifacts:[]}
 };
 mutate(records);
 return async path=>{assert.ok(path.startsWith('/repos/owner/private'));const x=records[path.slice('/repos/owner/private'.length)];if(x===undefined)throw Error('missing');return structuredClone(x);};
}
test('real-shaped source records match but same actor reviews and no archive never authorize',async()=>{
 const r=await observeSource(p,fixture());assert.equal(r.status,'source_records_match');assert.equal(r.reason,'no_ci_artifact');
 assert.equal(r.authorized,false);assert.equal(r.independentReviewVerified,false);assert.equal(r.publicationBlocked,true);
});
for(const [name,reason,mutate] of [
 ['public repo','repository_scope',r=>r[''].private=false],
 ['moved head','canonical_head_changed',r=>r['/git/ref/heads/main'].object.sha=h('f')],
 ['tree mismatch','review_tree_mismatch',r=>r['/git/commits/'+p.reviewHead].tree.sha=h('f')],
 ['missing merge SHA','review_pr_mismatch',r=>delete r['/pulls/6'].merge_commit_sha],
 ['wrong merge SHA','review_pr_mismatch',r=>r['/pulls/6'].merge_commit_sha=h('f')],
 ['wrong PR base','review_pr_mismatch',r=>r['/pulls/6'].base.sha=h('f')],
 ['wrong workflow','workflow_source_mismatch',r=>r['/contents/'+p.workflowPath+'?ref='+p.sha].sha=h('f')],
 ['non-file workflow','workflow_source_mismatch',r=>r['/contents/'+p.workflowPath+'?ref='+p.sha].type='dir'],
 ['unlisted exact-head change request','review_changes_requested',r=>r['/pulls/6/reviews?per_page=100'].push({id:47,commit_id:p.reviewHead,state:'CHANGES_REQUESTED',user:{id:98}})],
 ['rerun','ci_run_mismatch',r=>r['/actions/runs/43'].run_attempt=2],
 ['skipped job','ci_job_mismatch',r=>r['/actions/runs/43/attempts/1/jobs?per_page=100'].jobs[0].conclusion='skipped'],
 ['extra jobs','unexpected_job_inventory',r=>r['/actions/runs/43/attempts/1/jobs?per_page=100'].total_count=2],
 ['stale review','review_record_mismatch',r=>r['/pulls/6/reviews?per_page=100'][0].commit_id=h('f')],
 ['truncated artifacts','artifact_inventory_unknown',r=>r['/actions/runs/43/artifacts?per_page=100'].total_count=1]
])test(name,async()=>assert.equal((await observeSource(p,fixture(mutate))).reason,reason));
test('artifact presence does not prove producer',async()=>{
 const r=await observeSource(p,fixture(x=>x['/actions/runs/43/artifacts?per_page=100']={total_count:1,artifacts:[{id:123}]}));
 assert.equal(r.reason,'artifact_producer_unverified');assert.equal(r.authorized,false);
});
test('changed main after read cannot admit',async()=>{
 const get=fixture();let count=0;const r=await observeSource(p,async path=>{
 const x=await get(path);if(path.endsWith('/git/ref/heads/main')&&++count===2)x.object.sha=h('f');return x;});
 assert.equal(r.reason,'source_changed_during_observation');
});
test('failed provider read is not permission',async()=>assert.equal((await observeSource(p,async()=>{throw Error('403');})).reason,'provider_unavailable_or_malformed'));
