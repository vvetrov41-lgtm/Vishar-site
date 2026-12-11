import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32,deflateRawSync,gzipSync} from 'node:zlib';
import {verifyProofZip} from './verify-proof-zip.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const source={repoId:'123',sha:'a'.repeat(40),tree:'b'.repeat(40),workflowSha:'a'.repeat(40),runId:'42',jobId:'43',attempt:'1'};
const worker=Buffer.from('synthetic worker'),config=Buffer.from('{}\n');
function entry(name,body){
 const h=Buffer.alloc(512);h.write(name);h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);h.write(body.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);h[156]=48;h.write('ustar\x0000',257);
 h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);
 return Buffer.concat([h,body,Buffer.alloc((512-body.length%512)%512)]);
}
const tar=gzipSync(Buffer.concat([entry('proof.json',Buffer.from(JSON.stringify({head:source.sha,runId:source.runId,attempt:source.attempt,purpose:'offline-proof-only'})+'\n')),entry('upload-only.json',config),entry('worker.bundle.js',worker),Buffer.alloc(1024)]));
const proof={source,archiveSha256:hash(tar),archiveBytes:tar.length,workerSha256:hash(worker),workerBytes:worker.length,configSha256:hash(config),configBytes:config.length};
const name=Buffer.from('bridge-prebuilt-proof.tar.gz');
function zip({body=tar,method=0,descriptor=false,filename=name}={}){
 const flags=descriptor?8:0,bytes=method===8?deflateRawSync(body):body,crc=crc32(body);
 const l=Buffer.alloc(30),c=Buffer.alloc(46),e=Buffer.alloc(22),d=Buffer.alloc(descriptor?16:0);
 l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(flags,6);l.writeUInt16LE(method,8);l.writeUInt16LE(filename.length,26);
 if(descriptor){d.writeUInt32LE(0x08074b50);d.writeUInt32LE(crc,4);d.writeUInt32LE(bytes.length,8);d.writeUInt32LE(body.length,12);}
 else{l.writeUInt32LE(crc,14);l.writeUInt32LE(bytes.length,18);l.writeUInt32LE(body.length,22);}
 c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt16LE(method,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(body.length,24);c.writeUInt16LE(filename.length,28);c.writeUInt32LE(0x81a40000,38);
 e.writeUInt32LE(0x06054b50);e.writeUInt16LE(1,8);e.writeUInt16LE(1,10);e.writeUInt32LE(c.length+filename.length,12);e.writeUInt32LE(l.length+filename.length+bytes.length+d.length,16);
 return Buffer.concat([l,filename,bytes,d,c,filename,e]);
}
const expect=z=>({zipSha256:hash(z),zipBytes:z.length,proof});
for(const method of [0,8])for(const descriptor of [false,true])test('valid method '+method+' descriptor '+descriptor,()=>{
 const z=zip({method,descriptor}),r=verifyProofZip(z,expect(z));assert.equal(r.status,'zip_and_archive_bytes_match');assert.equal(r.authorized,false);assert.equal(r.producerVerified,false);
});
test('outer hash and size independently pinned',()=>{const z=zip();assert.equal(verifyProofZip(z,{...expect(z),zipSha256:'f'.repeat(64)}).reason,'zip_digest_or_size');assert.equal(verifyProofZip(z,{...expect(z),zipBytes:z.length+1}).reason,'zip_digest_or_size');});
test('outer matching bytes do not replace inner digest and proof',()=>{const z=zip({body:Buffer.from('wrong')});assert.equal(verifyProofZip(z,expect(z)).reason,'inner_archive_digest_or_size');});
test('reject alternate, nested and traversal names',()=>{for(const filename of [Buffer.from('other.tar.gz'),Buffer.from('../bridge-prebuilt-proof.tar.gz'),Buffer.from('dir/bridge-prebuilt-proof.tar.gz')]){const z=zip({filename});assert.equal(verifyProofZip(z,expect(z)).status,'hold');}});
test('reject multiple entries, ZIP64, encryption, link and inconsistent local headers',()=>{
 for(const change of [z=>z.writeUInt16LE(2,z.length-12),z=>z.writeUInt32LE(0xffffffff,z.length-6),z=>z.writeUInt16LE(1,6),z=>z.writeUInt32LE(0xa1ff0000,z.length-22-name.length-46+38),z=>z.writeUInt32LE(0,18)]){
  const z=zip();change(z);assert.equal(verifyProofZip(z,expect(z)).reason,'invalid_zip');
 }
});
test('reject CRC mismatch, damaged descriptor, leading/trailing bytes and truncation',()=>{
 const z=zip(),bad=Buffer.from(z);bad[30+name.length]^=1;const d=zip({descriptor:true});d[d.length-22-46-name.length-16]^=1;
 for(const x of [bad,d,Buffer.concat([Buffer.from('x'),z]),Buffer.concat([z,Buffer.from('x')]),z.subarray(0,z.length-1)])assert.equal(verifyProofZip(x,expect(x)).reason,'invalid_zip');
});
test('oversized expansion and invalid expected envelope hold',()=>{const z=zip({method:8,body:Buffer.alloc(256*1024+1)});assert.equal(verifyProofZip(z,expect(z)).reason,'invalid_zip');assert.equal(verifyProofZip(Buffer.alloc(270000),expect(z)).status,'hold');});
