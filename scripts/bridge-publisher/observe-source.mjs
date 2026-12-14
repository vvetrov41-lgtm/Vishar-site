// Read provider records. Never signs a permit or supplies the independent-authority flags.
const sha = v => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const id = v => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v);
const sameId=(value,expected)=>Number.isSafeInteger(value)&&String(value)===expected;
const hex256=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fail=reason=>({status:'hold',reason,authorized:false});

export async function observeSource(plan,get) {
  if(!plan||typeof get!=='function'||typeof plan.repository!=='string'||
     !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(plan.repository)||
     plan.repository.split('/').some(s=>s==='.'||s==='..')||
     !['repoId','pr','workflowId','runId','jobId','attempt'].every(k=>id(plan[k]))||
     !['sha','tree','reviewHead','reviewBase','workflowBlob'].every(k=>sha(plan[k]))||
     !Array.isArray(plan.reviewIds)||plan.reviewIds.length<1||plan.reviewIds.length>100||
     !plan.reviewIds.every(id)||new Set(plan.reviewIds).size!==plan.reviewIds.length||
     typeof plan.workflowPath!=='string'||!/^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/.test(plan.workflowPath)||
     typeof plan.jobName!=='string'||!plan.jobName||plan.jobName.length>100||
     !hex256(plan.workerSha256)) return fail('invalid_plan');
  const root='/repos/'+plan.repository;
  const read=path=>get(root+path);
  try{
    const repo=await read('');
    if(!sameId(repo.id,plan.repoId)||repo.full_name.toLowerCase()!==plan.repository.toLowerCase()||
       repo.private!==true||repo.visibility!=='private')return fail('repository_scope');
    const main=await read('/git/ref/heads/main');
    if(main.ref!=='refs/heads/main'||main.object.sha!==plan.sha)return fail('canonical_head_changed');
    const commit=await read('/git/commits/'+plan.sha);
    const reviewed=await read('/git/commits/'+plan.reviewHead);
    if(commit.sha!==plan.sha||reviewed.sha!==plan.reviewHead||commit.tree.sha!==plan.tree||
       reviewed.tree.sha!==plan.tree)return fail('review_tree_mismatch');
    const pr=await read('/pulls/'+plan.pr);
    if(!sameId(pr.number,plan.pr)||pr.merged!==true||pr.merge_commit_sha!==plan.sha||
       pr.head.sha!==plan.reviewHead||pr.base.sha!==plan.reviewBase||pr.base.ref!=='main'||
       !sameId(pr.head.repo.id,plan.repoId)||!sameId(pr.base.repo.id,plan.repoId))return fail('review_pr_mismatch');
    const workflow=await read('/actions/workflows/'+plan.workflowId);
    const file=await read('/contents/'+plan.workflowPath+'?ref='+plan.sha);
    if(!sameId(workflow.id,plan.workflowId)||workflow.path!==plan.workflowPath||
       file.type!=='file'||file.sha!==plan.workflowBlob||file.path!==plan.workflowPath)return fail('workflow_source_mismatch');
    const runPath='/actions/runs/'+plan.runId;
    const runMatches=r=>sameId(r.id,plan.runId)&&sameId(r.workflow_id,plan.workflowId)&&
       sameId(r.run_attempt,plan.attempt)&&r.path===plan.workflowPath&&r.event==='push'&&
       r.head_branch==='main'&&r.head_sha===plan.sha&&r.status==='completed'&&r.conclusion==='success'&&
       sameId(r.repository.id,plan.repoId)&&sameId(r.head_repository.id,plan.repoId);
    if(!runMatches(await read(runPath)))return fail('ci_run_mismatch');
    const jobs=await read(runPath+'/attempts/'+plan.attempt+'/jobs?per_page=100');
    // Current Bridge contract has exactly one required job. Extra jobs require a route update,
    // not implicit acceptance, skipped jobs or truncated pagination.
    if(jobs.total_count!==1||jobs.jobs.length!==1)return fail('unexpected_job_inventory');
    const j=jobs.jobs[0];
    if(!sameId(j.id,plan.jobId)||!sameId(j.run_id,plan.runId)||!sameId(j.run_attempt,plan.attempt)||
       j.head_sha!==plan.sha||j.name!==plan.jobName||j.status!=='completed'||j.conclusion!=='success')
       return fail('ci_job_mismatch');
    const reviews=await read('/pulls/'+plan.pr+'/reviews?per_page=100');
    if(!Array.isArray(reviews)||reviews.length>=100)return fail('review_inventory_unknown');
    if(reviews.some(r=>r?.commit_id===plan.reviewHead&&r.state==='CHANGES_REQUESTED'))
      return fail('review_changes_requested');
    const candidates=plan.reviewIds.map(n=>reviews.find(r=>sameId(r.id,n)));
    if(candidates.some(r=>!r||r.commit_id!==plan.reviewHead||!['COMMENTED','APPROVED'].includes(r.state)||
       !Number.isSafeInteger(r.user?.id)))return fail('review_record_mismatch');
    const artifacts=await read(runPath+'/artifacts?per_page=100');
    if(!Number.isSafeInteger(artifacts.total_count)||artifacts.total_count<0||
       artifacts.total_count!==artifacts.artifacts.length||artifacts.total_count>100)return fail('artifact_inventory_unknown');
    if(!runMatches(await read(runPath)))return fail('ci_attempt_changed');
    const last=await read('/git/ref/heads/main');
    const lastRepo=await read('');
    if(last.ref!=='refs/heads/main'||last.object.sha!==plan.sha||!sameId(lastRepo.id,plan.repoId)||
       lastRepo.private!==true||lastRepo.visibility!=='private')return fail('source_changed_during_observation');
    return {status:'source_records_match',authorized:false,source:{repoId:plan.repoId,sha:plan.sha,
      tree:plan.tree,workflowSha:plan.sha,runId:plan.runId,jobId:plan.jobId,attempt:plan.attempt},
      reviewRecords:candidates.map(r=>({id:String(r.id),actorId:String(r.user.id),state:r.state})),
      artifactCount:artifacts.total_count,expectedWorkerSha256:plan.workerSha256,
      independentReviewVerified:false,artifactProducerVerified:false,
      publicationBlocked:true,reason:artifacts.total_count===0?'no_ci_artifact':'artifact_producer_unverified'};
  }catch{return fail('provider_unavailable_or_malformed');}
}
