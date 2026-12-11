// Synthetic persistent-profile browser test, using the CRM's locked Playwright.
// No CRM origin, account, provider, or existing browser profile is contacted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
const require = createRequire(new URL('../../admin/package.json', import.meta.url));
const mode = process.argv[2] ?? 'webkit';
const ephemeral = process.argv.includes('--ephemeral');
assert(['webkit', 'chromium'].includes(mode));
const { [mode]: browserType } = require('playwright-core');
const profile = await mkdtemp(join(tmpdir(), 'vishar-journal-test-'));
const source = await readFile(new URL('./recovery-journal-store.mjs', import.meta.url));
const server = createServer((req, res) => {
  if (req.url === '/journal.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(source); }
  else if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Synthetic journal test</title>'); }
  else { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const dbName = 'synthetic-journal-test';
const scope = { actorId: 'actor-a', artistId: 'artist-a', sessionId: 'session-a', jobId: 'job-a' };
const first = { ...scope, operationId: 'attempt-a', revision: 'revision-a' };
const second = { ...scope, operationId: 'attempt-b', revision: 'revision-b' };
let context, browser;
async function launch() {
  if (ephemeral) { browser = await browserType.launch({ headless: true }); context = await browser.newContext(); }
  else context = await browserType.launchPersistentContext(profile, { headless: true });
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
}
async function page() { const p = await context.newPage(); await p.goto(origin); return p; }
async function invoke(p, method, args, name = dbName) {
  return p.evaluate(async ({ method, args, name }) => {
    const { createJournalStore } = await import('/journal.mjs');
    return createJournalStore(indexedDB, name)[method](...args);
  }, { method, args, name });
}
try {
  await launch(); const a = await page(), b = await page();
  assert.deepEqual(await invoke(a, 'read', [scope]), { state: 'missing' });
  const result = await Promise.all([invoke(a, 'reserve', [scope, first]), invoke(b, 'reserve', [scope, second])]);
  if (result.every(x => x.state === 'unavailable')) {
    assert.deepEqual(await invoke(a, 'read', [scope]), { state: 'missing' });
    throw new Error(`${mode}: safe refusal but strict IndexedDB durability is unavailable; product compatibility remains blocked`);
  }
  assert.deepEqual(result.map(x => x.state).sort(), ['conflict', 'stored']);
  const winner = result[0].state === 'stored' ? first : second;
  const loser = winner === first ? second : first;
  assert.deepEqual(await invoke(b, 'read', [scope]), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(a, 'reserve', [scope, loser]), { state: 'conflict' });
  assert.deepEqual(await invoke(b, 'read', [{ ...scope, actorId: 'other' }]), { state: 'missing' });
  console.log(`PASS ${mode} atomic first reservation and scope isolation`);
  if (ephemeral) { await a.close(); await b.close(); }
  else { await context.close(); context = undefined; await launch(); }
  const restored = await page();
  assert.deepEqual(await invoke(restored, 'read', [scope]), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(restored, 'reserve', [scope, loser]), { state: 'conflict' });
  console.log(`PASS ${mode} ${ephemeral ? 'page close and reopen (not process persistence)' : 'persistent profile restart'}`);
  // Real IDB transaction aborted after add. Fault injection, not a quota or
  // power-loss simulation. The public primitive must not report stored.
  const abortName = 'synthetic-journal-abort';
  const aborted = await restored.evaluate(async ({ scope, first, name }) => {
    const { createJournalStore } = await import('/journal.mjs');
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) { const request = original.apply(this, args); this.transaction.abort(); return request; };
    try { return await createJournalStore(indexedDB, name).reserve(scope, first); }
    finally { IDBObjectStore.prototype.add = original; }
  }, { scope, first, name: abortName });
  assert.deepEqual(aborted, { state: 'unavailable' });
  assert.deepEqual(await invoke(restored, 'read', [scope], abortName), { state: 'missing' });
  console.log(`PASS ${mode} transaction abort leaves no successful reservation`);
  // An incompatible schema/version must refuse instead of treating it as empty.
  await restored.evaluate(async name => {
    await new Promise((resolve, reject) => { const req = indexedDB.open(name, 2); req.onerror = () => reject(req.error); req.onsuccess = () => { req.result.close(); resolve(); }; });
  }, dbName);
  assert.deepEqual(await invoke(restored, 'read', [scope]), { state: 'unavailable' });
  assert.deepEqual(await invoke(restored, 'reserve', [scope, loser]), { state: 'unavailable' });
  console.log(`PASS ${mode} incompatible journal version fails closed`);
  // A new isolated database is not proof that a previous attempt never existed.
  assert.deepEqual(await invoke(restored, 'read', [scope], 'synthetic-journal-new'), { state: 'missing' });
  console.log(`PASS ${mode} new storage is missing, never authoritative clear`);
} finally {
  await context?.close(); await browser?.close(); server.close(); await rm(profile, { recursive: true, force: true });
}
