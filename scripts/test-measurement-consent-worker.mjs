import assert from 'node:assert/strict';
import { installConsentWorker } from '../lib/measurement-consent-worker.mjs';
import { MessageChannel } from 'node:worker_threads';
import { createConsentPortClient } from '../lib/measurement-consent-port.mjs';
const wrong={location:{origin:'https://booking.vishartattoo.com'}};
assert.equal(installConsentWorker(wrong),false);
assert.equal(wrong.onconnect,undefined);
let calls=0;
const scope={location:{origin:'https://vishartattoo.com'},navigator:{},fetch:async()=>{calls++;throw Error('unexpected')}};
assert.equal(installConsentWorker(scope),true);
const {port1,port2}=new MessageChannel();
scope.onconnect({ports:[port1]});
const client=createConsentPortClient(port2);
try {
 assert.equal(await client.refresh(),null);
 assert.equal(calls,0);
} finally {client.close();port1.close();}
console.log('consent worker wiring passed');
