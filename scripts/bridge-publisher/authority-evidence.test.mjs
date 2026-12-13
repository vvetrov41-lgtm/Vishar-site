import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createVerifiedAuthorityReader} from './authority-evidence.mjs';
import {reviewAttestationPolicyDigest} from './review-attestation.mjs';
const h=(s,n=40)=>s.repeat(n);
const hash=x=>createHash('sha256').update(x).digest('hex');
const now=1700000000123,sec=Math.floor(now/1000);
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const p={repository:'owner/private',repoId:'123',pr:'6',workflowId:'42',runId:'43',jobId:'44',attempt:'1',sha:h('a'),tree:h('b'),reviewHead:h('c'),reviewBase:h('d'),workflowBlob:h('e'),workflowPath:'.github/workflows/ci.yml',jobName:'test',reviewIds:['45'],workerSha256:h('f',64)};
const reviewPolicy={version:1,keys:[{keyId:'review-key',issuer:'independent',principal:'reviewer',repositoryIds:[123],publicKey:publicKey.export({format:'pem',type:'spki'}),notBefore:sec-100,notAfter:sec+100,revoked:false}]};
const policySha256=reviewAttestationPolicyDigest(reviewPolicy);
const scope={repositoryId:123,repository:p.repository,pullRequest:6,head:p.reviewHead,base:p.reviewBase,baseRef:'main',requestId:h('1',64),diffSha256:h('2',64),pathsSha256:h('3',64)};
const receipt={version:1,...scope,authorshipSha256:h('4',64),policySha256,resultSha256:h('5',64),issuer:'independent',principal:'reviewer',runner:'remote',sessionId:'session-12345',coverage:'full',verdict:'approve',issuedAt:sec-1,expiresAt:sec+60,keyId:'review-key'};
const scopeFields=Object.keys(scope);
const subject=hash('Vishar review subject v1\n'+JSON.stringify([...scopeFields,'authorshipSha256','policySha256'].map(k=>receipt[k])));
const reviewSnapshot={...scope,policySha256,authorship:{complete:true,digest:receipt.authorshipSha256,contributors:['author']},reviewerSession:{...Object.fromEntries(['issuer','principal','runner','sessionId','requestId','resultSha256','coverage','verdict'].map(k=>[k,receipt[k]])),subjectSha256:subject}};
const canonical=Buffer.from('Vishar review attestation v1\n'+JSON.stringify(Object.values(receipt)));
const reviewEnvelope={receipt,signature:sign(null,canonical,privateKey).toString('base64url')};
const enrollment={active:true,route:'bridge-artifact-publisher-v1',bucket:'vishar-release-artifacts',accountId:h('e',32),issuerKeySha256:h('6',64),epoch:1,reviewPolicySha256:policySha256,sourceRepository:p.repository,sourceRepositoryId:p.repoId};
const source={repoId:p.repoId,sha:p.sha,tree:p.tree,workflowSha:p.sha,runId:p.runId,jobId:p.jobId,attempt:p.attempt};
const context={route:enrollment.route,bucket:enrollment.bucket,accountId:enrollment.accountId,issuerKeySha256:enrollment.issuerKeySha256,routeActive:true,source,providerEvidenceVerified:true,independentIssuerVerified:true,privacyVerified:true,budgetVerified:true};
const run={id:43,workflow_id:42,run_attempt:1,path:p.workflowPath,event:'push',head_branch:'main',head_sha:p.sha,status:'completed',conclusion:'success',repository:{id:123},head_repository:{id:123}};
const records={'':{id:123,full_name:p.repository,private:true,visibility:'private'},'/git/ref/heads/main':{ref:'refs/heads/main',object:{sha:p.sha}},['/git/commits/'+p.sha]:{sha:p.sha,tree:{sha:p.tree}},['/git/commits/'+p.reviewHead]:{sha:p.reviewHead,tree:{sha:p.tree}},'/pulls/6':{number:6,merged:true,merge_commit_sha:p.sha,head:{sha:p.reviewHead,repo:{id:123}},base:{sha:p.reviewBase,ref:'main',repo:{id:123}}},'/actions/workflows/42':{id:42,path:p.workflowPath},['/contents/'+p.workflowPath+'?ref='+p.sha]:{type:'file',sha:p.workflowBlob,path:p.workflowPath},'/actions/runs/43':run,'/actions/runs/43/attempts/1/jobs?per_page=100':{total_count:1,jobs:[{id:44,run_id:43,run_attempt:1,head_sha:p.sha,name:'test',status:'completed',conclusion:'success'}]},'/pulls/6/reviews?per_page=100':[{id:45,commit_id:p.reviewHead,state:'COMMENTED',user:{id:99}}],'/actions/runs/43/artifacts?per_page=100':{total_count:0,artifacts:[]}};
const request={permitDigest:h('7',64),nonce:h('8',64),phase:'before_claim'};
let reads=0;
function make(mutate=()=>{},providerChange=()=>{}){
 const copy=structuredClone(records);providerChange(copy);
 return createVerifiedAuthorityReader({enrollment,clock:()=>now,readEvidence:async r=>{
 const e=structuredClone({...r,epoch:1,observedAt:now,context,sourcePlan:p,reviewSnapshot,reviewEnvelope,reviewPolicy,installationToken:'synthetic.installation-token'});mutate(e);return e;
 },fetchImpl:async(url,options)=>{
 reads++;assert.equal(options.method,'GET');
 const root='https://api.github.com/repos/'+p.repository;
 assert.ok(url.startsWith(root));const r=copy[url.slice(root.length)];assert.ok(r);return Response.json(r);
 }});
}
test('current source and independently signed review are both required by authority reader',async()=>{
 reads=0;const ok=await make()(request);assert.equal(reads,14);assert.equal(ok.context.source.sha,p.sha);assert.equal(ok.nonce,request.nonce);assert.equal(ok.observedAt,now);assert.equal(Object.hasOwn(ok,'installationToken'),false);
 await assert.rejects(make(e=>{e.reviewEnvelope.signature=h('A',86)})(request),/signed review/);
 await assert.rejects(make(e=>{e.reviewSnapshot.authorship.contributors=['reviewer']})(request),/signed review/);
 await assert.rejects(make(e=>{e.reviewPolicy.keys[0].revoked=true})(request),/review scope/);
 await assert.rejects(make(e=>{e.context.providerEvidenceVerified=false})(request),/upstream/);
 await assert.rejects(make(e=>{e.sourcePlan.repoId='124'})(request),/review scope/);
 await assert.rejects(make(()=>{},r=>{r['/git/ref/heads/main'].object.sha=h('f')})(request),/source evidence/);
});
