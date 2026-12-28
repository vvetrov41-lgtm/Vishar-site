// Disposable browser/profile + loopback-only synthetic test. No CRM page,
// credentials, providers, existing browser profile or external endpoint.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
const executable = process.argv[2];
assert(executable, 'Supply the installed headless Chromium executable');
const profile = await mkdtemp(join(tmpdir(), 'vishar-1590-journal-browser-'));
const moduleSource = await readFile(new URL('./recovery-journal-store.mjs', import.meta.url));
const server = createServer((req, res) => {
  if (req.url === '/journal.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(moduleSource); }
  else if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Synthetic journal test</title>'); }
  else { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, socket;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let sequence = 0;
const pending = new Map();
function rpc(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 8000);
    pending.set(id, message => { clearTimeout(timeout); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function start() {
  browser = spawn(executable, ['--headless', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--disable-background-networking', '--disable-component-update', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`No DevTools endpoint: ${output.slice(-500)}`)), 8000);
    browser.stderr.on('data', data => { output += data; const match = output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    browser.once('error', error => { clearTimeout(timer); reject(error); });
    browser.once('exit', code => { clearTimeout(timer); reject(new Error(`Browser exited: ${code}`)); });
  });
  socket = new WebSocket(endpoint); await once(socket, 'open');
  socket.addEventListener('message', event => { const message = JSON.parse(event.data); const callback = pending.get(message.id); if (callback) { pending.delete(message.id); callback(message); } });
}
async function stop() {
  if (!browser) return;
  const child = browser;
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit');
    try { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' })); } catch { /* process fallback */ }
    await Promise.race([ended, sleep(1800)]);
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await ended; }
  }
  socket?.close(); socket = undefined; browser = undefined;
}
async function evaluate(sessionId, expression) {
  const response = await rpc('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  return response.result.value;
}
async function tab() {
  const { targetId } = await rpc('Target.createTarget', { url: origin });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  for (let n = 0; n < 50; n++) {
    try { if (await evaluate(sessionId, `location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`)) return sessionId; } catch { /* navigation pending */ }
    await sleep(50);
  }
  throw new Error('Synthetic page did not load');
}
const scope = { actorId: 'synthetic-actor', artistId: 'synthetic-artist', sessionId: 'synthetic-session', jobId: 'synthetic-job' };
const a = { ...scope, operationId: 'attempt-a', revision: 'revision-a' };
const b = { ...scope, operationId: 'attempt-b', revision: 'revision-b' };
function invoke(tabId, method, ...args) {
  return evaluate(tabId, `(async()=>{const {createJournalStore}=await import('/journal.mjs');return createJournalStore(indexedDB,'synthetic-vishar-1590').${method}(...${JSON.stringify(args)});})()`);
}
try {
  await start(); const first = await tab(), second = await tab();
  assert.deepEqual(await invoke(first, 'read', scope), { state: 'missing' });
  const results = await Promise.all([invoke(first, 'reserve', scope, a), invoke(second, 'reserve', scope, b)]);
  assert.deepEqual(results.map(x => x.state).sort(), ['conflict', 'stored']);
  const winner = results[0].state === 'stored' ? a : b;
  const loser = winner === a ? b : a;
  assert.deepEqual(await invoke(second, 'read', scope), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(first, 'reserve', scope, loser), { state: 'conflict' });
  assert.deepEqual(await invoke(second, 'read', { ...scope, actorId: 'other-actor' }), { state: 'missing' });
  assert.deepEqual(await invoke(first, 'reserve', scope, { ...a, artistId: 'other-artist' }), { state: 'unavailable' });
  console.log('PASS real Chromium: two independent tabs, one durable reservation, exact scope and no overwrite');
  await stop(); await start(); const restored = await tab();
  assert.deepEqual(await invoke(restored, 'read', scope), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(restored, 'reserve', scope, loser), { state: 'conflict' });
  console.log('PASS real Chromium: browser restart restores exact attempt and rejects another reservation');
} finally {
  await stop(); server.close(); await rm(profile, { recursive: true, force: true });
}
