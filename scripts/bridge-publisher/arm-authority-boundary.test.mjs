// Test-only ARM boundary model. No export, endpoint, persistent private key or provider transport.
// Every signed byte is derived from fixed synthetic fixtures, never process input.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto, createHash, createPublicKey} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {admit} from './publish.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
const now = 1700000000000;
const route = 'bridge-artifact-publisher-v1', bucket = 'vishar-release-artifacts';
const accountId = 'e'.repeat(32);
const source = Object.freeze({repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'a'.repeat(40),runId:'42',jobId:'43',attempt:'1'});
const publisher = Object.freeze({repoId:'321',ref:'refs/heads/release/bridge-publisher',workflowSha:'d'.repeat(40),runId:'100',jobId:'101',attempt:'1'});
const archive = Buffer.from('synthetic ARM authority boundary fixture');
const claim = Object.freeze({principal:'synthetic-publisher',source,publisher,archiveSha256:hash(archive),archiveBytes:archive.length});
const evidence = Object.freeze({source,publisher,archiveSha256:hash(archive),archiveBytes:archive.length,reviewer:'synthetic-reviewer',author:'synthetic-author',verified:true,active:true,epoch:1});
const matches = (a,b) => JSON.stringify(a) === JSON.stringify(b);
async function model(t) {
  const dir=mkdtempSync(join(tmpdir(),'arm-fixture-'));
  const file=join(dir,'ledger.sqlite');
  let db=new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE reservation (source TEXT PRIMARY KEY, epoch INTEGER NOT NULL) STRICT');
  const pair=await webcrypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const pub=Buffer.from(await webcrypto.subtle.exportKey('spki',pair.publicKey));
  const trusted={route,bucket,accountId,source,publisher,routeActive:true,independentIssuerVerified:true,providerEvidenceVerified:true,privacyVerified:true,budgetVerified:true,issuerPublicKey:createPublicKey({key:pub,format:'der',type:'spki'}).export({type:'spki',format:'pem'}),issuerKeySha256:hash(pub)};
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  let active=true,epoch=1,signatures=0;
  return {
    trusted, get signatures(){return signatures;}, get reservations(){return db.prepare('SELECT COUNT(*) n FROM reservation').get().n;},
    revoke(){active=false;epoch++;}, rotate(){active=true;epoch++;},
    restart(){db.close();db=new DatabaseSync(file);db.exec('PRAGMA synchronous=FULL');},
    async issue(request=claim, observed=evidence, {loseResponse=false,afterReserve=()=>{}}={}) {
      // Inputs stand for separate authenticated synthetic channels, not proof of real authentication.
      if(!active || !observed || observed.verified!==true || observed.active!==true || observed.epoch!==epoch ||
        observed.reviewer!=='synthetic-reviewer' || observed.author!=='synthetic-author' ||
        !matches(request,claim) || !matches(observed.source,source) || !matches(observed.publisher,publisher) ||
        observed.archiveSha256!==claim.archiveSha256 || observed.archiveBytes!==claim.archiveBytes)
        return {status:'hold'};
      // Reserve the canonical tuple before signing, even across epoch changes.
      const k=JSON.stringify([route,source.repoId,source.sha,source.runId,source.attempt]);
      if(db.prepare('INSERT OR IGNORE INTO reservation VALUES (?,?)').run(k,epoch).changes!==1) return {status:'hold'};
      afterReserve();
      if(!active || epoch!==observed.epoch) return {status:'hold'};
      const permitBytes=Buffer.from(JSON.stringify({v:1,route,bucket,accountId,source,publisher,archiveSha256:claim.archiveSha256,archiveBytes:claim.archiveBytes,issuedAt:now,expiresAt:now+120000}));
      const signature=Buffer.from(await webcrypto.subtle.sign('Ed25519',pair.privateKey,permitBytes));signatures++;
      // Signing is asynchronous: recheck authorization before disclosing signature.
      if(!active || epoch!==observed.epoch || loseResponse) return {status:'hold'};
      return {status:'synthetic_only',permitBytes,signature,archive:Buffer.from(archive)};
    }
  };
}
test('fixture signs only fixed synthetic tuple accepted by exact consumer',async t=>{
  const m=await model(t),p=await m.issue();
  assert.equal(p.status,'synthetic_only');assert.equal(admit(p,m.trusted,now).status,'eligible');
  assert.equal(admit(p,m.trusted,now+120000).status,'hold');
  assert.equal(m.reservations,1);assert.equal(m.signatures,1);
});
test('claimant cannot supply different principal, source, recipient or publisher',async t=>{
  const m=await model(t);
  for(const c of [{...claim,principal:'synthetic-author'},{...claim,source:{...source,repoId:'999'}},{...claim,publisher:{...publisher,runId:'999'}},{...claim,accountId:'f'.repeat(32)},{...claim,archiveSha256:'f'.repeat(64)}])
    assert.equal((await m.issue(c)).status,'hold');
  assert.equal(m.reservations,0);assert.equal(m.signatures,0);
});
test('missing independent evidence and self-review fail before reservation',async t=>{
  const m=await model(t);
  for(const e of [null,{...evidence,verified:false},{...evidence,active:false},{...evidence,epoch:2},{...evidence,reviewer:evidence.author},{...evidence,archiveBytes:1},{...evidence,source:{...source,tree:'c'.repeat(40)}}])
    assert.equal((await m.issue(claim,e)).status,'hold');
  assert.equal(m.reservations,0);
});
test('concurrent fixture requests issue one signature',async t=>{
  const m=await model(t);
  const results=await Promise.all(Array.from({length:12},()=>m.issue()));
  assert.equal(results.filter(r=>r.status==='synthetic_only').length,1);
  assert.equal(m.reservations,1);assert.equal(m.signatures,1);
});
test('lost response and reopen never issue another permit',async t=>{
  const m=await model(t);assert.equal((await m.issue(claim,evidence,{loseResponse:true})).status,'hold');
  m.restart();assert.equal((await m.issue()).status,'hold');assert.equal(m.signatures,1);assert.equal(m.reservations,1);
});
test('revocation during reservation burns slot; rotation does not revive it',async t=>{
  const m=await model(t);assert.equal((await m.issue(claim,evidence,{afterReserve:()=>m.revoke()})).status,'hold');
  assert.equal(m.signatures,0);m.restart();m.rotate();assert.equal((await m.issue(claim,{...evidence,epoch:3})).status,'hold');assert.equal(m.reservations,1);
});
test('revocation while asynchronous signing suppresses response',async t=>{
  const m=await model(t);const pending=m.issue();m.revoke();
  assert.equal((await pending).status,'hold');assert.equal(m.signatures,1);assert.equal(m.reservations,1);
});
test('separate fixture keys cannot impersonate pinned authority',async t=>{
  const m=await model(t),other=await model(t),p=await other.issue();
  assert.equal(admit(p,m.trusted,now).reason,'bad_signature');
});
