// R2 publication only. This module never deploys, executes, or extracts a candidate.
import { createHash, createPublicKey, verify, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROUTE = 'bridge-artifact-publisher-v1';
const BUCKET = 'vishar-release-artifacts';
const LIMIT = 256 * 1024;
// Module-private registration binds immutable adapter methods to their actual destination.
const storeDestinations = new WeakMap();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = (v, n) => typeof v === 'string' && v.length === n && /^[a-f0-9]+$/.test(v);
const id = v => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v);
const fields = (o, names) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).sort().join(',') === [...names].sort().join(',');
const hold = reason => ({ status: 'hold', reason });
const sourceFields = ['repoId', 'sha', 'tree', 'workflowSha', 'runId', 'jobId', 'attempt'];
const publisherFields = ['repoId', 'ref', 'workflowSha', 'runId', 'jobId', 'attempt'];
const equal = (a,b,keys) => fields(a,keys) && fields(b,keys) && keys.every(k => a[k] === b[k]);
const sourceOK = s => fields(s,sourceFields) && id(s.repoId) && hex(s.sha,40) &&
  hex(s.tree,40) && hex(s.workflowSha,40) && id(s.runId) && id(s.jobId) && id(s.attempt);
const publisherOK = p => fields(p,publisherFields) && id(p.repoId) &&
  p.ref === 'refs/heads/release/bridge-publisher' && hex(p.workflowSha,40) &&
  id(p.runId) && id(p.jobId) && p.attempt === '1';
const keyFor = s => 'bridge/releases/' + s.repoId + '/' + s.sha + '/' + s.runId + '/' + s.attempt;
const validKey = k => typeof k==='string' && /^bridge\/releases\/[1-9][0-9]{0,19}\/[a-f0-9]{40}\/[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}\/(claim\.json|archive\.tar\.gz)$/.test(k);

// trusted is supplied by a separate authority/runtime, never from permit JSON or the archive.
// The issuer must independently establish current CI/review, canonical source, route and identity.
// A valid signature alone is NOT evidence that the issuer was properly enrolled.
export function admit({permitBytes, signature, archive}, trusted, now = Date.now()) {
  try {
    if (!Buffer.isBuffer(permitBytes) || permitBytes.length > 8192 ||
        !Buffer.isBuffer(signature) || signature.length !== 64 ||
        !Buffer.isBuffer(archive) || archive.length < 1 || archive.length > LIMIT ||
        !trusted || trusted.route !== ROUTE || trusted.bucket !== BUCKET ||
        !hex(trusted.accountId,32) || !sourceOK(trusted.source) || !publisherOK(trusted.publisher) ||
        trusted.routeActive !== true || trusted.independentIssuerVerified !== true ||
        trusted.providerEvidenceVerified !== true || trusted.privacyVerified !== true ||
        trusted.budgetVerified !== true) return hold('trusted_context_missing');
    const key = createPublicKey(trusted.issuerPublicKey);
    if (key.asymmetricKeyType !== 'ed25519' || sha(key.export({format:'der',type:'spki'})) !== trusted.issuerKeySha256 ||
        !verify(null,permitBytes,key,signature)) return hold('bad_signature');
    const p = JSON.parse(permitBytes.toString('utf8'));
    if (!Buffer.from(JSON.stringify(p)).equals(permitBytes)) return hold('noncanonical_permit');
    if (!fields(p,['v','route','bucket','accountId','source','publisher','archiveSha256','archiveBytes','issuedAt','expiresAt']) ||
        p.v !== 1 || p.route !== ROUTE || p.bucket !== BUCKET || p.accountId !== trusted.accountId ||
        !sourceOK(p.source) || !publisherOK(p.publisher) ||
        !equal(p.source,trusted.source,sourceFields) || !equal(p.publisher,trusted.publisher,publisherFields))
      return hold('wrong_binding');
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(p.issuedAt) || !Number.isSafeInteger(p.expiresAt) ||
        p.issuedAt > now || p.expiresAt <= now || p.expiresAt <= p.issuedAt || p.expiresAt-p.issuedAt > 600000)
      return hold('expired_or_invalid_permit');
    if (!hex(p.archiveSha256,64) || p.archiveBytes !== archive.length || p.archiveSha256 !== sha(archive))
      return hold('archive_mismatch');
    return {status:'eligible', prefix:keyFor(p.source), accountId:p.accountId, bucket:p.bucket, digest:p.archiveSha256, permitDigest:sha(permitBytes), expiresAt:p.expiresAt};
  } catch { return hold('invalid_permit'); }
}

// Both writes MUST be atomic create-only at the storage service. An ambiguous claim
// is terminal for this invocation: do not retry, even if a read currently says missing.
// Candidate contract only: the caller must supply a separately authenticated
// current ARM observation. This does not make a remote R2 write atomic with revocation.
export async function publish(input,trusted,store,clock=Date.now,readAuthority) {
  // Copy bounded input before verification, including shared backing buffers.
  if (!input || !Buffer.isBuffer(input.permitBytes) || input.permitBytes.length>8192 ||
      !Buffer.isBuffer(input.signature) || input.signature.length!==64 ||
      !Buffer.isBuffer(input.archive) || input.archive.length>LIMIT) return hold('invalid_input');
  const snapshot={permitBytes:Buffer.from(input.permitBytes),signature:Buffer.from(input.signature),archive:Buffer.from(input.archive)};
  if (typeof readAuthority !== 'function') return hold('authority_reader_required');
  const permitDigest = sha(snapshot.permitBytes);
  const observe = async phase => {
    const request = Object.freeze({permitDigest,phase,nonce:randomBytes(32).toString('hex')});
    return {request,record:structuredClone(await readAuthority(request))};
  };
  const current = ({request,record},now) => fields(record,['permitDigest','phase','nonce','epoch','observedAt','context']) &&
    record.permitDigest === permitDigest && record.phase === request.phase && record.nonce === request.nonce &&
    Number.isSafeInteger(record.epoch) && record.epoch>0 &&
    Number.isSafeInteger(record.observedAt) && record.observedAt<=now && now-record.observedAt<=5000 &&
    record.context?.issuerKeySha256 === trusted?.issuerKeySha256 &&
    admit(snapshot,record.context,now).status==='eligible';
  let initial;
  try { initial=await observe('before_claim'); }
  catch { return hold('authority_unavailable_before_claim'); }
  let admittedAt;
  try { admittedAt = clock(); }
  catch { return hold('clock_invalid_before_claim'); }
  if (!Number.isSafeInteger(admittedAt)) return hold('clock_invalid_before_claim');
  const gate = admit(snapshot,trusted,admittedAt);
  if (gate.status !== 'eligible') return gate;
  if (!current(initial,admittedAt)) return hold('authority_invalid_before_claim');
  const destination = storeDestinations.get(store);
  if (!destination || destination.accountId !== gate.accountId || destination.bucket !== gate.bucket)
    return hold('storage_destination_mismatch');
  const archive = snapshot.archive;
  const marker = Buffer.from(JSON.stringify({v:1,permitSha256:gate.permitDigest,archiveSha256:gate.digest}));
  const claimKey = gate.prefix + '/claim.json';
  const objectKey = gate.prefix + '/archive.tar.gz';
  try { if (await store.createOnly(claimKey,marker) !== 'created') return hold('claim_not_acquired'); }
  catch { return hold('claim_uncertain_no_retry'); }
  // A spent permit stays spent even if expiry or a failure prevents publishing.
  let refreshed;
  try { refreshed=await observe('before_archive'); }
  catch { return hold('authority_unavailable_after_claim'); }
  let afterClaim;
  try { afterClaim = clock(); }
  catch { return hold('clock_invalid_after_claim'); }
  if (!Number.isSafeInteger(afterClaim) || afterClaim < admittedAt)
    return hold('clock_invalid_after_claim');
  if (afterClaim >= gate.expiresAt) return hold('expired_after_claim');
  if (!current(refreshed,afterClaim) || refreshed.record.epoch!==initial.record.epoch || refreshed.record.observedAt<initial.record.observedAt)
    return hold('authority_invalid_after_claim');
  try { if (await store.createOnly(objectKey,archive) !== 'created') return hold('archive_not_created'); }
  catch { return hold('archive_uncertain_no_retry'); }
  try {
    const stored = await store.read(objectKey);
    if (!Buffer.isBuffer(stored) || stored.length !== archive.length || sha(stored) !== gate.digest)
      return hold('readback_mismatch');
  } catch { return hold('readback_unavailable'); }
  return {status:'stored_verified',objectKey,sha256:gate.digest,bytes:archive.length};
}

// Real adapter for a trusted runner. No credentials from candidate or CLI output.
// Requires independently provisioned bucket-item credentials and AWS CLI v2.
// This adapter is not a permit issuer, and is not yet wired to a live workflow.
export function r2Store({accountId,accessKeyId,secretAccessKey,sessionToken,awsPath}) {
  const credential = v => typeof v==='string' && /^[!-~]{1,8192}$/.test(v);
  if (!hex(accountId,32) || !credential(accessKeyId) || !credential(secretAccessKey) ||
      (sessionToken!==undefined && !credential(sessionToken)) ||
      typeof awsPath !== 'string' || !awsPath.startsWith('/')) throw Error('invalid storage configuration');
  const endpoint = 'https://' + accountId + '.r2.cloudflarestorage.com';
  function operation(args,dir) {
    const result = spawnSync(awsPath,['--endpoint-url',endpoint,'--region','auto','--no-cli-pager','s3api',...args],{
      cwd:dir,env:{PATH:'/usr/bin:/bin',HOME:dir,AWS_ACCESS_KEY_ID:accessKeyId,AWS_SECRET_ACCESS_KEY:secretAccessKey,
        ...(sessionToken===undefined?{}:{AWS_SESSION_TOKEN:sessionToken}),
        AWS_MAX_ATTEMPTS:'1',AWS_RETRY_MODE:'standard',AWS_EC2_METADATA_DISABLED:'true',AWS_PAGER:'',
        AWS_CONFIG_FILE:join(dir,'empty-config'),AWS_SHARED_CREDENTIALS_FILE:join(dir,'empty-credentials')},
      timeout:20000,maxBuffer:65536,encoding:'utf8',stdio:['ignore','pipe','pipe']
    });
    // AWS CLI v2 exit 254 denotes an explicit service rejection; only exact PutObject
    // collision codes are conclusive. Never classify a transport failure by loose text.
    if (!result.error && !result.signal && result.status===254 && args[0]==='put-object' &&
        /^\s*An error occurred \((PreconditionFailed|ObjectLockedByBucketPolicy)\) when calling the PutObject operation(?: \(reached max retries: 0\))?:/m.test(result.stderr??'')) return 'exists';
    if (result.error || result.signal || result.status !== 0) throw Error('storage outcome not confirmed');
    return 'ok';
  }
  function temporary(fn) {
    const dir=mkdtempSync(join(tmpdir(),'bridge-publisher-'));
    try { return fn(dir); } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  const store = Object.freeze({
    async createOnly(k,bytes) {
      if (!validKey(k) || !Buffer.isBuffer(bytes) || bytes.length>LIMIT) throw Error('invalid object');
      return temporary(dir=>{
        const f=join(dir,'body');
        writeFileSync(f,bytes,{flag:'wx',mode:0o600});
        const result=operation(['put-object','--bucket',BUCKET,'--key',k,'--body',f,
          '--content-type','application/octet-stream','--if-none-match','*'],dir);
        return result==='exists'?'exists':'created';
      });
    },
    async read(k) {
      if (!validKey(k)) throw Error('invalid object');
      return temporary(dir=>{
        const f=join(dir,'body');
        operation(['get-object','--bucket',BUCKET,'--key',k,'--range','bytes=0-'+LIMIT,f],dir);
        if (statSync(f).size>LIMIT) throw Error('oversized object');
        return readFileSync(f);
      });
    }
  });
  storeDestinations.set(store,Object.freeze({accountId,bucket:BUCKET}));
  return store;
}


// Alternate transport for the SAME admitted publisher inside the owner-controlled
// Cloudflare runtime. A binding is an ambient bucket capability: the enrollment
// must verify its actual resource/account and restrict code updates independently.
// No raw S3 keys or shell process; no list/delete methods are exposed by this port.
// https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
export function r2BindingStore({accountId,bucket,binding}) {
  if(!hex(accountId,32)||bucket!==BUCKET||!binding||
     typeof binding.put!=='function'||typeof binding.get!=='function')
    throw Error('invalid binding configuration');
  const put=binding.put.bind(binding),get=binding.get.bind(binding);
  const store=Object.freeze({
    async createOnly(k,bytes){
      if(!validKey(k)||!Buffer.isBuffer(bytes)||bytes.length>LIMIT)throw Error('invalid object');
      const obj=await put(k,Uint8Array.from(bytes),{onlyIf:new Headers({'If-None-Match':'*'}),httpMetadata:{contentType:'application/octet-stream'}});
      if(obj===null)return 'exists';
      if(!obj||obj.key!==k||obj.size!==bytes.length)throw Error('storage outcome not confirmed');
      return 'created';
    },
    async read(k){
      if(!validKey(k))throw Error('invalid object');
      const obj=await get(k);
      if(!obj||obj.key!==k||!Number.isSafeInteger(obj.size)||obj.size<0||obj.size>LIMIT||!obj.body||typeof obj.body.getReader!=='function')
        throw Error('storage read not confirmed');
      const reader=obj.body.getReader(),chunks=[];
      let n=0;
      try{
        for(;;){
          const next=await reader.read();
          if(next.done)break;
          if(!(next.value instanceof Uint8Array)||next.value.length>LIMIT-n)throw Error('oversized object');
          chunks.push(Buffer.from(next.value));n+=next.value.length;
        }
        if(n!==obj.size)throw Error('storage size mismatch');
        return Buffer.concat(chunks,n);
      }catch(e){try{await reader.cancel();}catch{}throw e;}
      finally{reader.releaseLock();}
    }
  });
  storeDestinations.set(store,Object.freeze({accountId,bucket}));
  return store;
}
