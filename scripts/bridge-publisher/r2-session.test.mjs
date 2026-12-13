import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,generateKeyPairSync,sign} from 'node:crypto';
import {derivePublicationSession,publishWithSession} from './r2-session.mjs';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const hash=b=>createHash('sha256').update(b).digest('hex');
const now=1700000000123;
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const parent={accountId:'e'.repeat(32),accessKeyId:'a'.repeat(32),secretAccessKey:'b'.repeat(64)};
const archive=Buffer.from('public synthetic session fixture');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'c'.repeat(40),runId:'456',jobId:'789',attempt:'1'};
const publisher={repoId:'321',ref:'refs/heads/release/bridge-publisher',workflowSha:'d'.repeat(40),runId:'654',jobId:'987',attempt:'1'};
const trusted={route:'bridge-artifact-publisher-v1',bucket:'vishar-release-artifacts',accountId:parent.accountId,source,publisher,routeActive:true,independentIssuerVerified:true,providerEvidenceVerified:true,privacyVerified:true,budgetVerified:true,issuerPublicKey:publicKey.export({format:'pem',type:'spki'}),issuerKeySha256:hash(publicKey.export({format:'der',type:'spki'}))};
function input(expiresAt=now+600000-1){
 const permitBytes=Buffer.from(JSON.stringify({v:1,route:trusted.route,bucket:trusted.bucket,accountId:trusted.accountId,source,publisher,archiveSha256:hash(archive),archiveBytes:archive.length,issuedAt:now-1,expiresAt}));
 return {permitBytes,signature:sign(null,permitBytes,privateKey),archive};
}
test('derived session permits only exact artifact pair, no list/delete, bounded by permit',()=>{
 const s=derivePublicationSession({input:input(),trusted,parent,now});
 assert.equal(s.status,'session_derived');
 const jwt=Buffer.from(s.credentials.sessionToken,'base64').toString().slice(4);
 const [h,p,sig]=jwt.split('.');
 const claims=JSON.parse(Buffer.from(p,'base64url'));
 assert.deepEqual(JSON.parse(Buffer.from(h,'base64url')),{alg:'HS256',typ:'JWT'});
 assert.equal(sig,createHmac('sha256',parent.secretAccessKey).update(h+'.'+p).digest('base64url'));
 assert.deepEqual(claims.actions,['PutObject','GetObject']);
 assert.equal(Object.hasOwn(claims,'scope'),false);
 const prefix='bridge/releases/123/'+source.sha+'/456/1';
 assert.deepEqual(claims.paths,{prefixPaths:[],objectPaths:[prefix+'/claim.json',prefix+'/archive.tar.gz']});
 assert.equal(claims.sub,parent.accountId);
 assert.equal(claims.iss,parent.accessKeyId);
 assert.equal(claims.aud,parent.accountId+'.r2.cloudflarestorage.com');
 assert.equal(claims.exp-claims.iat,180);
 assert.equal(s.credentials.secretAccessKey,hash(jwt));
 assert.equal(JSON.stringify(s).includes(parent.secretAccessKey),false);
 assert.ok(derivePublicationSession({input:input(now+2500),trusted,parent,now}).expiresAt<=now+2500);
 for(const ctx of [{...trusted,routeActive:false},{...trusted,privacyVerified:false}]){
  assert.equal(derivePublicationSession({input:input(),trusted:ctx,parent,now}).status,'hold');
 }
 assert.equal(derivePublicationSession({input:input(),trusted,parent:{...parent,accountId:'f'.repeat(32)},now}).status,'hold');
 const bad=input();bad.signature[0]^=1;
 assert.equal(derivePublicationSession({input:bad,trusted,parent,now}).status,'hold');
 assert.equal(derivePublicationSession({input:input(now+1),trusted,parent,now}).status,'hold');
});

test('trusted composition uses derived credentials and honors current authority before writes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'arm-session-composition-'));
 try{
  const awsPath=join(dir,'aws');
  const i=input();
  const derived=derivePublicationSession({input:i,trusted,parent,now});
  // Synthetic executable never accesses a provider; only sees the derived session.
  const code=`#!${process.execPath}
const fs=require('node:fs'),p=require('node:path'),a=process.argv.slice(2),arg=k=>a[a.indexOf(k)+1];
if(process.env.AWS_ACCESS_KEY_ID!==${JSON.stringify(derived.credentials.accessKeyId)}||
process.env.AWS_SECRET_ACCESS_KEY!==${JSON.stringify(derived.credentials.secretAccessKey)}||
process.env.AWS_SESSION_TOKEN!==${JSON.stringify(derived.credentials.sessionToken)}||
process.env.AWS_MAX_ATTEMPTS!=='1')process.exit(9);
const file=p.join(__dirname,p.basename(arg('--key')));
fs.appendFileSync(p.join(__dirname,'calls'),a.includes('put-object')?'P':'G');
if(a.includes('put-object')){
 if(arg('--if-none-match')!=='*')process.exit(9);
 fs.writeFileSync(file,fs.readFileSync(arg('--body')),{flag:'wx'});
}else if(a.includes('get-object'))fs.copyFileSync(file,a.at(-1));
else process.exit(9);
`;
  writeFileSync(awsPath,code,{mode:0o700});
  const observe=async ({permitDigest,phase,nonce})=>({permitDigest,phase,nonce,epoch:1,observedAt:now,context:trusted});
  const common={input:i,trusted,parent,awsPath,clock:()=>now};
  assert.equal((await publishWithSession({...common,readAuthority:async()=>null})).status,'hold');
  assert.equal(existsSync(join(dir,'calls')),false);
  let ticks=0;
  assert.equal((await publishWithSession({...common,readAuthority:observe,clock:()=>ticks++===0?now:now+181000})).status,'hold');
  assert.equal(existsSync(join(dir,'calls')),false);
  const out=await publishWithSession({...common,readAuthority:observe});
  assert.equal(out.status,'stored_verified');
  assert.equal(readFileSync(join(dir,'calls'),'utf8'),'PPG');
  assert.deepEqual(readFileSync(join(dir,'archive.tar.gz')),archive);
  assert.equal(Object.hasOwn(out,'credentials'),false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
