import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { admit,publish,r2Store } from './publish.mjs';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const key=publicKey.export({format:'pem',type:'spki'});
const hash=b=>createHash('sha256').update(b).digest('hex');
const now=1700000000000, clock=()=>now;
const archive=Buffer.from('synthetic test archive, not private source');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'c'.repeat(40),runId:'456',jobId:'789',attempt:'1'};
const publisher={repoId:'321',ref:'refs/heads/release/bridge-publisher',workflowSha:'d'.repeat(40),runId:'654',jobId:'987',attempt:'1'};
const trusted={route:'bridge-artifact-publisher-v1',bucket:'vishar-release-artifacts',accountId:'e'.repeat(32),
  source,publisher,routeActive:true,independentIssuerVerified:true,providerEvidenceVerified:true,privacyVerified:true,budgetVerified:true,
  issuerPublicKey:key,issuerKeySha256:hash(publicKey.export({format:'der',type:'spki'}))};
function input(overrides={}) {
  const p={v:1,route:trusted.route,bucket:trusted.bucket,accountId:trusted.accountId,source,publisher,
    archiveSha256:hash(archive),archiveBytes:archive.length,issuedAt:now-1,expiresAt:now+1000,...overrides};
  const permitBytes=Buffer.from(JSON.stringify(p));return {permitBytes,signature:sign(null,permitBytes,privateKey),archive};
}
function memory() {
  const data=new Map();let writes=0;
  return {data,get writes(){return writes;},async createOnly(k,b){writes++;if(data.has(k))return 'exists';data.set(k,Buffer.from(b));return 'created';},
    async read(k){return data.get(k);}};
}
test('exact signed tuple admitted',()=>assert.equal(admit(input(),trusted,now).status,'eligible'));
for(const [name,change] of Object.entries({wrong_sha:{source:{...source,sha:'f'.repeat(40)}},wrong_tree:{source:{...source,tree:'f'.repeat(40)}},
  wrong_ci_job:{source:{...source,jobId:'100'}},wrong_ci_attempt:{source:{...source,attempt:'2'}},
  wrong_publisher_run:{publisher:{...publisher,runId:'100'}},wrong_workflow:{publisher:{...publisher,workflowSha:'f'.repeat(40)}},
  wrong_recipient:{bucket:'other'},wrong_account:{accountId:'f'.repeat(32)},expired:{expiresAt:now},future:{issuedAt:now+1},
  excessive_lifetime:{expiresAt:now+700000},bad_digest:{archiveSha256:'f'.repeat(64)},bad_size:{archiveBytes:1}})){
  test(name,async()=>{const m=memory();assert.equal((await publish(input(change),trusted,m,clock)).status,'hold');assert.equal(m.writes,0);});
}
test('tampered signature, key or bytes rejected',()=>{
  const i=input();i.signature[0]^=1;assert.equal(admit(i,trusted,now).reason,'bad_signature');
  assert.equal(admit(input(),{...trusted,issuerKeySha256:'f'.repeat(64)},now).reason,'bad_signature');
  assert.equal(admit({...input(),archive:Buffer.from('changed')},trusted,now).reason,'archive_mismatch');
});
for(const flag of ['routeActive','independentIssuerVerified','providerEvidenceVerified','privacyVerified','budgetVerified']){
  test('missing '+flag,async()=>{const m=memory();assert.equal((await publish(input(),{...trusted,[flag]:false},m,clock)).status,'hold');assert.equal(m.writes,0);});
}
test('concurrent duplicate permits store exactly one archive',async()=>{
  const m=memory();const results=await Promise.all(Array.from({length:12},()=>publish(input(),trusted,m,clock)));
  assert.equal(results.filter(r=>r.status==='stored_verified').length,1);assert.equal(m.data.size,2);
});
test('different publisher attempt cannot republish same source CI',async()=>{
  const m=memory();assert.equal((await publish(input(),trusted,m,clock)).status,'stored_verified');
  const p={...publisher,runId:'222'};assert.equal((await publish(input({publisher:p}),{...trusted,publisher:p},m,clock)).reason,'claim_not_acquired');
});
test('lost claim response spends permit; no upload or retry',async()=>{
  const m=memory(),real=m.createOnly;m.createOnly=async(k,b)=>{await real(k,b);throw Error('lost');};
  assert.equal((await publish(input(),trusted,m,clock)).reason,'claim_uncertain_no_retry');assert.equal(m.data.size,1);
  m.createOnly=real;assert.equal((await publish(input(),trusted,m,clock)).reason,'claim_not_acquired');assert.equal(m.data.size,1);
});
test('expiry after claim prevents archive',async()=>{
  const m=memory();let n=0;assert.equal((await publish(input(),trusted,m,()=>n++?now+1000:now)).reason,'expired_after_claim');assert.equal(m.data.size,1);
});
test('lost archive response cannot publish twice',async()=>{
  const m=memory(),real=m.createOnly;m.createOnly=async(k,b)=>{const r=await real(k,b);if(k.endsWith('.gz'))throw Error('lost');return r;};
  assert.equal((await publish(input(),trusted,m,clock)).reason,'archive_uncertain_no_retry');assert.equal(m.data.size,2);
  m.createOnly=real;assert.equal((await publish(input(),trusted,m,clock)).reason,'claim_not_acquired');
});
test('corrupt readback not success',async()=>{const m=memory();m.read=async()=>Buffer.from('wrong');assert.equal((await publish(input(),trusted,m,clock)).reason,'readback_mismatch');});
test('unavailable readback not success',async()=>{const m=memory();m.read=async()=>{throw Error('unavailable');};assert.equal((await publish(input(),trusted,m,clock)).reason,'readback_unavailable');});
test('storage adapter refuses non-route object names without invoking CLI',async()=>{
  const s=r2Store({accountId:'e'.repeat(32),accessKeyId:'synthetic',secretAccessKey:'synthetic',awsPath:'/nonexistent'});
  await assert.rejects(s.createOnly('other/secret',archive),/invalid object/);await assert.rejects(s.read('../other'),/invalid object/);
});

