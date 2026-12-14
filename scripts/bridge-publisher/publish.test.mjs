import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync,writeFileSync,rmSync,readFileSync,existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admit,publish as publishCandidate,r2Store,r2BindingStore } from './publish.mjs';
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
// Only test fixtures supply this observation; no real authority port is enrolled.
function policy(t,change={}) {return async ({permitDigest,phase,nonce})=>({permitDigest,phase,nonce,epoch:1,observedAt:now,context:t,...change});}
function publish(i,t,store,c=clock,reader=policy(t)){return publishCandidate(i,t,store,c,reader);}
// All publication tests exercise the same registered immutable R2 adapter.
// The executable is a local file-backed fixture and never performs networking.
const fixtures=[];
after(()=>{for(const dir of fixtures)rmSync(dir,{recursive:true,force:true});});
function storageFixture(accountId=trusted.accountId) {
  const dir=mkdtempSync(join(tmpdir(),'bridge-store-fixture-'));fixtures.push(dir);
  const awsPath=join(dir,'aws');
  const script=`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),dir=__dirname;
const args=process.argv.slice(2),arg=k=>args[args.indexOf(k)+1];
if(arg('--endpoint-url')!=='https://${accountId}.r2.cloudflarestorage.com'||arg('--bucket')!=='vishar-release-artifacts'||process.env.AWS_ACCESS_KEY_ID!=='synthetic'||process.env.AWS_MAX_ATTEMPTS!=='1')process.exit(9);
const file=path.join(dir,path.basename(arg('--key'))),mode=fs.existsSync(path.join(dir,'mode'))?fs.readFileSync(path.join(dir,'mode'),'utf8'):'';
fs.appendFileSync(path.join(dir,'calls'),args.includes('put-object')?'P':'G');
if(args.includes('put-object')){
 if(arg('--if-none-match')!=='*')process.exit(9);
 try{fs.writeFileSync(file,fs.readFileSync(arg('--body')),{flag:'wx'});}catch(e){
  if(e.code!=='EEXIST')process.exit(9);
  console.error('An error occurred (PreconditionFailed) when calling the PutObject operation (reached max retries: 0): fixture');process.exit(254);
 }
 if((mode==='lost_claim'&&file.endsWith('claim.json'))||(mode==='lost_archive'&&file.endsWith('archive.tar.gz')))process.exit(255);
}else if(args.includes('get-object')){
 if(mode==='read_unavailable'||arg('--range')!=='bytes=0-262144')process.exit(9);
 fs.writeFileSync(args.at(-1),mode==='read_corrupt'?Buffer.from('wrong'):fs.readFileSync(file));
}else process.exit(9);
`;
  writeFileSync(awsPath,script,{mode:0o700});
  const store=r2Store({accountId,accessKeyId:'synthetic',secretAccessKey:'synthetic',awsPath});
  const calls=()=>existsSync(join(dir,'calls'))?readFileSync(join(dir,'calls'),'utf8'):'';
  return {store,get writes(){return calls().split('P').length-1;},get calls(){return calls().length;},
    get data(){return new Map(['claim.json','archive.tar.gz'].filter(n=>existsSync(join(dir,n))).map(n=>[n,readFileSync(join(dir,n))]));},
    set mode(v){writeFileSync(join(dir,'mode'),v);}};
}
test('exact signed tuple admitted',()=>assert.equal(admit(input(),trusted,now).status,'eligible'));
for(const [name,change] of Object.entries({wrong_sha:{source:{...source,sha:'f'.repeat(40)}},wrong_tree:{source:{...source,tree:'f'.repeat(40)}},
  wrong_ci_job:{source:{...source,jobId:'100'}},wrong_ci_attempt:{source:{...source,attempt:'2'}},
  wrong_publisher_run:{publisher:{...publisher,runId:'100'}},wrong_workflow:{publisher:{...publisher,workflowSha:'f'.repeat(40)}},
  wrong_recipient:{bucket:'other'},wrong_account:{accountId:'f'.repeat(32)},expired:{expiresAt:now},future:{issuedAt:now+1},
  excessive_lifetime:{expiresAt:now+700000},bad_digest:{archiveSha256:'f'.repeat(64)},bad_size:{archiveBytes:1}})){
  test(name,async()=>{const m=storageFixture();assert.equal((await publish(input(change),trusted,m.store,clock)).status,'hold');assert.equal(m.calls,0);});
}
test('tampered signature, key or bytes rejected',()=>{
  const i=input();i.signature[0]^=1;assert.equal(admit(i,trusted,now).reason,'bad_signature');
  assert.equal(admit(input(),{...trusted,issuerKeySha256:'f'.repeat(64)},now).reason,'bad_signature');
  assert.equal(admit({...input(),archive:Buffer.from('changed')},trusted,now).reason,'archive_mismatch');
});
for(const flag of ['routeActive','independentIssuerVerified','providerEvidenceVerified','privacyVerified','budgetVerified']){
  test('missing '+flag,async()=>{const m=storageFixture();assert.equal((await publish(input(),{...trusted,[flag]:false},m.store,clock)).status,'hold');assert.equal(m.calls,0);});
}
test('concurrent duplicate permits store exactly one archive',async()=>{
  const m=storageFixture();const results=await Promise.all(Array.from({length:12},()=>publish(input(),trusted,m.store,clock)));
  assert.equal(results.filter(r=>r.status==='stored_verified').length,1);assert.equal(m.data.size,2);
});
test('different publisher attempt cannot republish same source CI',async()=>{
  const m=storageFixture();assert.equal((await publish(input(),trusted,m.store,clock)).status,'stored_verified');
  const p={...publisher,runId:'222'};assert.equal((await publish(input({publisher:p}),{...trusted,publisher:p},m.store,clock)).reason,'claim_not_acquired');
});
test('lost claim response spends permit; no upload or retry',async()=>{
  const m=storageFixture();m.mode='lost_claim';
  assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_uncertain_no_retry');assert.equal(m.data.size,1);assert.equal(m.calls,1);
  m.mode='';assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_not_acquired');assert.equal(m.data.size,1);
});
test('expiry after claim prevents archive',async()=>{
  const m=storageFixture();let n=0;assert.equal((await publish(input(),trusted,m.store,()=>n++?now+1000:now)).reason,'expired_after_claim');assert.equal(m.data.size,1);assert.equal(m.calls,1);
});
test('lost archive response cannot publish twice',async()=>{
  const m=storageFixture();m.mode='lost_archive';
  assert.equal((await publish(input(),trusted,m.store,clock)).reason,'archive_uncertain_no_retry');assert.equal(m.data.size,2);assert.equal(m.calls,2);
  m.mode='';assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_not_acquired');
});
test('corrupt readback not success',async()=>{const m=storageFixture();m.mode='read_corrupt';assert.equal((await publish(input(),trusted,m.store,clock)).reason,'readback_mismatch');});
test('unavailable readback not success',async()=>{const m=storageFixture();m.mode='read_unavailable';assert.equal((await publish(input(),trusted,m.store,clock)).reason,'readback_unavailable');});
test('storage adapter refuses non-route object names without invoking CLI',async()=>{
  const s=r2Store({accountId:'e'.repeat(32),accessKeyId:'synthetic',secretAccessKey:'synthetic',awsPath:'/nonexistent'});
  await assert.rejects(s.createOnly('other/secret',archive),/invalid object/);await assert.rejects(s.read('../other'),/invalid object/);
});

test('reject signed JSON duplicate keys and noncanonical representation',()=>{
  const i=input(),raw=i.permitBytes.toString();
  for(const text of [raw.replace('"v":1','"v":1,"v":1'),' '+raw]){
    const permitBytes=Buffer.from(text);
    assert.equal(admit({...i,permitBytes,signature:sign(null,permitBytes,privateKey)},trusted,now).reason,'noncanonical_permit');
  }
});
test('archive snapshot cannot be changed after admission',async()=>{
  const i=input();i.archive=Buffer.from(archive);
  const m=storageFixture();let n=0;
  assert.equal((await publish(i,trusted,m.store,()=>{if(n++)i.archive.fill(0);return now;})).status,'stored_verified');
  assert.deepEqual([...m.data.values()][1],archive);
});
test('credential format fails before spawning an adapter',()=>{
  for(const cfg of [{accessKeyId:1},{secretAccessKey:'bad\nvalue'},{sessionToken:'bad token'}])
    assert.throws(()=>r2Store({accountId:'e'.repeat(32),accessKeyId:'synthetic',secretAccessKey:'synthetic',awsPath:'/nonexistent',...cfg}),/invalid storage configuration/);
});
test('real subprocess adapter classifies only explicit service rejection and never leaks stderr',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bridge-aws-stub-'));
  const k='bridge/releases/123/'+'a'.repeat(40)+'/456/1/claim.json';
  try{
    const awsPath=join(dir,'aws');
    const make=body=>writeFileSync(awsPath,'#!/bin/sh\n'+body+'\n',{mode:0o700});
    const s=r2Store({accountId:'e'.repeat(32),accessKeyId:'synthetic',secretAccessKey:'synthetic',sessionToken:'synthetic-session',awsPath});
    make('test "$AWS_MAX_ATTEMPTS" = 1 && test "$AWS_SESSION_TOKEN" = synthetic-session && test "$AWS_EC2_METADATA_DISABLED" = true || exit 9\ncase "$*" in *"--if-none-match *"*) exit 0;; *) exit 8;; esac');
    assert.equal(await s.createOnly(k,archive),'created');
    for(const code of ['PreconditionFailed','ObjectLockedByBucketPolicy']){
      for(const suffix of ['', ' (reached max retries: 0)']){
        make('echo "An error occurred ('+code+') when calling the PutObject operation'+suffix+': synthetic" >&2\nexit 254');
        assert.equal(await s.createOnly(k,archive),'exists');
      }
    }
    for(const diagnostic of [
      'An error occurred (PreconditionFailed) when calling the PutObject operation (reached max retries: 1): synthetic',
      'An error occurred (PreconditionFailed) when calling the GetObject operation (reached max retries: 0): synthetic',
      'An error occurred (AccessDenied) when calling the PutObject operation (reached max retries: 0): synthetic',
    ]){
      make('echo "'+diagnostic+'" >&2\nexit 254');
      await assert.rejects(s.createOnly(k,archive),e=>e.message==='storage outcome not confirmed');
    }
    make('echo "An error occurred (PreconditionFailed) when calling the PutObject operation: synthetic" >&2\nexit 255');
    await assert.rejects(s.createOnly(k,archive),e=>e.message==='storage outcome not confirmed');
    make('echo "synthetic secret must not appear" >&2\nexit 254');
    await assert.rejects(s.createOnly(k,archive),e=>e.message==='storage outcome not confirmed');
    make('for a in "$@"; do last="$a"; done\nprintf abc > "$last"');
    assert.deepEqual(await s.read(k),Buffer.from('abc'));
    make('for a in "$@"; do last="$a"; done\ndd if=/dev/zero of="$last" bs=262145 count=1 2>/dev/null');
    await assert.rejects(s.read(k),/oversized object/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('mismatched registered adapter destination holds before any CLI call',async()=>{
  const m=storageFixture('f'.repeat(32));
  assert.equal((await publish(input(),trusted,m.store,clock)).reason,'storage_destination_mismatch');
  assert.equal(m.calls,0);
});
test('unregistered, cloned or proxied adapter cannot impersonate registered destination',async()=>{
  const m=storageFixture();
  const fake={accountId:trusted.accountId,bucket:trusted.bucket,createOnly:m.store.createOnly,read:m.store.read};
  for(const store of [fake,{...m.store},new Proxy(m.store,{}),null,undefined]){
    assert.equal((await publish(input(),trusted,store,clock)).reason,'storage_destination_mismatch');
  }
  assert.equal(m.calls,0);
  assert(Object.isFrozen(m.store));
  assert.throws(()=>{m.store.createOnly=()=>{};},TypeError);
  assert.throws(()=>{m.store.read=()=>{};},TypeError);
  assert.equal((await publish(input(),trusted,m.store,clock)).status,'stored_verified');
  assert.equal(m.calls,3);
});

test('invalid or regressing clock after claim cannot publish an archive',async()=>{
  for(const invalid of [NaN,Infinity,-Infinity,now-1,now+0.5,undefined]){
    const m=storageFixture();let n=0;
    assert.equal((await publish(input(),trusted,m.store,()=>n++?invalid:now)).reason,'clock_invalid_after_claim');
    assert.equal(m.calls,1);assert.equal(m.data.size,1);
    assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_not_acquired');
  }
});
test('clock failure after claim remains a controlled hold',async()=>{
  const m=storageFixture();let n=0;
  assert.equal((await publish(input(),trusted,m.store,()=>{if(n++)throw Error('clock unavailable');return now;})).reason,'clock_invalid_after_claim');
  assert.equal(m.calls,1);assert.equal(m.data.size,1);
});
test('invalid or unavailable initial clock never reserves a claim',async()=>{
  for(const bad of [()=>undefined,()=>NaN,()=>Infinity,()=>now+0.5,()=>{throw Error('clock unavailable');}]){
    const m=storageFixture();
    assert.equal((await publish(input(),trusted,m.store,bad)).reason,'clock_invalid_before_claim');
    assert.equal(m.calls,0);
  }
});

test('route revoked after claim must not write archive',async()=>{
 const m=storageFixture();
 const reader=async req=>policy({...trusted,routeActive:req.phase==='before_claim'})(req);
 const result=await publish(input(),trusted,m.store,clock,reader);
 assert.equal(result.status,'hold');assert.equal(m.writes,1);assert.equal(m.data.size,1);
});

test('authority reader is mandatory; no legacy fallback',async()=>{
 const m=storageFixture();assert.equal((await publishCandidate(input(),trusted,m.store,clock)).reason,'authority_reader_required');assert.equal(m.calls,0);
});
test('stale, foreign permit or future observation stops before reserve',async()=>{
 for(const change of [{observedAt:now-5001},{observedAt:now+1},{permitDigest:'f'.repeat(64)},{epoch:0}]){
  const m=storageFixture();assert.equal((await publish(input(),trusted,m.store,clock,policy(trusted,change))).reason,'authority_invalid_before_claim');assert.equal(m.calls,0);
 }
});
test('changed epoch after claim blocks archive and retains reservation',async()=>{
 const m=storageFixture(),reader=async req=>policy(trusted,{epoch:req.phase==='before_claim'?1:2})(req);
 assert.equal((await publish(input(),trusted,m.store,clock,reader)).reason,'authority_invalid_after_claim');assert.equal(m.data.size,1);
 assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_not_acquired');
});
test('unavailable authority after claim retains reservation',async()=>{
 const m=storageFixture(),reader=async req=>{if(req.phase==='before_archive')throw Error('lost');return policy(trusted)(req)};
 assert.equal((await publish(input(),trusted,m.store,clock,reader)).reason,'authority_unavailable_after_claim');assert.equal(m.calls,1);
 assert.equal((await publish(input(),trusted,m.store,clock)).reason,'claim_not_acquired');
});
test('authority read unavailable before claim prevents storage access',async()=>{
 const m=storageFixture();assert.equal((await publish(input(),trusted,m.store,clock,async()=>{throw Error('lost')})).reason,'authority_unavailable_before_claim');assert.equal(m.calls,0);
});

test('previous phase observation replay after claim is not authority',async()=>{
 const m=storageFixture();let first;
 const reader=async req=>{if(!first)first=await policy(trusted)(req);return first};
 assert.equal((await publish(input(),trusted,m.store,clock,reader)).reason,'authority_invalid_after_claim');
 assert.equal(m.calls,1);assert.equal(m.data.size,1);
});
test('wrong challenge or phase refuses before reserve',async()=>{
 for(const change of [{nonce:'a'.repeat(64)},{phase:'before_archive'}]){
  const m=storageFixture();
  assert.equal((await publish(input(),trusted,m.store,clock,policy(trusted,change))).reason,'authority_invalid_before_claim');
  assert.equal(m.calls,0);
 }
});
test('regressing authority observation after claim refuses archive',async()=>{
 const m=storageFixture(),reader=req=>policy(trusted,{observedAt:req.phase==='before_claim'?now:now-1})(req);
 assert.equal((await publish(input(),trusted,m.store,clock,reader)).reason,'authority_invalid_after_claim');
 assert.equal(m.calls,1);
});

test('owner runtime binding uses same permit fence and atomic create-only transport',async()=>{
 const objects=new Map(),calls=[];
 const binding={
  async put(k,bytes,opts){
   calls.push('P');
   assert.equal(opts.onlyIf.get('If-None-Match'),'*');
   if(objects.has(k))return null;
   objects.set(k,Buffer.from(bytes));
   return {key:k,size:bytes.length};
  },
  async get(k){
   calls.push('G');
   const bytes=objects.get(k);
   return bytes?{key:k,size:bytes.length,body:new Response(bytes).body}:null;
  }
 };
 const store=r2BindingStore({accountId:trusted.accountId,bucket:trusted.bucket,binding});
 assert.equal(Object.hasOwn(store,'delete'),false);
 assert.equal(Object.hasOwn(store,'list'),false);
 const wrong=r2BindingStore({accountId:'f'.repeat(32),bucket:trusted.bucket,binding});
 assert.equal((await publish(input(),trusted,wrong)).reason,'storage_destination_mismatch');
 assert.equal((await publish(input(),trusted,store,clock,async()=>null)).status,'hold');
 assert.deepEqual(calls,[]);
 const results=await Promise.all([publish(input(),trusted,store),publish(input(),trusted,store)]);
 assert.equal(results.filter(x=>x.status==='stored_verified').length,1);
 assert.equal(objects.size,2);
 assert.equal(calls.filter(x=>x==='P').length,3);
 assert.equal(calls.filter(x=>x==='G').length,1);
 assert.deepEqual([...objects.values()][1],archive);
});
