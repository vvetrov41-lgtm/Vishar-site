import assert from 'node:assert/strict';
import { createWorkerConsentJournal } from '../lib/measurement-consent-worker-journal.mjs';
let state,abort=false;
const db={createObjectStore(){},transaction(){
 const tx={objectStore(){return {get(){return request(false)},put(value){return request(true,value)}}}};
 function request(write,value){
  const req={};
  Promise.resolve().then(()=>{if(abort){tx.onabort();return}if(write)state=value;req.result=state;tx.oncomplete()});
  return req;
 }
 return tx;
}};
const indexedDB={open(){const req={result:db};Promise.resolve().then(()=>{req.onupgradeneeded();req.onsuccess()});return req}};
const locks={request:async(n,o,task)=>task()};
const a=createWorkerConsentJournal({indexedDB,locks});
assert.equal(await a.pending(),true);
await a.begin();
assert.equal(await a.pending(),true);
await a.finish();
assert.equal(await a.pending(),false);
const restarted=createWorkerConsentJournal({indexedDB,locks});
assert.equal(await restarted.pending(),false);
await restarted.begin();
abort=true;
assert.equal(await restarted.exclusive(()=>restarted.finish()),null);
assert.equal(await restarted.pending(),true);
abort=false;
assert.equal(await a.pending(),true);
console.log('worker journal passed');
