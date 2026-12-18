import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { attachConsentPort, createConsentPortClient } from '../lib/measurement-consent-port.mjs';
import { createConsentCoordinator } from '../lib/measurement-consent-coordinator.mjs';
import { denied } from '../lib/measurement-consent.mjs';
let stored=null, pending=false, fail=false, quota=false;
const journal={exclusive:async task=>task(),pending:async()=>pending,begin:async()=>{if(quota)throw Error('quota');pending=true},finish:async()=>{pending=false}};
const coordinator=createConsentCoordinator({journal,read:async()=>stored,write:async v=>{if(fail)throw Error('offline');stored=v}});
function connect(){const {port1,port2}=new MessageChannel();attachConsentPort(port1,coordinator);return {client:createConsentPortClient(port2),port1};}
const a=connect(),b=connect();
try {
 const grant={...denied(),meta:true};
 assert.deepEqual(await a.client.save(grant),grant);
 assert.deepEqual(await b.client.refresh(),grant);
 quota=true;fail=true;
 assert.equal(await b.client.save(denied()),null);
 assert.equal(await a.client.refresh(),null);
 quota=false;fail=false;
 assert.deepEqual(await b.client.save(denied()),denied());
 assert.deepEqual(await a.client.refresh(),denied());
 a.client.close();
 assert.equal(await a.client.refresh(),null);
} finally {a.client.close();b.client.close();a.port1.close();b.port1.close();}
const {port1,port2}=new MessageChannel();
const silent=createConsentPortClient(port2,{timeoutMs:10});
try {assert.equal(await silent.refresh(),null);} finally {silent.close();port1.close();}
console.log('measurement consent port passed');
