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
      if (this.noWrite) throw Error('storage write blocked');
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
  local.noRead = true;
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

console.log('First-party consent fail-closed tests passed: initial grant, read outage, offline withdrawal, unwritable storage, cross-tab fence, stale read.');

