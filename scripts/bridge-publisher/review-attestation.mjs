// Verification-only building block. Do not call from application/dispatch gates
// until a reviewed, independently controlled issuer and grant store are bound.
import { createHash, createPublicKey, verify } from 'node:crypto';

const identity = /^[a-z0-9][a-z0-9._:-]{0,99}$/;
const repoName = /^[a-z0-9_.-]{1,80}\/[a-z0-9_.-]{1,100}$/i;
const refName = /^(?![-/])(?!.*(?:\.\.|\/\/))[a-z0-9/_.-]{1,180}$/i;
const sessionName = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,199}$/;
const textMatch = (v, re) => typeof v === 'string' && re.test(v);
const digest = (v, n) => typeof v === 'string' && v.length === n && /^[a-f0-9]+$/.test(v) && /[1-9a-f]/.test(v);
const positive = v => Number.isSafeInteger(v) && v > 0;
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, fields) => plain(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
const hold = reason => ({ status:'hold', reason });
const scopeFields = ['repositoryId','repository','pullRequest','head','base','baseRef','requestId','diffSha256','pathsSha256'];
const fields = ['version',...scopeFields,'authorshipSha256','policySha256','resultSha256','issuer','principal','runner','sessionId','coverage','verdict','issuedAt','expiresAt','keyId'];
const reveal = bytes => createHash('sha256').update(bytes).digest('hex');
const maxLifetime=4*60*60;

function validReceipt(r) {
  return exact(r,fields) && r.version===1 && positive(r.repositoryId) && positive(r.pullRequest) &&
    textMatch(r.repository,repoName) && textMatch(r.baseRef,refName) && digest(r.head,40) && digest(r.base,40) &&
    ['requestId','diffSha256','pathsSha256','authorshipSha256','policySha256','resultSha256'].every(k=>digest(r[k],64)) &&
    ['issuer','principal','runner','keyId'].every(k=>textMatch(r[k],identity)) &&
    textMatch(r.sessionId,sessionName) && r.coverage==='full' && ['approve','changes'].includes(r.verdict) &&
    positive(r.issuedAt) && positive(r.expiresAt);
}

function normalizePolicy(policy) {
  if(!exact(policy,['version','keys'])||policy.version!==1)return null;
  const keys=policy.keys;
  if (!Array.isArray(keys) || !keys.length || keys.length>100) return null;
  const ids=new Set(), materials=new Set();
  const normalized=[];
  for(const k of keys) {
    if(!exact(k,['keyId','issuer','principal','repositoryIds','publicKey','notBefore','notAfter','revoked'])||!['keyId','issuer','principal'].every(n=>textMatch(k[n],identity))||ids.has(k.keyId)||
       typeof k.revoked!=='boolean'||!positive(k.notBefore)||!positive(k.notAfter)||k.notBefore>=k.notAfter||
       !Array.isArray(k.repositoryIds)||!k.repositoryIds.length||k.repositoryIds.length>100||!k.repositoryIds.every(positive)||new Set(k.repositoryIds).size!==k.repositoryIds.length||
       typeof k.publicKey!=='string'||k.publicKey.length>500||!k.publicKey.startsWith('-----BEGIN PUBLIC KEY-----\n'))return null;
    ids.add(k.keyId);
    const key=createPublicKey(k.publicKey);
    if(key.asymmetricKeyType!=='ed25519')return null;
    const fp=reveal(key.export({type:'spki',format:'der'}));
    if(materials.has(fp)) return null;
    materials.add(fp);
    normalized.push({k,key,fp});
  }
  normalized.sort((a,b)=>a.k.keyId<b.k.keyId?-1:a.k.keyId>b.k.keyId?1:0);
  const items=normalized.map(({k,fp})=>[
    k.keyId,k.issuer,k.principal,[...k.repositoryIds].sort((a,b)=>a-b),fp,k.notBefore,k.notAfter,k.revoked,
  ]);
  return {normalized, digest:reveal(Buffer.from('Vishar review attestation policy v1\n'+JSON.stringify(items)))};
}

// Discovery/testing helper. It does not decide which policy source is trusted.
export function reviewAttestationPolicyDigest(policy) {
  try { return normalizePolicy(policy)?.digest ?? null; } catch { return null; }
}

// snapshot, policy and clock come from the approved verifier's own trust boundary.
// Never construct them from the supplied envelope, PR code, comment, or claimant.
export function verifyIndependentAttestation(envelope, snapshot, policy, now) {
  if(!exact(envelope,['receipt','signature']))return hold('invalid-envelope');
  const r=envelope.receipt;
  if(!validReceipt(r)) return hold('invalid-receipt');
  if(!positive(now) || r.issuedAt>now || r.expiresAt<=now || r.expiresAt-r.issuedAt>maxLifetime)return hold('outside-validity');
  const auth=snapshot?.authorship;
  if(auth?.complete!==true || !digest(auth.digest,64) || !Array.isArray(auth.contributors) ||
      !auth.contributors.length || auth.contributors.length>1000 ||
      !auth.contributors.every(p=>textMatch(p,identity)))return hold('authorship-unverified');
  if(auth.contributors.includes(r.principal))return hold('self-review');
  if(!scopeFields.every(k=>r[k]===snapshot?.[k]) || snapshot.policySha256!==r.policySha256 ||
     auth.digest!==r.authorshipSha256) return hold('scope-mismatch');
  let registry;
  try { registry=normalizePolicy(policy); } catch { return hold('untrusted-key'); }
  const entry=registry?.normalized.find(({k})=>k.keyId===r.keyId && k.issuer===r.issuer &&
    k.principal===r.principal && !k.revoked && k.repositoryIds.includes(r.repositoryId) &&
    r.issuedAt>=k.notBefore && r.expiresAt<=k.notAfter && now<k.notAfter);
  if(!entry)return hold('untrusted-key');
  if(registry.digest!==r.policySha256)return hold('stale-policy');
  const session=snapshot.reviewerSession;
  const fieldsOfSubject=[...scopeFields,'authorshipSha256','policySha256'];
  const subject=reveal(Buffer.from('Vishar review subject v1\n'+JSON.stringify(fieldsOfSubject.map(k=>r[k]))));
  if(!['issuer','principal','runner','sessionId','requestId','resultSha256','coverage','verdict'].every(k=>session?.[k]===r[k]) ||
      session?.subjectSha256!==subject)return hold('session-unverified');
  if(!textMatch(envelope.signature,/^[a-zA-Z0-9_-]{86}$/))return hold('invalid-signature');
  const sig=Buffer.from(envelope.signature,'base64url');
  if(sig.length!==64||sig.toString('base64url')!==envelope.signature)return hold('invalid-signature');
  const canonical=Buffer.from('Vishar review attestation v1\n'+JSON.stringify(fields.map(k=>r[k])));
  if(!verify(null,canonical,entry.key,sig))return hold('invalid-signature');
  return {status:'verified',verdict:r.verdict,receiptSha256:reveal(canonical)};
}
