import assert from 'node:assert/strict';
import { handleMeasurementConsent as handle } from '../lib/measurement-consent-handler.mjs';
import { denied, writeCookie } from '../lib/measurement-consent.mjs';
const apex = 'https://vishartattoo.com';
const booking = 'https://booking.vishartattoo.com';
const url = apex + '/api/measurement-consent';
const grant = { ...denied(), analytics: true, meta: true };
const req = (method, origin, extra = {}, body) => new Request(url, { method, headers: { ...(origin ? { Origin: origin } : {}), ...extra }, body });
let response = await handle(req('GET', apex));
assert.equal(response.status, 200);
assert.equal(response.headers.get('Access-Control-Allow-Origin'), apex);
assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
assert.match(response.headers.get('Cache-Control'), /no-store/);
assert.deepEqual(await response.json(), { ok: true, choice: null });
response = await handle(req('GET', null, { 'Sec-Fetch-Site': 'same-origin', Cookie: writeCookie(grant) }));
assert.deepEqual((await response.json()).choice, grant);
response = await handle(req('POST', null, { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, JSON.stringify(grant)));
assert.equal(response.status, 200);
assert.equal(response.headers.get('Set-Cookie'), writeCookie(grant));
for (const origin of [booking, 'https://crm.vishartattoo.com', 'null', 'https://booking.vishartattoo.com.evil.example', null]) {
  response = await handle(req('POST', origin, { 'Content-Type': 'application/json' }, JSON.stringify(grant)));
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
}
response = await handle(req('OPTIONS', apex, { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }));
assert.equal(response.status, 204);
assert.equal((await handle(req('OPTIONS', apex, { 'Access-Control-Request-Method': 'DELETE' }))).status, 403);
assert.equal((await handle(req('POST', apex, { 'Content-Type': 'text/plain' }, '{}'))).status, 415);
assert.equal((await handle(req('POST', apex, { 'Content-Type': 'application/json' }, '{'))).status, 400);
assert.equal((await handle(req('POST', apex, { 'Content-Type': 'application/json' }, 'x'.repeat(1025)))).status, 413);
for (const choice of [grant, denied()]) {
  response = await handle(req('POST', apex, { 'Content-Type': 'application/json' }, JSON.stringify(choice)));
  assert.equal(response.status, 200);
  const cookie = response.headers.get('Set-Cookie');
  assert.equal(cookie, writeCookie(choice));
  assert.deepEqual(await response.json(), { ok: true });
  response = await handle(req('GET', apex, { Cookie: cookie }));
  assert.deepEqual((await response.json()).choice, choice);
}
assert.equal((await handle(new Request('https://booking.vishartattoo.com/api/measurement-consent', { headers: { Origin: booking } }))).status, 404);
assert.equal((await handle(req('DELETE', apex))).status, 405);
console.log('measurement consent handler passed');
