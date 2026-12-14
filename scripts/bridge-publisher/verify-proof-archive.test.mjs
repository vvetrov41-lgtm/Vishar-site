import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {verifyProofArchive} from './verify-proof-archive.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'a'.repeat(40),runId:'42',jobId:'43',attempt:'1'};
const proof=Buffer.from(JSON.stringify({head:source.sha,runId:source.runId,attempt:source.attempt,purpose:'offline-proof-only'})+'\n');
const worker=Buffer.from('export default {};\n'),config=Buffer.from('{"name":"synthetic"}\n');
function header(name,data,type='0',mutate=()=>{}){
 const h=Buffer.alloc(512);
 h.write(name);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);
 h.write(data.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);
 h.fill(32,148,156);h.write(type,156);h.write('ustar  \0',257);mutate(h);
 const sum=h.reduce((a,b)=>a+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148);
 return Buffer.concat([h,data,Buffer.alloc((512-data.length%512)%512)]);
}
const entries=()=>[header('proof.json',proof),header('upload-only.json',config),header('worker.bundle.js',worker)];
const tar=(parts=entries(),end=Buffer.alloc(1024))=>Buffer.concat([...parts,end]);
const packed=(bytes=tar())=>gzipSync(bytes);
const expected=(archive)=>({source,archiveSha256:sha(archive),archiveBytes:archive.length,workerSha256:sha(worker),workerBytes:worker.length,configSha256:sha(config),configBytes:config.length});
function check(archive,reason,exp=expected(archive)){const r=verifyProofArchive(archive,exp);assert.equal(r.status,'hold');assert.equal(r.reason,reason);assert.equal(r.authorized,false);assert.equal(r.producerVerified,false);}
test('exact canonical synthetic archive matches bytes only',()=>{
 const a=packed();assert.deepEqual(verifyProofArchive(a,expected(a)),{status:'archive_bytes_match',authorized:false,producerVerified:false,archiveSha256:sha(a),archiveBytes:a.length});
});
test('wrong digest, size or source shape fails closed',()=>{
 const a=packed(),e=expected(a);check(a,'archive_digest_or_size',{...e,archiveSha256:'f'.repeat(64)});check(a,'archive_digest_or_size',{...e,archiveBytes:a.length+1});
 check(a,'invalid_expectation',{...e,source:{...source,workflowSha:'f'.repeat(40)}});
 check(a,'invalid_expectation',{...e,authorized:true});
});
test('rejects wrong source head, run, attempt, duplicate proof keys and purpose',()=>{
 for(const b of [Buffer.from(proof.toString().replace(source.sha,'c'.repeat(40))),Buffer.from(proof.toString().replace('"42"','"44"')),Buffer.from(proof.toString().replace('"1"','"2"')),Buffer.from(proof.toString().replace('"head":','"head":"extra","head":')),Buffer.from(proof.toString().replace('offline-proof-only','release'))]){
   const p=entries();p[0]=header('proof.json',b);check(packed(tar(p)),'proof_binding');
 }
});
test('changed worker or config remains rejected even when outer digest matches',()=>{
 for(const i of [1,2]){const p=entries();p[i]=header(i===1?'upload-only.json':'worker.bundle.js',Buffer.from('changed'));check(packed(tar(p)),'member_digest_or_size');}
});
test('duplicate, missing, traversal, directory, link and extended headers rejected',()=>{
 const variants=[entries().slice(0,2),[...entries(),header('proof.json',proof)],[...entries(),header('../outside',worker)],
 [header('proof.json',proof,'5'),...entries().slice(1)],[header('proof.json',proof,'2',h=>h.write('elsewhere',157)),...entries().slice(1)],
 [header('proof.json',proof,'x'),...entries().slice(1)],[header('proof.json',proof,'0',h=>h.write('prefix',345)),...entries().slice(1)]];
 for(const p of variants)check(packed(tar(p)),'invalid_archive');
});
test('rejects invalid checksum, size field, padding and truncated or nonzero end',()=>{
 const p=entries();p[0][0]^=1;check(packed(tar(p)),'invalid_archive');
 check(packed(tar([header('proof.json',proof,'0',h=>h[124]=128),...entries().slice(1)])),'invalid_archive');
 const q=entries();q[0][512+proof.length]=1;check(packed(tar(q)),'invalid_archive');
 check(packed(tar(entries(),Buffer.alloc(512))),'invalid_archive');
 check(packed(tar(entries(),Buffer.concat([Buffer.alloc(1024),Buffer.from([1]),Buffer.alloc(511)]))),'invalid_archive');
});
test('bad gzip and decompression bomb held before archive interpretation',()=>{
 check(Buffer.from('not gzip'),'invalid_archive');
 check(gzipSync(Buffer.alloc(256*1024+512)),'invalid_archive');
});
test('actual POSIX ustar header and GNU block padding accepted without granting authority',()=>{
 const p=[header('proof.json',proof,'0',h=>h.write('ustar\x0000',257)),...entries().slice(1)];
 const a=packed(tar(p,Buffer.alloc(10240)));assert.equal(verifyProofArchive(a,expected(a)).status,'archive_bytes_match');
});

test('GNU tar reference fixture from the exact source staging command',()=>{
 // Three synthetic files only, generated with:
 // tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - proof.json upload-only.json worker.bundle.js | gzip -n
 const a=Buffer.from('H4sIAAAAAAAAA+3V0W7CIBQGYK/3FIRrNVCrTfQJfAy2nkY35BAKUdP47qMu2TJ34W7abdn/3dBDQoDAT31gbubPLbvJYFS2Kstrm922Si9X799v/VVVVBOhhlvSh9RGE4QYY6rfqJM7MrVcS/NNcipDctt+SFnkwsRIBx9zqXPlU/DcUq64aeze0cz3F2zGzp7l5eGndwu3krds6uv5DPYK3Mu/Kpaf86+1KhXyP4ZOOnPo89qeXdxR3D8hpv/JkcMLhfljcrWl/AIMMcf9/C++5F/j/z8KOnkOUdTUmGSj6C4bpB8AAAAAAAAAAAAAAAAA4C96BWpDAIkAKAAA','base64');
 assert.equal(sha(a),'11517058fe6edfe172cc70e228e867dc55993777b7d5b6a218450d90949bd00f');
 const result=verifyProofArchive(a,expected(a));assert.equal(result.status,'archive_bytes_match');assert.equal(result.authorized,false);assert.equal(result.producerVerified,false);
});
