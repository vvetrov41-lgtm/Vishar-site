// Verification only. No extraction, signing, networking, permission or deployment.
// expected must come from the independent authenticated authority, never the archive
// or a candidate request. Matching bytes do not establish producer identity.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';

const MAX=256*1024;
const sha=b=>createHash('sha256').update(b).digest('hex');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v)&&/[1-9a-f]/.test(v);
const id=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v);
const count=v=>Number.isSafeInteger(v)&&v>0&&v<=MAX;
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const hold=reason=>({status:'hold',reason,authorized:false,producerVerified:false});
const sourceFields=['repoId','sha','tree','workflowSha','runId','jobId','attempt'];
const names=['proof.json','upload-only.json','worker.bundle.js'];
const allZero=b=>b.every(x=>x===0);
function octal(b){
  // GNU/POSIX octal fields only, no base-256, negative or extended sizes.
  if(b.some(x=>x!==0&&x!==32&&(x<48||x>55)))throw Error('invalid octal');
  const s=b.toString('ascii');
  if(!/^ *[0-7]+[\0 ]+$/.test(s))throw Error('invalid octal');
  const n=Number.parseInt(s,8);
  if(!Number.isSafeInteger(n)||n<0)throw Error('invalid octal');
  return n;
}
function memberName(h){
  const n=h.subarray(0,100),end=n.indexOf(0);
  if(end<1||!allZero(n.subarray(end)))throw Error('invalid name');
  const name=n.subarray(0,end).toString('ascii');
  if(!names.includes(name)||!n.subarray(0,end).equals(Buffer.from(name)))throw Error('unexpected member');
  return name;
}
function tarMembers(bytes){
  if(bytes.length%512!==0||bytes.length<1024)throw Error('invalid tar length');
  const found=new Map();let offset=0;
  while(offset+512<=bytes.length){
    const h=bytes.subarray(offset,offset+512);
    if(allZero(h)){
      if(bytes.length-offset<1024||!allZero(bytes.subarray(offset)))throw Error('invalid tar end');
      if(found.size!==names.length)throw Error('missing member');
      return found;
    }
    const magic=h.subarray(257,265);
    if(!magic.equals(Buffer.from('ustar  \0'))&&!magic.equals(Buffer.from('ustar\x0000')))throw Error('unsupported tar format');
    if(h[156]!==48&&h[156]!==0)throw Error('nonregular member');
    if(!allZero(h.subarray(157,257)))throw Error('link name');
    // POSIX prefix or GNU extension fields are not part of our three flat files.
    if(!allZero(h.subarray(345,512)))throw Error('extended header');
    let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:h[i];
    if(octal(h.subarray(148,156))!==sum)throw Error('header checksum');
    const name=memberName(h),size=octal(h.subarray(124,136)),start=offset+512;
    if(found.has(name)||!count(size))throw Error('duplicate or invalid member');
    const next=start+Math.ceil(size/512)*512;
    if(next>bytes.length||!allZero(bytes.subarray(start+size,next)))throw Error('truncated or nonzero padding');
    found.set(name,bytes.subarray(start,start+size));offset=next;
  }
  throw Error('missing tar end');
}

export function verifyProofArchive(archive,expected){
  try{
    if(!Buffer.isBuffer(archive)||!count(archive.length)||
       !exact(expected,['source','archiveSha256','archiveBytes','workerSha256','workerBytes','configSha256','configBytes'])||
       !exact(expected.source,sourceFields)||!['repoId','runId','jobId','attempt'].every(k=>id(expected.source[k]))||
       !['sha','tree','workflowSha'].every(k=>hex(expected.source[k],40))||
       expected.source.workflowSha!==expected.source.sha||
       !['archiveSha256','workerSha256','configSha256'].every(k=>hex(expected[k],64))||
       !['archiveBytes','workerBytes','configBytes'].every(k=>count(expected[k])))return hold('invalid_expectation');
    const snapshot=Buffer.from(archive);
    if(snapshot.length!==expected.archiveBytes||sha(snapshot)!==expected.archiveSha256)return hold('archive_digest_or_size');
    const files=tarMembers(gunzipSync(snapshot,{maxOutputLength:MAX}));
    const proof=Buffer.from(JSON.stringify({head:expected.source.sha,runId:expected.source.runId,attempt:expected.source.attempt,purpose:'offline-proof-only'})+'\n');
    if(!files.get('proof.json').equals(proof))return hold('proof_binding');
    for(const [name,hash,size] of [['worker.bundle.js',expected.workerSha256,expected.workerBytes],['upload-only.json',expected.configSha256,expected.configBytes]]){
      const b=files.get(name);
      if(b.length!==size||sha(b)!==hash)return hold('member_digest_or_size');
    }
    return {status:'archive_bytes_match',authorized:false,producerVerified:false,archiveSha256:expected.archiveSha256,archiveBytes:snapshot.length};
  }catch{return hold('invalid_archive');}
}
