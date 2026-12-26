import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAuthorityWriter} from './authority-writer.mjs';

const now=1700000000123,hash=b=>createHash('sha256').update(b).digest('hex');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'c'.repeat(40),runId:'456',jobId:'789',attempt:'1'};
const publisher={repoId:'321',ref:'refs/heads/release/bridge-publisher',workflowSha:'d'.repeat(40),runId:'654',jobId:'987',attempt:'1'};
const trusted={route:'bridge-artifact-publisher-v1',bucket:'vishar-release-artifacts',accountId:'e'.repeat(32),source,publisher,routeActive:true,independentIssuerVerified:true,providerEvidenceVerified:true,privacyVerified:true,budgetVerified:true,issuerPublicKey:publicKey.export({format:'pem',type:'spki'}),issuerKeySha256:hash(publicKey.export({format:'der',type:'spki'}))};
const enrollment={active:true,route:trusted.route,bucket:trusted.bucket,accountId:trusted.accountId,issuerKeySha256:trusted.issuerKeySha256,epoch:1};
function input(runId='456'){
 const archive=Buffer.from('public synthetic authority writer artifact');
 const permitBytes=Buffer.from(JSON.stringify({v:1,route:trusted.route,bucket:trusted.bucket,accountId:trusted.accountId,source:{...source,runId},publisher,archiveSha256:hash(archive),archiveBytes:archive.length,issuedAt:now-1,expiresAt:now+10000}));
 return {permitBytes,signature:sign(null,permitBytes,privateKey),archive};
}
function open(path){
 const db=new DatabaseSync(path);
 const storage={
  sql:{exec(q,...args){if(!args.length){db.exec(q);return {toArray:()=>[]}}return {toArray:()=>db.prepare(q).all(...args)}}},
  transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e}}
 };
 return {db,storage};
}
test('owner writer: durable spend, concurrent replay, restart and revoked in-flight permit',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'arm-writer-')),path=join(dir,'state.sqlite');
 const objects=new Map(),calls=[],phases=[];
 let database=open(path),revoked=false,loseClaim=false;
 let context=trusted;
 const binding={
  async put(k,bytes,options){
   calls.push('P');assert.equal(options.onlyIf.get('If-None-Match'),'*');
   if(objects.has(k))return null;
   objects.set(k,Buffer.from(bytes));
   if(loseClaim)throw Error('unknown outcome');
   return {key:k,size:bytes.length};
  },
  async get(k){calls.push('G');const b=objects.get(k);return b?{key:k,size:b.length,body:new Response(b).body}:null}
 };
 const readAuthority=async ({permitDigest,phase,nonce})=>{phases.push(phase);return {permitDigest,phase,nonce,epoch:revoked&&phase==='before_archive'?2:1,observedAt:now,context};};
 const make=(extra={})=>createAuthorityWriter({enrollment,binding,storage:database.storage,readAuthority,clock:()=>now,...extra});
 try{
  assert.equal((await make({enrollment:{...enrollment,active:false}}).write(input())).reason,'route_not_enrolled');
  assert.equal((await make({readAuthority:async()=>null}).write(input())).status,'hold');
  assert.equal(calls.length,0);
  const a=make(),b=make();
  assert.equal((await a.write({...input(),permitBytes:Buffer.alloc(0)})).reason,'invalid_input');
  assert.deepEqual(phases,[]);
  const results=await Promise.all([a.write(input()),b.write(input())]);
  assert.equal(results.filter(r=>r.status==='stored_verified').length,1);
  assert.equal(calls.join(''),'PPG');
  assert.equal(phases.filter(p=>p==='before_claim').length,2);
  assert.equal(phases.filter(p=>p==='before_archive').length,1);
  database.db.close();database=open(path);
  assert.equal((await make().write(input())).reason,'source_already_spent');
  assert.equal(calls.join(''),'PPG');
  context={...trusted,source:{...source,runId:'457'}};revoked=true;
  assert.equal((await make().write(input('457'))).status,'hold');
  assert.equal(calls.join(''),'PPGP');
  revoked=false;
  assert.equal((await make().write(input('457'))).reason,'source_already_spent');
  assert.equal(calls.join(''),'PPGP');
  context={...trusted,source:{...source,runId:'458'}};loseClaim=true;
  assert.equal((await make().write(input('458'))).status,'hold');
  loseClaim=false;
  assert.equal((await make().write(input('458'))).reason,'source_already_spent');
  assert.equal(calls.join(''),'PPGPP');
  assert.deepEqual(database.db.prepare('SELECT status,count(*) AS n FROM writer_spent GROUP BY status ORDER BY status').all().map(r=>[r.status,r.n]),[['spent',2],['stored_verified',1]]);
 }finally{database.db.close();rmSync(dir,{recursive:true,force:true})}
});
