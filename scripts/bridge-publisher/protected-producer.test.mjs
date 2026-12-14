import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {inspectProducer, packageProof, producerAudience, jobPlan} from './protected-producer.mjs';
import {createHash} from 'node:crypto';
import {crc32,deflateRawSync,gzipSync} from 'node:zlib';
const hash=b=>createHash('sha256').update(b).digest('hex');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'a'.repeat(40),runId:'43',jobId:'44',attempt:'1'};
const worker=Buffer.from('synthetic worker'),config=Buffer.from('{}\n');
function entry(name,body){
 const h=Buffer.alloc(512);h.write(name);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);h.write(body.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);h[156]=48;h.write('ustar\x0000',257);
 h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);
 return Buffer.concat([h,body,Buffer.alloc((512-body.length%512)%512)]);
}
const tar=gzipSync(Buffer.concat([entry('proof.json',Buffer.from(JSON.stringify({head:source.sha,runId:source.runId,attempt:source.attempt,purpose:'offline-proof-only'})+'\n')),entry('upload-only.json',config),entry('worker.bundle.js',worker),Buffer.alloc(1024)]));
const proof={source,archiveSha256:hash(tar),archiveBytes:tar.length,workerSha256:hash(worker),workerBytes:worker.length,configSha256:hash(config),configBytes:config.length};
const name=Buffer.from('bridge-prebuilt-proof.tar.gz');
function zip({body=tar,method=0,descriptor=false,filename=name}={}){
 const flags=descriptor?8:0,bytes=method===8?deflateRawSync(body):body,crc=crc32(body);
 const l=Buffer.alloc(30),c=Buffer.alloc(46),e=Buffer.alloc(22),d=Buffer.alloc(descriptor?16:0);
 l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(flags,6);l.writeUInt16LE(method,8);l.writeUInt16LE(filename.length,26);
 if(descriptor){d.writeUInt32LE(0x08074b50);d.writeUInt32LE(crc,4);d.writeUInt32LE(bytes.length,8);d.writeUInt32LE(body.length,12);}
 else{l.writeUInt32LE(crc,14);l.writeUInt32LE(bytes.length,18);l.writeUInt32LE(body.length,22);}
 c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt16LE(method,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(body.length,24);c.writeUInt16LE(filename.length,28);c.writeUInt32LE(0x81a40000,38);
 e.writeUInt32LE(0x06054b50);e.writeUInt16LE(1,8);e.writeUInt16LE(1,10);e.writeUInt32LE(c.length+filename.length,12);e.writeUInt32LE(l.length+filename.length+bytes.length+d.length,16);
 return Buffer.concat([l,filename,bytes,d,c,filename,e]);
}
const expect=z=>({zipSha256:hash(z),zipBytes:z.length,proof});
const p={repository:'owner/private',repoId:'123',pr:'6',workflowId:'42',runId:'43',jobId:'44',attempt:'1',
sha:source.sha,tree:source.tree,reviewHead:"c".repeat(40),reviewBase:"d".repeat(40),workflowBlob:"e".repeat(40),workflowPath:'.github/workflows/ci.yml',jobName:'test',reviewIds:['45','46'],workerSha256:proof.workerSha256};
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
import {rootCertificates} from 'node:tls';
const rsa=rootCertificates.map(c=>new crypto.X509Certificate(c).publicKey)
  .find(k=>k.asymmetricKeyType==='rsa'&&k.asymmetricKeyDetails.modulusLength===2048&&k.asymmetricKeyDetails.publicExponent===65537n);
const jwk={...rsa.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'};
const enc=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const now=1900000000;
function setup(){
 const bytes=zip(), expected=structuredClone(expect(bytes));
 const pins={ci:p,expected,ownerId:'88',subject:'synthetic-subject',audience:'urn:test',
  workflowId:'50',caller:'.github/workflows/private.yml',called:'other/approved/.github/workflows/produce.yml',
  revision:'9'.repeat(40),runId:'51',buildId:'52',packageId:'53',artifactId:'54',
  buildName:'producer / build',packageName:'producer / package',kid:jwk.kid,
  keyHash:hash(rsa.export({type:'spki',format:'der'}))};
 const output={artifactId:'54',digest:'sha256:'+expected.zipSha256,jobId:'53',runId:'51',attempt:'1'};
 const claims={iss:'https://token.actions.githubusercontent.com',aud:producerAudience(pins,output),
  sub:pins.subject,iat:now-5,nbf:now-5,exp:now+120,jti:'synthetic-unique-id',
  repository:p.repository,repository_id:'123',repository_owner_id:'88',repository_visibility:'private',
  sha:p.sha,ref:'refs/heads/main',event_name:'workflow_dispatch',runner_environment:'github-hosted',
  workflow_ref:p.repository+'/'+pins.caller+'@refs/heads/main',workflow_sha:p.sha,
  job_workflow_ref:pins.called+'@'+pins.revision,job_workflow_sha:pins.revision,
  run_id:'51',run_attempt:'1',check_run_id:'53'};
 const run={id:51,workflow_id:50,path:pins.caller,run_attempt:1,event:'workflow_dispatch',
  head_branch:'main',head_sha:p.sha,repository:{id:123},head_repository:{id:123},
  status:'completed',conclusion:'success',referenced_workflows:[{path:claims.job_workflow_ref,sha:pins.revision}]};
 const jobs=[52,53].map(id=>({id,name:id===52?pins.buildName:pins.packageName,run_id:51,run_attempt:1,
  head_sha:p.sha,status:'completed',conclusion:'success',
  check_run_url:'https://api.github.com/repos/'+p.repository+'/check-runs/'+id}));
 const artifact={id:54,name:'bridge-proof',expired:false,digest:output.digest,size_in_bytes:bytes.length,
  workflow_run:{id:51,repository_id:123,head_repository_id:123,head_sha:p.sha,head_branch:'main'}};
 const records={run,jobs:{total_count:2,jobs},artifacts:{total_count:1,artifacts:[artifact]},output};
 const spent=new Set();
 const ports={clock:()=>now,keys:async()=>[jwk],get:fixture(),read:async()=>structuredClone(records),
  reserve:async keys=>{if(keys.some(k=>spent.has(k)))return false;keys.forEach(k=>spent.add(k));return true;}};
 const header={alg:'RS256',kid:'fixture',typ:'JWT'};
 const check=()=>inspectProducer(pins,{bytes,token:[enc(header),enc(claims),Buffer.alloc(256).toString('base64url')].join('.')},ports);
 return {pins,records,claims,header,ports,bytes,spent,check};
}
// Only synthetic records. No signing key, minted token or provider call.
function synthetic(t){
 const mock=t.mock.method(crypto,'verify',()=>true);syncBuiltinESMExports();
 t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
}
test('candidate has no credential path and packaging never executes input',()=>{
 const {pins,bytes}=setup();
 const plan=jobPlan(pins);
 assert.deepEqual(plan.build.permissions,{});
 assert.equal(plan.package.checkout,false);
 assert.equal(plan.enabled,false);
 assert.deepEqual(packageProof(tar,pins.expected),bytes);
 assert.equal(packageProof(Buffer.alloc(1024),pins.expected),null);
});
test('signed evidence alone never authorizes, even once',async t=>{
 synthetic(t);const f=setup();
 const r=await f.check();assert.equal(r.status,'producer_records_match');
 assert.equal(r.authorized,false);assert.equal(r.publicationBlocked,true);
 assert.equal((await f.check()).status,'hold');
});
test('real RSA rejects synthetic signature',async()=>assert.equal((await setup().check()).reason,'signature'));
for(const key of Object.keys(setup().claims).filter(k=>k!=='jti')){
 test('reject changed claim '+key,async t=>{
  synthetic(t);const f=setup();f.claims[key]='changed';
  assert.equal((await f.check()).status,'hold');assert.equal(f.spent.size,0);
 });
}
for(const [name,change] of Object.entries({
 'missing jti':f=>delete f.claims.jti,
 'future':f=>f.claims.iat=now+1,
 'expired':f=>f.claims.exp=now,
 'stale':f=>f.claims.iat=now-301,
 'not active':f=>f.claims.nbf=now+1,
 'lifetime':f=>f.claims.exp=now+601,
 'invalid clock':f=>f.ports.clock=()=>NaN,
 'wrong key':f=>f.pins.keyHash='0'.repeat(64),
 'duplicate key':f=>f.ports.keys=async()=>[jwk,jwk],
 'unavailable keys':f=>f.ports.keys=async()=>{throw Error()},
 'algorithm':f=>f.header.alg='none',
 'untrusted key URL':f=>f.header.jku='synthetic',
 'missing output':f=>delete f.records.output,
 'job output':f=>f.records.output.jobId='52',
 'upload digest':f=>f.records.output.digest='different',
 'artifact output':f=>f.records.output.artifactId='55',
 'failed upload':f=>f.records.jobs.jobs[1].conclusion='failure',
 'skipped build':f=>f.records.jobs.jobs[0].conclusion='skipped',
 'missing job':f=>f.records.jobs.jobs.shift(),
 'attempt':f=>f.records.run.run_attempt=2,
 'called revision':f=>f.records.run.referenced_workflows[0].sha=p.sha,
 'wrong check':f=>f.records.jobs.jobs[1].check_run_url='different',
 'duplicate artifact':f=>f.records.artifacts.total_count=2,
 'artifact digest':f=>f.records.artifacts.artifacts[0].digest='changed',
 'expired bytes':f=>f.records.artifacts.artifacts[0].expired=true,
 'foreign artifact':f=>f.records.artifacts.artifacts[0].workflow_run.repository_id=1,
 'untrusted bytes':f=>f.bytes[30]^=1,
 'inner pin':f=>f.pins.expected.proof.configSha256='8'.repeat(64),
 'private visibility':f=>f.ports.get=fixture(r=>r[''].private=false),
 'changed main':f=>f.ports.get=fixture(r=>r['/git/ref/heads/main'].object.sha='a'),
 'floating ref':f=>f.pins.revision='main',
 'shared job':f=>f.pins.packageId=f.pins.buildId,
 'readback drift':f=>{let i=0;f.ports.read=async()=>{if(i++)f.records.run.run_attempt++;return f.records}}
})){
 test('hold before reservation: '+name,async t=>{
  synthetic(t);const f=setup();change(f);
  assert.equal((await f.check()).status,'hold');assert.equal(f.spent.size,0);
 });
}
test('single reservation across twelve competing consumers',async t=>{
 synthetic(t);const f=setup();
 const results=await Promise.all(Array.from({length:12},()=>f.check()));
 assert.equal(results.filter(r=>r.status==='producer_records_match').length,1);
 assert.equal(results.filter(r=>r.reason==='replay').length,11);
 f.claims.jti='another';assert.equal((await f.check()).reason,'replay');
});
test('lost acknowledgement never retried and expires while spent',async t=>{
 synthetic(t);const f=setup(),reserve=f.ports.reserve;let calls=0;
 f.ports.reserve=async keys=>{calls++;await reserve(keys);throw Error('lost')};
 assert.equal((await f.check()).reason,'reservation_uncertain');assert.equal(calls,1);
 f.ports.reserve=reserve;assert.equal((await f.check()).reason,'replay');
 const g=setup();let times=[now,now,now+120];g.ports.clock=()=>times.shift();
 assert.equal((await g.check()).reason,'spent_time');assert.equal(g.spent.size,3);
});
test('privacy change after final producer read holds before reservation',async t=>{
 synthetic(t);const f=setup();let reads=0;
 f.ports.read=async()=>{
  if(++reads===2)f.ports.get=fixture(r=>r[''].private=false);
  return structuredClone(f.records);
 };
 assert.equal((await f.check()).reason,'source');
 assert.equal(f.spent.size,0);
});
test('privacy change during reservation burns the reservation',async t=>{
 synthetic(t);const f=setup(),reserve=f.ports.reserve;
 f.ports.reserve=async keys=>{
  const result=await reserve(keys);
  f.ports.get=fixture(r=>r[''].private=false);
  return result;
 };
 assert.equal((await f.check()).reason,'spent_source');
 assert.equal(f.spent.size,3);
 f.ports.reserve=reserve;
 f.ports.get=fixture();
 assert.equal((await f.check()).reason,'replay');
});
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createReplayStore,producerReader,previewPermit,buildCandidate} from './protected-producer.mjs';
test('atomic persistent replay reservation survives restart and partial collision',t=>{
 const dir=mkdtempSync(join(tmpdir(),'offline-replay-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const open=()=>new DatabaseSync(join(dir,'spent.db'));
 let db=open();
 assert.equal(createReplayStore(db)(['a','b','c']),true);
 db.close();db=open();
 try{
  const reserve=createReplayStore(db);
  assert.equal(reserve(['x','b','y']),false);
  assert.equal(reserve(['x','z','y']),true);
  assert.equal(reserve(['a','b','c']),false);
 }finally{db.close()}
});
test('producer reader pins GET paths and separate upload receipt',async t=>{
 synthetic(t);const f=setup(),r=f.records;let reads=0;
 const base='/repos/owner/private/actions/runs/51';
 const routes=new Map([[base,r.run],[base+'/attempts/1/jobs?per_page=100',r.jobs],
   [base+'/artifacts?per_page=100',r.artifacts]]);
 f.ports.read=producerReader(f.pins,async path=>{reads++;return routes.get(path)},
  async (...ids)=>{assert.deepEqual(ids,['51','1','53','54']);return r.output});
 assert.equal((await f.check()).status,'producer_records_match');assert.equal(reads,9);
});
test('offline build adapter only hands opaque bytes to packaging',async()=>{
 const f=setup();let requests=0;
 const result=await buildCandidate(f.pins,async plan=>{
  requests++;assert.equal(plan.source,p.sha);assert.deepEqual(plan.permissions,{});
  assert.equal(plan.network,false);assert.equal(plan.credentials,false);
  return tar;
 });
 assert.deepEqual(result,tar);assert.equal(requests,1);
 assert.equal(await buildCandidate(f.pins,async()=>Buffer.from('wrong')),null);
});
test('permit preview cannot turn a copied result into authority',async t=>{
 synthetic(t);const f=setup(),r=await f.check();
 assert.equal(previewPermit({...r},{archive:tar},{},now*1000).status,'hold');
 assert.equal(previewPermit(r,{archive:tar},{source:r.source},now*1000).reason,'publisher');
});
import {verifyRS256} from './protected-producer.mjs';
test('real RSA SHA256 verification of public self-signed certificate bytes, no private key',()=>{
 // The certificate is only a known signed message, never an OIDC trust root.
 const cert=rootCertificates.map(c=>new crypto.X509Certificate(c)).find(c=>
  c.publicKey.asymmetricKeyType==='rsa'&&c.publicKey.asymmetricKeyDetails.modulusLength>=2048&&
  c.raw.subarray(0,2).toString('hex')==='3082'&&c.raw.subarray(4,6).toString('hex')==='3082'&&
  c.raw.subarray(8+c.raw.readUInt16BE(6)).toString('hex').startsWith('300d06092a864886f70d01010b05000382')&&
  c.verify(c.publicKey));
 assert.ok(cert);
 const end=8+cert.raw.readUInt16BE(6);
 const msg=cert.raw.subarray(4,end),sig=cert.raw.subarray(end+20);
 assert.equal(verifyRS256(cert.publicKey,msg,sig),true);
 const changed=Buffer.from(msg);changed[0]^=1;
 assert.equal(verifyRS256(cert.publicKey,changed,sig),false);
});
test('JWT rejects duplicate member and noncanonical compact encoding',async t=>{
 synthetic(t);const f=setup();
 const fields=[enc(f.header),enc(f.claims),Buffer.alloc(256).toString('base64url')];
 for(const bad of [[fields[0]+'=',...fields.slice(1)],
  [fields[0],Buffer.from('{"iss":"other",'+JSON.stringify(f.claims).slice(1)).toString('base64url'),fields[2]]]){
  assert.equal((await inspectProducer(f.pins,{bytes:f.bytes,token:bad.join('.')},f.ports)).reason,'signature');
 }
});

test('artifact expiry after reservation burns it without certifying producer',async t=>{
 synthetic(t);const f=setup(),reserve=f.ports.reserve;
 f.ports.reserve=async keys=>{const ok=await reserve(keys);f.records.artifacts.artifacts[0].expired=true;return ok};
 assert.equal((await f.check()).reason,'spent_producer');
 assert.equal(f.spent.size,3);
 f.records.artifacts.artifacts[0].expired=false;f.ports.reserve=reserve;
 assert.equal((await f.check()).reason,'replay');
});
test('changed producer attempt after reservation burns it',async t=>{
 synthetic(t);const f=setup(),reserve=f.ports.reserve;
 f.ports.reserve=async keys=>{const ok=await reserve(keys);f.records.run.run_attempt=2;return ok};
 assert.equal((await f.check()).reason,'spent_producer');
 assert.equal(f.spent.size,3);
});
test('producer read error after reservation is spent not eligible',async t=>{
 synthetic(t);const f=setup(),reserve=f.ports.reserve,read=f.ports.read;
 f.ports.reserve=async keys=>{const ok=await reserve(keys);f.ports.read=async()=>{throw Error('unavailable')};return ok};
 assert.equal((await f.check()).reason,'spent_producer');
 assert.equal(f.spent.size,3);
 f.ports.reserve=reserve;f.ports.read=read;
 assert.equal((await f.check()).reason,'replay');
});
