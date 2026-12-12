import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {transferClientReference} from '../workers/lib/client-reference-transfer.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9XcAAAAASUVORK5CYII=','base64');
const digest=createHash('sha256').update(png).digest('hex');
function fixture() {
 const req={artistId:randomUUID(),clientId:randomUUID(),messageId:randomUUID(),requestKey:randomUUID()};
 const row={generation:randomUUID(),state:'pending',attempt:null,sourcePath:'artists/'+req.artistId+'/messages/'+req.messageId+'.png'};
 row.targetPath='artists/'+req.artistId+'/clients/'+req.clientId+'/references/'+row.generation+'.png';
 let calls=0,target=null,enabled=true,identity={id:randomUUID(),version:'v1'};
 const db={
  async prepare(){return {...row}},
  async admit(g,v){assert.equal(g,row.generation);if(!enabled)return null;const first=!row.attempt; if(first)Object.assign(row,v,{attempt:randomUUID()});return {...row,admittedNow:first}},
  async objectIdentity(){return target&&{...identity}},
  async readyReference(r){assert.deepEqual(r,{artistId:req.artistId,clientId:req.clientId,referenceId:row.generation});return row.state==='ready'&&target?{...row,object:{...identity}}:null},
  async finish(g,a,v){assert.equal(g,row.generation);assert.equal(a,row.attempt);assert.equal(v.digest,row.digest);assert.equal(v.objectId,identity.id);assert.equal(v.objectVersion,identity.version);row.state='ready';return 'ready'}
 };
 const response=b=>new Response(b,{headers:{'content-type':'image/png'}});
 const storage={
  async read(bucket,path){assert.equal(path,bucket==='communication-media'?row.sourcePath:row.targetPath);return bucket==='communication-media'?response(png):target?response(target):new Response(null,{status:404})},
  async upload(bucket,path,bytes,mime,options){assert.equal(bucket,'crm-files');assert.equal(path,row.targetPath);assert.equal(mime,'image/png');assert.equal(options.upsert,false);calls++;target=Buffer.from(bytes)}
 };
 return {req,row,db,storage,response,get calls(){return calls},set target(v){target=v},set enabled(v){enabled=v},set identity(v){identity=v}};
}
const transfer=f=>transferClientReference(f.req,f);
test('one upload and verified finish',async()=>{const f=fixture();assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});assert.equal(f.row.digest,digest);assert.equal(f.calls,1);assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});assert.equal(f.calls,1)});
test('no caller supplied paths',async()=>{const f=fixture();f.req.path='forged';assert.deepEqual(await transfer(f),{state:'invalid'});assert.equal(f.calls,0)});
test('noncanonical server path denied before reading',async()=>{const f=fixture();f.row.targetPath='different';assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.calls,0)});
test('disabled before admission',async()=>{const f=fixture();f.enabled=false;assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.calls,0);assert.equal(f.row.attempt,null)});
test('lost durable admission response does not reissue write',async()=>{const f=fixture(),admit=f.db.admit;f.db.admit=async(...args)=>{await admit(...args);throw Error('lost')};assert.deepEqual(await transfer(f),{state:'pending'});assert(f.row.attempt);f.db.admit=admit;assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.calls,0)});
test('lost write response reconciles matching bytes',async()=>{const f=fixture(),upload=f.storage.upload;f.storage.upload=async(...args)=>{await upload(...args);throw Error('lost')};assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});assert.equal(f.calls,1)});
test('lost finish response replays ready',async()=>{const f=fixture(),finish=f.db.finish;f.db.finish=async(...args)=>{await finish(...args);throw Error('lost')};assert.deepEqual(await transfer(f),{state:'pending'});assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});assert.equal(f.calls,1)});
test('admitted attempt can settle after disable',async()=>{const f=fixture();await f.db.admit(f.row.generation,{digest,size:png.length,mime:'image/png'});f.target=png;f.enabled=false;assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});assert.equal(f.calls,0)});
test('admitted mismatch remains pending',async()=>{const f=fixture();await f.db.admit(f.row.generation,{digest:'0'.repeat(64),size:png.length,mime:'image/png'});f.target=png;assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.calls,0)});
test('changed object identity blocks finish',async()=>{const f=fixture(),id=f.db.objectIdentity;let n=0;f.db.objectIdentity=async()=>{if(++n===2)f.identity={id:randomUUID(),version:'v2'};return id()};assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.row.state,'pending')});
test('cancelled state cannot upload',async()=>{const f=fixture();f.row.state='cancelled';assert.deepEqual(await transfer(f),{state:'cancelled'});assert.equal(f.calls,0)});
test('denied actor never reads or writes',async()=>{const f=fixture();f.db.prepare=async()=>null;f.storage.read=async()=>assert.fail('unexpected read');assert.deepEqual(await transfer(f),{state:'denied'});assert.equal(f.calls,0)});
test('wrong MIME and oversize refused before admission',async()=>{const f=fixture();f.storage.read=async()=>new Response(png,{headers:{'content-type':'image/jpeg'}});assert.deepEqual(await transfer(f),{state:'source_invalid'});f.storage.read=async()=>f.response(new Uint8Array(4*1024*1024+1));assert.deepEqual(await transfer(f),{state:'source_invalid'});assert.equal(f.row.attempt,null);assert.equal(f.calls,0)});

test('ready replay after disable verifies same copy; disappearance stays pending without another write',async()=>{const f=fixture();assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});f.enabled=false;assert.deepEqual(await transfer(f),{state:'ready',referenceId:f.row.generation});f.target=null;assert.deepEqual(await transfer(f),{state:'pending'});assert.equal(f.calls,1)});
