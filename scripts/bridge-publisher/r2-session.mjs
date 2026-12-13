// Trusted-runtime helper only. No HTTP handler, token enrollment, or authority grant.
// The caller must already hold the independent durable admission/one-use fence.
// Never place the parent in an agent runner, repository, workflow log, or client.
// A derived credential is a bearer credential until expiry, not a revocable permit.
import { createHash, createHmac } from 'node:crypto';
import { admit } from './publish.mjs';

const hex = (s,n) => typeof s==='string' && s.length===n && /^[a-f0-9]+$/.test(s);
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

// Cloudflare R2 local temporary-credential signing, action-scoped JWT.
// Use ONLY actions, not both scope and actions. Fixed two exact object keys.
// https://developers.cloudflare.com/r2/api/s3/temporary-credentials/
export function derivePublicationSession({input,trusted,parent,now}) {
  if (!Number.isSafeInteger(now) || now<0 ||
      !parent || !hex(parent.accountId,32) ||
      !hex(parent.accessKeyId,32) || !hex(parent.secretAccessKey,64))
    throw Error('invalid trusted runtime configuration');
  const gate=admit(input,trusted,now);
  if (gate.status!=='eligible' || gate.accountId!==parent.accountId)
    return {status:'hold',reason:'publication_not_admitted'};
  const iat=Math.floor(now/1000);
  const exp=Math.min(Math.floor(gate.expiresAt/1000),iat+180);
  // Avoid minting an already unusable credential. Do not extend a permit.
  if (exp<=iat) return {status:'hold',reason:'session_expired'};
  const claims={
    bucket:gate.bucket,
    actions:['PutObject','GetObject'],
    paths:{prefixPaths:[],objectPaths:[gate.prefix+'/claim.json',gate.prefix+'/archive.tar.gz']},
    sub:gate.accountId,iss:parent.accessKeyId,aud:gate.accountId+'.r2.cloudflarestorage.com',
    iat,exp
  };
  const unsigned=encode({alg:'HS256',typ:'JWT'})+'.'+encode(claims);
  const jwt=unsigned+'.'+createHmac('sha256',parent.secretAccessKey).update(unsigned).digest('base64url');
  return Object.freeze({
    status:'session_derived',
    accountId:gate.accountId,
    expiresAt:exp*1000,
    permitDigest:gate.permitDigest,
    credentials:Object.freeze({
      accessKeyId:parent.accessKeyId,
      secretAccessKey:createHash('sha256').update(jwt).digest('hex'),
      sessionToken:Buffer.from('jwt/'+jwt).toString('base64')
    })
  });
}
