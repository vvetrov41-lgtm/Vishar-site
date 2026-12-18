import assert from 'node:assert/strict';
import { createConsentClient } from '../lib/measurement-consent-client.mjs';
import { denied } from '../lib/measurement-consent.mjs';
const origin = 'https://booking.vishartattoo.com';
const grant = { ...denied(), meta: true };
let stored = null, blocked = false, offline = false;
const calls = [];
const fetchImpl = async (url, init) => {
  calls.push({url, init});
  if (offline) throw Error('offline');
  if (init.method === 'POST') {
    if (!blocked) stored = JSON.parse(init.body);
    return Response.json({ok:true});
  }
  return Response.json({ok:true, choice:stored});
};
const client = createConsentClient({origin,fetchImpl});
assert.equal(client.getChoice(), null);
assert.equal(await client.refresh(), null);
assert.deepEqual(await client.save(grant), grant);
assert.equal(calls.at(-1).init.credentials, 'include');
assert.equal(calls.at(-1).init.redirect, 'error');
const revoke = client.revoke();
assert.equal(client.getChoice(), null);
assert.deepEqual(await revoke, denied());
blocked = true;
assert.equal(await client.save(grant), null);
assert.equal(client.getChoice(), null);
blocked = false;
await client.save(grant);
offline = true;
assert.equal(await client.refresh(), null);
offline = false;
const first = client.save(grant);
const last = client.revoke();
assert.equal(await first, null);
assert.deepEqual(await last, denied());
assert.deepEqual(stored, denied());
// Failed revocation followed by a successful read of the stale grant.
await client.save(grant);
offline = true;
assert.equal(await client.revoke(), null);
offline = false;
assert.deepEqual(stored, grant);
assert.equal(await client.refresh(), null);
assert.equal(client.getChoice(), null);
assert.deepEqual(await client.revoke(), denied());
assert.deepEqual(await client.refresh(), denied());
// Cookie write blocked during withdrawal, then stale server read.
await client.save(grant);
blocked = true;
assert.equal(await client.revoke(), null);
assert.equal(await client.refresh(), null);
blocked = false;
assert.deepEqual(await client.revoke(), denied());
assert.throws(() => createConsentClient({origin:'https://crm.vishartattoo.com',fetchImpl}));
console.log('measurement consent client passed');
