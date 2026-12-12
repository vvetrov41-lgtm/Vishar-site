import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {handleClientReferences} from '../workers/routes/client-references.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9XcAAAAASUVORK5CYII=','base64');
function fixture(){
 const artistId=randomUUID(),clientId=randomUUID(),referenceId=randomUUID(),actor={id:randomUUID()};
 const path='/crm/client-references/'+artistId+'/'+clientId;
 const row={generation:referenceId,attempt:randomUUID(),targetPath:'artists/'+artistId+'/clients/'+clientId+'/references/'+referenceId+'.png',mime:'image/png',size:png.length,digest:createHash('sha256').update(png).digest('hex'),object:{id:randomUUID(),version:'v1'}};
 let reads=0,lookups=0;
 const db={async readyReference(r){assert.deepEqual(r,{artistId,clientId,referenceId});lookups++;return structuredClone(row)}};
 const storage={async read(bucket,p){assert.equal(bucket,'crm-files');assert.equal(p,row.targetPath);reads++;return new Response(png,{headers:{'content-type':'image/png'}})}};
 const ports={async authenticate(){return actor},async allowRequest(_,a){assert.equal(a,actor);return true},async bindActor(a){assert.equal(a,actor);return {db,storage}}};
 return {ports,db,storage,row,artistId,clientId,referenceId,get reads(){return reads},get lookups(){return lookups},request(method='GET',body,extra=''){return new Request('https://example.test'+path+(method==='GET'?'/'+referenceId:'')+extra,{method,...(body!==undefined?{body,headers:{'content-type':'application/json'}}:{})})}};
}
test('ready read returns bytes, no-store, no object URL',async()=>{const f=fixture(),r=await handleClientReferences(f.request(),f.ports);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await r.arrayBuffer()),png);assert.equal(f.lookups,2);assert.equal(f.reads,1)});
test('missing auth returns 401 before any DB or storage operation',async()=>{const f=fixture();f.ports.authenticate=async()=>null;assert.equal((await handleClientReferences(f.request(),f.ports)).status,401);assert.equal(f.lookups,0);assert.equal(f.reads,0)});
test('missing binding or permission fails closed',async()=>{const f=fixture();assert.equal((await handleClientReferences(f.request(),{})).status,503);f.ports.allowRequest=async()=>false;assert.equal((await handleClientReferences(f.request(),f.ports)).status,403);assert.equal(f.lookups,0)});
test('unknown reference indistinguishable from denied scope',async()=>{const f=fixture();f.db.readyReference=async()=>null;assert.equal((await handleClientReferences(f.request(),f.ports)).status,404);assert.equal(f.reads,0)});
test('revocation after byte fetch returns no bytes',async()=>{const f=fixture(),ready=f.db.readyReference;let n=0;f.db.readyReference=async r=>++n===1?ready(r):null;const response=await handleClientReferences(f.request(),f.ports);assert.equal(response.status,404);assert.deepEqual(await response.json(),{error:'not_found'});assert.equal(f.reads,1)});
test('changed object identity or digest rejected',async()=>{const f=fixture(),ready=f.db.readyReference;let n=0;f.db.readyReference=async r=>{const x=await ready(r);if(++n===2)x.object.version='v2';return x};assert.equal((await handleClientReferences(f.request(),f.ports)).status,404);f.db.readyReference=ready;f.row.digest='0'.repeat(64);assert.equal((await handleClientReferences(f.request(),f.ports)).status,404)});
test('noncanonical path rejected before storage',async()=>{const f=fixture();f.row.targetPath='other/path.png';assert.equal((await handleClientReferences(f.request(),f.ports)).status,404);assert.equal(f.reads,0)});
test('reject query parameters and wrong method',async()=>{const f=fixture();assert.equal((await handleClientReferences(f.request('GET',undefined,'?path=else'),f.ports)).status,404);assert.equal((await handleClientReferences(f.request('DELETE'),f.ports)).status,405)});
test('bounded promotion POST accepts only exact IDs, not actor, path, URL or oversize',async()=>{const f=fixture();let count=0;f.db.prepare=async r=>{count++;assert.equal(r.artistId,f.artistId);assert.equal(r.clientId,f.clientId);return null};const body={messageId:randomUUID(),requestKey:randomUUID()};assert.equal((await handleClientReferences(f.request('POST',JSON.stringify(body)),f.ports)).status,404);assert.equal(count,1);for(const bad of [{...body,actorId:randomUUID()},{...body,path:'other'},{...body,url:'https://example.test'},{...body,messageId:'bad'},'x'.repeat(1024)]){assert.equal((await handleClientReferences(f.request('POST',JSON.stringify(bad)),f.ports)).status,400)}assert.equal(count,1)});

test('ready POST without currently readable object returns 202, not false success',async()=>{const f=fixture(),messageId=randomUUID();f.db.prepare=async()=>({...f.row,state:'ready',sourcePath:'artists/'+f.artistId+'/messages/'+messageId+'.png'});f.db.readyReference=async()=>null;f.storage.upload=async()=>assert.fail('must never re-upload ready reference');const r=await handleClientReferences(f.request('POST',JSON.stringify({messageId,requestKey:randomUUID()})),f.ports);assert.equal(r.status,202);assert.deepEqual(await r.json(),{state:'pending'});assert.equal(f.reads,0)});
