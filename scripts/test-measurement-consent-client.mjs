#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const script = readFileSync(new URL('../assets/js/vishar-measurement-consent.js', import.meta.url), 'utf8');
const components = readFileSync(new URL('../components.js', import.meta.url), 'utf8');
assert.match(components, /authority\.src = '\/assets\/js\/vishar-measurement-consent\.js'/,
  'every page using components must load the first-party authority');
assert.match(components, /ready: function \(\) \{ return false; \}/,
  'missing authority must fail closed, not trust legacy localStorage');

const ALL = ['analytics', 'linkedSource', 'meta', 'openai'];
const denied = { version: 'v1', analytics: false, linkedSource: false, meta: false, openai: false };
const granted = { version: 'v1', analytics: true, linkedSource: true, meta: true, openai: true };
const JOURNAL = 'vishar.measurement.revocation.v1';
const SIGNAL = 'vishar.measurement.updated.v1';

function backend(initial = null) {
  return { value: initial ? { ...initial } : null, offline: false, posts: [], gets: 0 };
}
function storage(data = new Map()) {
  return {
    data, noRead: false, noWrite: false,
    getItem(k) {
      if (this.noRead) throw Error('storage read blocked');
      return data.get(k) ?? null;
    },
    setItem(k, v) {
      if (this.noWrite || (this.rejectWrite && this.rejectWrite(k, v))) throw Error('storage write blocked');
      data.set(k, String(v));
    },
    removeItem(k) {
      if (this.noWrite) throw Error('storage write blocked');
      data.delete(k);
    },
  };
}
function tab(server, local) {
  const callbacks = new Map();
  const changes = [];
  const window = {
    localStorage: local,
    document: {
      get cookie() { return server.fenceCookie || ''; },
      set cookie(value) {
        if (server.blockCookieWrites) return;
        server.fenceCookie = value.includes('Max-Age=0') ? '' : value.split(';')[0];
      },
    },
    addEventListener(name, callback) {
      if (!callbacks.has(name)) callbacks.set(name, []);
      callbacks.get(name).push(callback);
    },
    dispatchEvent(event) {
      changes.push(event.type);
      for (const cb of callbacks.get(event.type) || []) cb(event);
    },
    async fetch(url, options) {
      assert.equal(url, '/api/measurement-consent');
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store');
      if (server.offline) throw Error('network unavailable');
      if (options.method === 'GET') {
        server.gets += 1;
        const snapshot = server.value && { ...server.value };
        if (server.holdOneRead) {
          const held = server.holdOneRead;
          server.holdOneRead = null;
          held.started();
          await held.wait;
        }
        return new Response(JSON.stringify({ ok: true, choice: snapshot }));
      }
      assert.equal(options.method, 'POST');
      const next = JSON.parse(options.body);
      assert.deepEqual(Object.keys(next).sort(), Object.keys(denied).sort());
      server.posts.push(next);
      if (server.holdOnePost) {
        const held = server.holdOnePost;
        server.holdOnePost = null;
        held.started();
        await held.wait;
      }
      server.value = { ...next };
      return new Response(JSON.stringify({ ok: true }));
    },
  };
  vm.runInNewContext(script, { window, Event, Object, Promise, String, Date, Response });
  return {
    window, changes,
    async ready() { await window.VisharMeasurementConsent.refresh(); },
    choice(key = 'meta') { return window.VisharMeasurementConsent.purpose(key); },
    update: (choice) => window.VisharMeasurementConsent.update(choice),
    broadcast(key, value) { window.dispatchEvent({ type: 'storage', key, newValue: value }); },
    async focus() { window.dispatchEvent({ type: 'focus' }); await window.VisharMeasurementConsent.refresh(); },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

// 1. No cookie cannot grant anything. A fresh, explicit and read-back verified
// choice is the only way to start advertising or linked-source attribution.
{
  const server = backend();
  const a = tab(server, storage());
  await a.ready();
  assert.notEqual(a.choice(), 'granted', 'absence of cookie is not consent');
  assert.notEqual(a.choice('analytics'), 'granted', 'analytics requires explicit agreement');
  assert.equal(await a.update(granted), true);
  assert.equal(a.choice(), 'granted');
  assert.equal(a.choice('linkedSource'), 'granted');
  assert.equal(server.posts.length, 1);
  assert.deepEqual(server.value, granted);
  assert.equal(await a.update(denied), true);
  assert.equal(a.choice(), 'denied');
  assert.deepEqual(server.value, denied);
}

// 2. A known cookie must not be trusted after a failed read, even if it had
// been accepted earlier in this document.
{
  const server = backend(granted);
  const a = tab(server, storage());
  await a.ready();
  assert.equal(a.choice(), 'granted');
  server.offline = true;
  await a.focus();
  for (const k of ALL) assert.equal(a.choice(k), 'denied');
  assert.equal(await a.update({ meta: true }), false);
  server.offline = false;
  await a.focus();
  assert.equal(a.choice(), 'granted');
}

// 3. Offline withdrawal with readable/writable local storage fences the old
// server grant for this document and a new tab on the same origin.
{
  const server = backend(granted);
  const local = storage();
  const a = tab(server, local);
  await a.ready();
  assert.equal(a.choice(), 'granted');
  server.offline = true;
  assert.equal(await a.update(denied), false);
  for (const k of ALL) assert.equal(a.choice(k), 'denied');
  assert.equal(local.getItem(JOURNAL), 'pending');
  server.offline = false;
  const b = tab(server, local);
  await b.ready();
  for (const k of ALL) assert.equal(b.choice(k), 'denied');
  assert.deepEqual(server.value, granted, 'old server grant still exists until online revoke succeeds');
  assert.equal(await a.update(denied), true, 'retrying a full denial clears server cookie');
  await b.focus();
  assert.equal(b.choice(), 'denied');
  assert.deepEqual(server.value, denied);
}

// 4. If storage writes fail while a request fails, deny the current document.
// If reads are blocked too, a fresh document cannot import an old grant.
{
  const server = backend(granted);
  const local = storage();
  const a = tab(server, local);
  await a.ready();
  local.noWrite = true;
  server.offline = true;
  assert.equal(await a.update(denied), false);
  for (const k of ALL) assert.equal(a.choice(k), 'denied');
  // Reads remain available; only writes are blocked.
  server.offline = false;
  const b = tab(server, local);
  await b.ready();
  for (const k of ALL) assert.equal(b.choice(k), 'denied');
  assert.equal(await b.update({ meta: true }), false);
  assert.deepEqual(server.value, granted, 'an unsaved withdrawal cannot update an offline server cookie');
}

// 5. A storage notification of pending revocation blocks another live tab,
// including when the server still returns the older grant.
{
  const server = backend(granted);
  const local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  assert.equal(b.choice(), 'granted');
  server.offline = true;
  await a.update(denied);
  b.broadcast(JOURNAL, 'pending');
  await settle();
  assert.equal(b.choice(), 'denied');
  assert.equal(await b.update({ meta: true }), false);
}

// 6. An old GET must not overwrite a newer revocation if it finishes last.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  let releaseRead, observedRead;
  const waiting = new Promise(resolve => { releaseRead = resolve; });
  const started = new Promise(resolve => { observedRead = resolve; });
  server.holdOneRead = { wait: waiting, started: observedRead };
  const stale = a.window.VisharMeasurementConsent.refresh();
  await started; // GET captured a granted cookie before the revocation.
  assert.notEqual(a.choice(), 'granted', 'pending refresh suppresses measurement');
  assert.equal(await b.update(denied), true);
  assert.deepEqual(server.value, denied);
  releaseRead();
  await stale;
  assert.notEqual(a.choice(), 'granted', 'stale response must not restore withdrawn grant');
}


// 7. The pending marker must work even when the journal write alone fails.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  local.rejectWrite = (k) => k === JOURNAL;
  server.offline = true;
  assert.equal(await a.update(denied), false);
  server.offline = false;
  assert.equal(local.getItem(JOURNAL), null);
  b.broadcast(SIGNAL, local.getItem(SIGNAL));
  await b.ready();
  assert.equal(b.choice(), 'denied');
  assert.equal(await a.update(denied), true);
  assert.equal(await a.update(granted), true);
}
// 8. Withdrawal fences other tabs synchronously, even behind a held read.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  let release, started;
  const held = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  server.holdOneRead = { wait: held, started };
  const refreshing = a.window.VisharMeasurementConsent.refresh();
  await entered;
  const withdrawal = a.update(denied);
  assert.equal(local.getItem(JOURNAL), 'pending');
  assert.equal(b.choice(), 'denied');
  const c = tab(server, local);
  await c.ready();
  assert.equal(c.choice(), 'denied');
  release();
  await refreshing;
  assert.equal(await withdrawal, true);
}
// 9. A delayed granting POST must not resurrect a newer denial.
{
  const server = backend(denied), local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  let release, started;
  const held = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  server.holdOnePost = { wait: held, started };
  const acceptance = a.update(granted);
  await entered;
  assert.equal(await b.update(denied), true);
  a.broadcast(SIGNAL, local.getItem(SIGNAL));
  release();
  assert.equal(await acceptance, false);
  assert.deepEqual(server.value, denied);
  await b.focus();
  assert.equal(b.choice(), 'denied');
  assert.equal(await a.update(denied), true);
  assert.equal(await a.update(granted), true);
}
// 10. A failed pending-signal clear is a retryable failure, never success.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local);
  await a.ready();
  local.rejectWrite = (k, v) => k === SIGNAL && String(v).startsWith('denied:');
  assert.equal(await a.update(denied), false);
  assert.equal(a.choice(), 'denied');
  assert.match(local.getItem(SIGNAL), /^pending:/);
  local.rejectWrite = null;
  assert.equal(await a.update(denied), true);
  assert.equal(await a.update(granted), true);
}
// 11. A verified partial withdrawal preserves only the remaining purposes.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local);
  await a.ready();
  assert.equal(await a.update({ meta: false, openai: false }), true);
  assert.equal(a.choice('analytics'), 'granted');
  assert.equal(a.choice('meta'), 'denied');
  const b = tab(server, local);
  await b.ready();
  assert.equal(b.choice('analytics'), 'granted');
  assert.equal(b.choice('meta'), 'denied');
  // A stale full grant cannot be reimported against the recorded choice.
  server.value = granted;
  await b.focus();
  assert.equal(b.choice('meta'), 'denied');
}
// 12. Explicit acceptance after our own queued withdrawal must work once,
// without a second click, but only after verified denial.
for (const fail of [false, true]) {
  const server = backend(granted), local = storage();
  const a = tab(server, local);
  await a.ready();
  let release, started;
  const held = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  server.holdOnePost = { wait: held, started };
  const withdrawal = a.update(denied);
  await entered;
  const acceptance = a.update(granted);
  if (fail) local.rejectWrite = (k, v) => k === SIGNAL && String(v).startsWith('denied:');
  release();
  assert.equal(await withdrawal, !fail);
  assert.equal(await acceptance, !fail);
  assert.equal(a.choice(), fail ? 'denied' : 'granted');
  assert.equal(server.posts.length, fail ? 1 : 2);
}
// 13. A newer cross-tab withdrawal must invalidate the queued acceptance.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local), b = tab(server, local);
  await Promise.all([a.ready(), b.ready()]);
  let release, started;
  const held = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  server.holdOnePost = { wait: held, started };
  const withdrawal = a.update(denied);
  await entered;
  const acceptance = a.update(granted);
  assert.equal(await b.update(denied), true);
  release();
  assert.equal(await withdrawal, false);
  assert.equal(await acceptance, false);
  assert.deepEqual(server.value, denied);
}
// 14. Compensation for an older grant must preserve the newer local
// withdrawal receipt and the explicit acceptance queued after it.
{
  const server = backend(denied), local = storage();
  const a = tab(server, local);
  await a.ready();
  let release, started;
  const held = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  server.holdOnePost = { wait: held, started };
  const stale = a.update(granted);
  await entered;
  const withdrawal = a.update(denied);
  const acceptance = a.update(granted);
  release();
  assert.equal(await stale, false);
  assert.equal(await withdrawal, true);
  assert.equal(await acceptance, true);
  assert.equal(local.getItem(JOURNAL), null);
  assert.deepEqual(server.value, granted);
}
// 15. Independent cookie preserves an offline withdrawal when localStorage
// writes fail, including after both network and localStorage recover.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local);
  await a.ready();
  local.noWrite = true;
  server.offline = true;
  assert.equal(await a.update(denied), false);
  assert.match(server.fenceCookie, /^__Host-vishar-revocation=pending:[^;]+$/);
  local.noWrite = false;
  server.offline = false;
  const b = tab(server, local);
  await b.ready();
  assert.equal(b.choice(), 'denied');
  assert.equal(await b.update(granted), false);
  assert.equal(await b.update(denied), true);
  assert.equal(server.fenceCookie, '');
  assert.equal(await b.update(granted), true);
}
// 16. A failed cookie clear cannot authorize subsequent acceptance.
{
  const server = backend(granted), local = storage();
  const a = tab(server, local);
  await a.ready();
  server.offline = true;
  await a.update(denied);
  server.offline = false;
  server.blockCookieWrites = true;
  assert.equal(await a.update(denied), false);
  assert.equal(await a.update(granted), false);
  server.blockCookieWrites = false;
  assert.equal(await a.update(denied), true);
  assert.equal(await a.update(granted), true);
}
console.log('First-party consent fail-closed tests passed: 16 scenarios.');


