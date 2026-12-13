// Node-only CLI adapter, deliberately outside the Worker module graph.
import { Buffer } from "node:buffer";
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const BUCKET="vishar-release-artifacts",LIMIT=256*1024;
const hex = (v, n) => typeof v === 'string' && v.length === n && /^[a-f0-9]+$/.test(v);
const validKey = k => typeof k==='string' && /^bridge\/releases\/[1-9][0-9]{0,19}\/[a-f0-9]{40}\/[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}\/(claim\.json|archive\.tar\.gz)$/.test(k);
// Real adapter for a trusted runner. No credentials from candidate or CLI output.
// Requires independently provisioned bucket-item credentials and AWS CLI v2.
// This adapter is not a permit issuer, and is not yet wired to a live workflow.
export function createCliStore({accountId,accessKeyId,secretAccessKey,sessionToken,awsPath}) {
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
  return store;
}
