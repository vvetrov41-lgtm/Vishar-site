// Offline contract only. No runner, upload, issuer, permit or publication authority.
import {createHash,createPublicKey,verify,constants} from 'node:crypto';
import {crc32} from 'node:zlib';
import {isDeepStrictEqual as equal} from 'node:util';
import {admit} from './publish.mjs';
import {observeSource} from './observe-source.mjs';
import {verifyProofArchive} from './verify-proof-archive.mjs';
import {verifyProofZip} from './verify-proof-zip.mjs';

const issuer='https://token.actions.githubusercontent.com';
const hash=b=>createHash('sha256').update(b).digest('hex');
const hold=reason=>({status:'hold',reason,authorized:false,publicationBlocked:true});
const id=x=>typeof x==='string'&&/^[1-9][0-9]{0,15}$/.test(x)&&Number.isSafeInteger(+x);
const matches=(o,fields)=>Object.entries(fields).every(([k,v])=>v!==undefined&&o?.[k]===v);
const label=s=>typeof s==='string'&&s.length>0&&s.length<=512&&!/[\x00-\x1f]/.test(s);

export function jobPlan(p){
 const c=p.ci;
 if(typeof c.repository!=='string'||!/^[\w-]+\/[\w.-]+$/.test(c.repository)||
    /\/\.{1,2}$/.test(c.repository)||!id(c.repoId)||!id(c.jobId)||!id(c.runId)||
    !id(c.workflowId)||typeof c.sha!=='string'||!/^[a-f0-9]{40}$/.test(c.sha)||
    !['ownerId','workflowId','runId','buildId','packageId','artifactId'].every(k=>id(p[k]))||
    ![p.subject,p.audience,p.kid,p.buildName,p.packageName].every(label)||
    typeof p.revision!=='string'||!/^([a-f0-9]{40})$/.test(p.revision)||
    !/^\.github\/workflows\/[\w-]+\.ya?ml$/.test(p.caller)||
    !/^[\w-]+\/[\w.-]+\/\.github\/workflows\/[\w-]+\.ya?ml$/.test(p.called)||
    c.attempt!=='1'||p.runId===c.runId||p.buildName===p.packageName||
    new Set([p.buildId,p.packageId,c.jobId]).size!==3||
    p.workflowId===c.workflowId||p.caller===c.workflowPath)throw Error('plan');
 return {enabled:false,uses:p.called+'@'+p.revision,inheritSecrets:false,
  build:{runner:'fresh-private',permissions:{},network:false,credentials:false,
   source:c.sha,output:'opaque-tar',sharedWorkspace:false},
  package:{runner:'fresh-private',permissions:{'id-token':'write'},checkout:false,
   executeCandidate:false,sharedWorkspace:false,upload:false,requiresOneUsePermit:true}};
}

// Fixed stored ZIP profile. No filesystem paths, candidate commands or extraction.
export function packageProof(input,expected){
 try{
  if(!Buffer.isBuffer(input)||input.length>262144)return null;
  const body=Buffer.from(input);
  if(verifyProofArchive(body,expected.proof).status!=='archive_bytes_match')return null;
  const name=Buffer.from('bridge-prebuilt-proof.tar.gz');
  const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20,4);
  local.writeUInt32LE(crc32(body),14);
  local.writeUInt32LE(body.length,18);
  local.writeUInt32LE(body.length,22);
  local.writeUInt16LE(name.length,26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(0x314,4);
  local.copy(central,6,4,30);
  central.writeUInt32LE(0x81a40000,38);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1,8);
  end.writeUInt16LE(1,10);
  end.writeUInt32LE(central.length+name.length,12);
  end.writeUInt32LE(local.length+name.length+body.length,16);
  const bytes=Buffer.concat([local,name,body,central,name,end]);
  return verifyProofZip(bytes,expected).status==='zip_and_archive_bytes_match'?bytes:null;
 }catch{return null;}
}

// Packager computes this from its own successful upload output, never workflow inputs.
// ARM recomputes from trusted pins and independent output readback.
export function producerAudience(p,o){
 const c=p.ci,b=p.expected.proof;
 return p.audience+':'+hash(JSON.stringify(['bridge-proof-v1',c.repoId,c.sha,c.tree,c.workflowId,
  c.runId,c.jobId,c.attempt,p.caller,p.called,p.revision,p.workflowId,p.buildId,
  o.runId,o.attempt,o.jobId,o.artifactId,o.digest,p.expected.zipBytes,
  b.archiveSha256,b.archiveBytes,b.workerSha256,b.workerBytes,b.configSha256,b.configBytes]));
}

function decode(s){
 if(!/^[A-Za-z0-9_-]+$/.test(s))throw Error();
 const b=Buffer.from(s,'base64url');
 if(b.toString('base64url')!==s)throw Error();
 return b;
}
function json(s){
 const b=decode(s),o=JSON.parse(b.toString());
 // Narrow canonical profile rejects duplicate names, invalid UTF-8 and ambiguous encodings.
 if(!o||Array.isArray(o)||typeof o!=='object'||!Buffer.from(JSON.stringify(o)).equals(b))throw Error();
 return o;
}
export function verifyRS256(key,message,signature){
 return key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails.modulusLength>=2048&&
  verify('RSA-SHA256',message,{key,padding:constants.RSA_PKCS1_PADDING},signature);
}
async function authenticate(token,p,keys){
 if(typeof token!=='string'||token.length>16384)return null;
 const parts=token.split('.');
 if(parts.length!==3)return null;
 const [h,b,s]=parts,header=json(h);
 if(!equal(header,{alg:'RS256',typ:'JWT',kid:p.kid}))return null;
 const list=await keys(issuer);
 if(!Array.isArray(list)||list.length>64)return null;
 const found=list.filter(k=>k.kid===p.kid);
 if(found.length!==1)return null;
 const k=found[0];
 if(!matches(k,{kty:'RSA',alg:'RS256',use:'sig',e:'AQAB'})||k.d!==undefined||
    typeof k.n!=='string'||k.n.length>1400)return null;
 const key=createPublicKey({key:{kty:'RSA',n:k.n,e:k.e},format:'jwk'});
 if(key.asymmetricKeyDetails.modulusLength<2048||
    hash(key.export({type:'spki',format:'der'}))!==p.keyHash||
    !verifyRS256(key,Buffer.from(h+'.'+b),decode(s)))return null;
 return json(b);
}
function fresh(c,t){
 return [c.iat,c.nbf,c.exp,t].every(v=>Number.isSafeInteger(v)&&v>0)&&
  c.nbf<=t&&c.iat<=t&&t<c.exp&&t-c.iat<=300&&c.exp-c.iat<=600&&c.exp-c.nbf<=600;
}
function recordsMatch(p,r,c){
 const {run,jobs,artifacts,output}=r,src=p.ci;
 const done={status:'completed',conclusion:'success',head_sha:src.sha,run_attempt:1};
 const digest='sha256:'+p.expected.zipSha256;
 if(!matches(run,{...done,id:+p.runId,workflow_id:+p.workflowId,path:p.caller,
   head_branch:'main',event:'workflow_dispatch'})||run.repository.id!==+src.repoId||
   run.head_repository.id!==+src.repoId||!Array.isArray(run.referenced_workflows)||
   run.referenced_workflows.length!==1||
   !matches(run.referenced_workflows[0],{path:p.called+'@'+p.revision,sha:p.revision})||
   jobs.total_count!==2||!Array.isArray(jobs.jobs)||jobs.jobs.length!==2)return false;
 for(const [job,name] of [[p.buildId,p.buildName],[p.packageId,p.packageName]]){
  if(!jobs.jobs.some(j=>matches(j,{...done,id:+job,name,run_id:+p.runId,
    check_run_url:'https://api.github.com/repos/'+src.repository+'/check-runs/'+job})))return false;
 }
 if(artifacts.total_count!==1||!Array.isArray(artifacts.artifacts)||artifacts.artifacts.length!==1)return false;
 const a=artifacts.artifacts[0];
 return matches(a,{id:+p.artifactId,digest,name:'bridge-proof',size_in_bytes:p.expected.zipBytes,expired:false})&&
  matches(a.workflow_run,{id:+p.runId,repository_id:+src.repoId,head_repository_id:+src.repoId,
   head_sha:src.sha,head_branch:'main'})&&
  equal(output,{artifactId:p.artifactId,digest,runId:p.runId,attempt:'1',jobId:p.packageId})&&
  label(c.jti)&&matches(c,{iss:issuer,sub:p.subject,aud:producerAudience(p,output),
   repository:src.repository,repository_id:src.repoId,repository_owner_id:p.ownerId,
   repository_visibility:'private',ref:'refs/heads/main',sha:src.sha,event_name:'workflow_dispatch',
   runner_environment:'github-hosted',workflow_ref:src.repository+'/'+p.caller+'@refs/heads/main',
   workflow_sha:src.sha,job_workflow_ref:p.called+'@'+p.revision,job_workflow_sha:p.revision,
   run_id:p.runId,run_attempt:'1',check_run_id:p.packageId});
}

// Trusted ports only. reserve must atomically insert ALL keys durably or refuse.
// Never retry a lost acknowledgement. This ledger is separate from the ARM permit.
export async function inspectProducer(pins,input,ports){
 let stage='invalid_plan';
 try{
  const p=structuredClone(pins);
  jobPlan(p);
  if(!Buffer.isBuffer(input.bytes)||input.bytes.length>524288)return hold('bytes');
  const bytes=Buffer.from(input.bytes);
  stage='signature';
  const c=await authenticate(input.token,p,ports.keys);
  if(!c)return hold(stage);
  const start=ports.clock();
  if(!fresh(c,start))return hold('time');
  stage='provider';
  const read=async()=>structuredClone(await ports.read(p.runId,'1',p.packageId,p.artifactId));
  const r=await read();
  if(!recordsMatch(p,r,c))return hold('binding');
  if(verifyProofZip(bytes,p.expected).status!=='zip_and_archive_bytes_match')return hold('bytes');
  if(!recordsMatch(p,await read(),c))return hold('drift');
  // Bind the source privacy/head snapshot to the final producer read.
  const source=await observeSource(p.ci,ports.get);
  if(source.status!=='source_records_match'||!equal(source.source,p.expected.proof.source)||
     source.expectedWorkerSha256!==p.expected.proof.workerSha256)return hold('source');
  const before=ports.clock();
  if(before<start||!fresh(c,before))return hold('time');
  stage='reservation_uncertain';
  const keys=['jti/'+hash(JSON.stringify([issuer,c.jti])),
   'job/'+[c.repository_id,c.run_id,c.run_attempt,c.check_run_id].join('/'),
   'artifact/'+c.repository_id+'/'+p.artifactId];
  const result=await ports.reserve(keys);
  if(result!==true)return hold(result===false?'replay':stage);
  // The reservation remains spent on any uncertainty after acceptance.
  stage='spent_producer';
  if(!recordsMatch(p,await read(),c))return hold(stage);
  // Read source after producer records, never the other way around.
  stage='spent_source';
  const settledSource=await observeSource(p.ci,ports.get);
  if(settledSource.status!=='source_records_match'||!equal(settledSource.source,p.expected.proof.source)||
     settledSource.expectedWorkerSha256!==p.expected.proof.workerSha256)return hold('spent_source');
  const end=ports.clock();
  if(end<before||!fresh(c,end))return hold('spent_time');
  const resultRecord={status:'producer_records_match',source:settledSource.source,artifactId:p.artifactId,
   audience:c.aud,archiveSha256:p.expected.proof.archiveSha256,authorized:false,
   publicationBlocked:true,independentReviewVerified:false};
  receipts.set(resultRecord,{source:structuredClone(settledSource.source),digest:p.expected.proof.archiveSha256,
   observed:end,expires:c.exp});
  return resultRecord;
 }catch{return hold(stage);}
}

const receipts=new WeakMap();
// Preview only. Cannot mint a permit, populate trust flags, or call publish.
// The existing publisher must still independently re-admit and reserve on write.
export function previewPermit(record,input,trusted,nowMs){
 const receipt=receipts.get(record);
 if(!receipt||!Number.isSafeInteger(nowMs)||nowMs<receipt.observed*1000||nowMs>=receipt.expires*1000||
    !equal(receipt.source,trusted?.source))return hold('receipt');
 const check=admit(input,trusted,nowMs);
 if(check.status!=='eligible'||check.digest!==receipt.digest)return hold('publisher');
 return {status:'permit_records_match',authorized:false,publicationBlocked:true};
}

// This adapter belongs in the untrusted build job only. The separately supplied
// isolated runner has no package/issuer interfaces. Never run a local fallback.
export async function buildCandidate(pins,isolatedBuild){
 try{
  const p=structuredClone(pins);
  const plan=jobPlan(p);
  if(typeof plan.build.source!=='string'||!/^[a-f0-9]{40}$/.test(plan.build.source)||
     plan.build.source!==p.expected.proof.source.sha)return null;
  const raw=await isolatedBuild(Object.freeze({...plan.build,uses:plan.uses}));
  if(!Buffer.isBuffer(raw)||raw.length>262144)return null;
  const bytes=Buffer.from(raw);
  return verifyProofArchive(bytes,p.expected.proof).status==='archive_bytes_match'?bytes:null;
 }catch{return null;}
}

// Authenticated GET and independent job-output readback are distinct trusted ports.
// Never infer upload ownership from the artifact inventory.
export function producerReader(pins,get,readOutput){
 const p=structuredClone(pins);
 jobPlan(p);

 const root='/repos/'+p.ci.repository+'/actions/runs/'+p.runId;
 return async (...ids)=>{
  if(!equal(ids,[p.runId,'1',p.packageId,p.artifactId]))throw Error('tuple');
  return {run:await get(root),jobs:await get(root+'/attempts/1/jobs?per_page=100'),
   artifacts:await get(root+'/artifacts?per_page=100'),output:await readOutput(...ids)};
 };
}

// For an isolated local SQLite owner only. A hosted authority needs a single
// independent durable writer across all replicas, never one database per job.
export function createReplayStore(db){
 db.exec('CREATE TABLE IF NOT EXISTS producer_spent (k TEXT PRIMARY KEY NOT NULL) STRICT');
 const add=db.prepare('INSERT INTO producer_spent(k) VALUES (?) ON CONFLICT(k) DO NOTHING');
 return keys=>{
  if(!Array.isArray(keys)||keys.length!==3||!keys.every(label))throw Error('keys');
  db.exec('BEGIN IMMEDIATE');
  try{
   for(const key of keys){
    if(add.run(key).changes!==1){db.exec('ROLLBACK');return false}
   }
   db.exec('COMMIT');
   return true;
  }catch(e){
   try{db.exec('ROLLBACK')}catch{}
   throw e;
  }
 };
}
