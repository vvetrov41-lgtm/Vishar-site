/* First-party consent authority. No legacy grants, identifiers, cross-origin frames or workers. */
(function (w) {
  'use strict';
  var ENDPOINT = '/api/measurement-consent';
  var VERSION = 'v1';
  var PURPOSES = ['analytics', 'linkedSource', 'meta', 'openai'];
  var JOURNAL = 'vishar.measurement.revocation.v1';
  var SIGNAL = 'vishar.measurement.updated.v1';
  var result = null;
  var initialized = false;
  var pending = true;
  var locked = false;
  var authorityOnline = false;
  var serial = Promise.resolve();
  var epoch = 0;
  var PROBE = 'vishar.measurement.storage-probe.v1';
  function deny() { return { version: VERSION, analytics: false, linkedSource: false, meta: false, openai: false }; }
  function valid(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (Object.keys(value).length !== PURPOSES.length + 1 || value.version !== VERSION) return false;
    if (!PURPOSES.every(function (key) { return typeof value[key] === 'boolean'; })) return false;
    return !value.linkedSource || value.analytics;
  }
  var REVOCATION_COOKIE = '__Host-vishar-revocation';
  var observedCookieFence = null;
  var localCookieFence = null;
  function cookieFence() {
    try {
      if (!w.document) return null;
      var matches = w.document.cookie.split(';').map(function (part) { return part.trim(); })
        .filter(function (part) { return part.startsWith(REVOCATION_COOKIE + '='); });
      return matches.length ? matches.join(';') : null;
    } catch (error) { return 'unreadable'; }
  }
  function markCookieFence() {
    try {
      if (w.document) {
        w.document.cookie = REVOCATION_COOKIE + '=pending:' + String(Date.now()) + ':' + String(Math.random()).slice(2) + '; Path=/; Secure; SameSite=Strict; Max-Age=15552000';
        localCookieFence = cookieFence();
      }
    } catch (error) { /* independent best effort; never grants consent */ }
  }
  function clearCookieFence() {
    if (!cookieFence()) return;
    w.document.cookie = REVOCATION_COOKIE + '=; Path=/; Secure; SameSite=Strict; Max-Age=0';
    if (cookieFence()) throw Error('revocation cookie retained');
    localCookieFence = null;
  }
  function revokeLocal() {
    epoch++;
    result = deny();
    authorityOnline = false;
    locked = true;
    markCookieFence();
    try { w.localStorage.setItem(JOURNAL, 'pending'); } catch (error) { /* inaccessible: deny for this document */ }
    try { w.localStorage.setItem(SIGNAL, 'pending:' + String(Date.now()) + ':' + String(Math.random())); } catch (error) { /* best effort */ }
    w.dispatchEvent(new Event('vishar-measurement-consent-change'));
  }
  function hasPending() {
    if (locked || cookieFence()) return true;
    try { return w.localStorage.getItem(JOURNAL) === 'pending' || String(w.localStorage.getItem(SIGNAL)).startsWith('pending:'); }
    catch (error) { return true; }
  }
  function writable() {
    try {
      var token = String(Math.random());
      w.localStorage.setItem(PROBE, token);
      if (w.localStorage.getItem(PROBE) !== token) return false;
      w.localStorage.removeItem(PROBE);
      return w.localStorage.getItem(PROBE) === null;
    } catch (error) { return false; }
  }
  function bits(value) { return PURPOSES.map(function (key) { return value[key] ? '1' : '0'; }).join(''); }
  function grants(value) { return value && PURPOSES.some(function (key) { return value[key]; }); }
  function fresh() {
    if (hasPending() || !initialized || pending || !authorityOnline) return null;
    return result;
  }
  function signalSnapshot() {
    try { return w.localStorage.getItem(SIGNAL); } catch (error) { return null; }
  }
  function notify() { w.dispatchEvent(new Event('vishar-measurement-consent-change')); }
  function reconcileCookieFence() {
    var current = cookieFence();
    if (current === observedCookieFence) return;
    var previous = observedCookieFence;
    observedCookieFence = current;
    if (current && current !== previous) {
      if (current === localCookieFence) return;
      epoch++;
      locked = true;
      result = deny();
      authorityOnline = false;
      pending = false;
      notify();
      return;
    }
    if (!current && previous) {
      var journal = null;
      var signal = null;
      try { journal = w.localStorage.getItem(JOURNAL); signal = w.localStorage.getItem(SIGNAL); } catch (error) { /* remain locked when storage is unavailable */ }
      if (journal !== 'pending' && !String(signal).startsWith('pending:')) locked = false;
      refresh();
    }
  }
  async function remote(method, choice) {
    var options = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' } };
    if (method === 'POST') options.body = JSON.stringify(choice);
    var res = await w.fetch(ENDPOINT, options);
    if (!res.ok) throw Error('consent endpoint unavailable');
    var body = await res.json();
    if (!body || body.ok !== true) throw Error('invalid consent response');
    return body;
  }
  async function readConfirmed() {
    var payload = await remote('GET');
    return valid(payload.choice) ? payload.choice : null;
  }
  async function load() {
    pending = true;
    authorityOnline = false;
    notify();
    var before = signalSnapshot();
    var generation = epoch;
    var cookieBefore = cookieFence();
    try {
      var received = await readConfirmed();
      if (before !== signalSnapshot() || generation !== epoch || cookieBefore !== cookieFence()) throw Error('consent changed during read');
      if (grants(received) && (!writable() || String(before).startsWith('denied:') ||
          (String(before).startsWith('accepted:') && !String(before).startsWith('accepted:' + bits(received) + ':')))) {
        result = deny();
        authorityOnline = false;
      } else {
        var journal = null;
        var signal = null;
        try { journal = w.localStorage.getItem(JOURNAL); signal = w.localStorage.getItem(SIGNAL); } catch (error) { /* remain locked when storage is unavailable */ }
        if (!cookieFence() && journal !== 'pending' && !String(signal).startsWith('pending:')) locked = false;
        authorityOnline = true;
        result = hasPending() ? deny() : received;
      }
    } catch (error) {
      result = null;
      authorityOnline = false;
    } finally {
      initialized = true;
      pending = false;
      notify();
    }
  }
  function enqueue(action) {
    var next = serial.then(action, action);
    serial = next.catch(function () {});
    return next;
  }
  async function save(partial) {
    if (!initialized) await load();
    var fullChoice = PURPOSES.every(function (key) { return Object.hasOwn(partial, key); });
    var allDenied = fullChoice && PURPOSES.every(function (key) { return partial[key] === false; });
    if ((!authorityOnline || hasPending()) && !allDenied) return false;
    var base = fresh() || deny();
    var next = Object.assign({}, base, partial, { version: VERSION });
    if (partial.linkedSource === true) next.analytics = true;
    if (partial.analytics === false) next.linkedSource = false;
    if (!valid(next)) return false;
    if (grants(next) && !writable()) return false;
    if (hasPending() && PURPOSES.some(function (key) { return next[key]; })) return false;
    var reducing = PURPOSES.some(function (key) { return base[key] && !next[key]; });
    if (reducing || PURPOSES.every(function (key) { return next[key] === false; })) {
      if (!locked) revokeLocal();
    }
    var before = signalSnapshot();
    var generation = epoch;
    var cookieBefore = cookieFence();
    pending = true;
    notify();
    try {
      await remote('POST', next);
      var observed = await readConfirmed();
      if (generation !== epoch || before !== signalSnapshot() || cookieBefore !== cookieFence()) {
        if (grants(next)) {
          if (!(ownWithdrawal && ownWithdrawal.generation === epoch &&
              ownWithdrawal.pendingSignal === signalSnapshot() && locked &&
              String(signalSnapshot()).startsWith('pending:'))) revokeLocal();
          await remote('POST', deny());
        }
        throw Error('consent changed during write');
      }
      if (!valid(observed) || PURPOSES.some(function (key) { return observed[key] !== next[key]; })) throw Error('consent readback mismatch');
      if (hasPending()) {
        if (grants(observed) && !(reducing && locked)) throw Error('pending revocation');
        try {
          w.localStorage.removeItem(JOURNAL);
          if (w.localStorage.getItem(JOURNAL) === 'pending') throw Error('unwritable revocation journal');
        } catch (error) { throw Error('revocation journal unavailable'); }
        var cleared = (grants(observed) ? 'accepted:' + bits(observed) + ':' : 'denied:') + String(Date.now()) + ':' + String(Math.random());
        w.localStorage.setItem(SIGNAL, cleared);
        if (signalSnapshot() !== cleared) throw Error('revocation signal unavailable');
        clearCookieFence();
        locked = false;
        if (hasPending()) throw Error('revocation fence retained');
      } else if (grants(observed)) {
        if (!writable()) throw Error('grant storage unavailable');
        var accepted = 'accepted:' + bits(observed) + ':' + String(Date.now()) + ':' + String(Math.random());
        w.localStorage.setItem(SIGNAL, accepted);
        if (signalSnapshot() !== accepted) throw Error('grant signal unavailable');
      }
      result = observed;
      authorityOnline = true;
      return true;
    } catch (error) {
      if (grants(next) && !locked) revokeLocal();
      result = deny();
      authorityOnline = false;
      return false;
    } finally {
      pending = false;
      initialized = true;
      notify();
    }
  }
  var ownWithdrawal = null;
  function update(partial) {
    partial = Object.assign({}, partial);
    var allDenied = PURPOSES.every(function (key) { return partial[key] === false; });
    if (allDenied) {
      revokeLocal();
      var receipt = { generation: epoch, pendingSignal: signalSnapshot(), pendingCookie: cookieFence(), verifiedSignal: null };
      ownWithdrawal = receipt;
      return enqueue(async function () {
        if (receipt.generation !== epoch || receipt.pendingSignal !== signalSnapshot() || receipt.pendingCookie !== cookieFence()) return false;
        var ok = await save(partial);
        if (ok && receipt.generation === epoch) {
          var confirmed = signalSnapshot();
          if (String(confirmed).startsWith('denied:')) receipt.verifiedSignal = confirmed;
        }
        return ok;
      });
    }
    var generation = epoch;
    var before = signalSnapshot();
    var preceding = ownWithdrawal;
    var followsOwnWithdrawal = preceding && preceding.generation === generation &&
      preceding.pendingSignal === before && preceding.pendingCookie === cookieFence() && String(before).startsWith('pending:');
    return enqueue(function () {
      if (generation !== epoch) return false;
      if (followsOwnWithdrawal) {
        if (!preceding.verifiedSignal || preceding.verifiedSignal !== signalSnapshot() || hasPending()) return false;
      } else if (before !== signalSnapshot() || cookieFence() !== null) return false;
      return save(partial);
    });
  }
  function refresh() { return enqueue(load); }
  function purpose(key) {
    if (!PURPOSES.includes(key)) return null;
    if (!initialized || pending || hasPending() || !authorityOnline) return 'denied';
    return result && result[key] ? 'granted' : result ? 'denied' : null;
  }
  var api = {
    ready: function () { return initialized && !pending; },
    purpose: purpose,
    update: update,
    refresh: refresh,
    denied: deny
  };
  w.VisharMeasurementConsent = api;
  w.addEventListener('storage', function (event) {
    if ((event.key === JOURNAL && event.newValue === 'pending') || (event.key === SIGNAL && String(event.newValue).startsWith('pending:'))) {
      result = deny();
      authorityOnline = false;
    }
    if (event.key === JOURNAL || event.key === SIGNAL || event.key === null) {
      result = null;
      authorityOnline = false;
      pending = true;
      notify();
      refresh();
    }
  });
  w.addEventListener('focus', refresh);
  w.addEventListener('pageshow', refresh);
  observedCookieFence = cookieFence();
  if (w.setInterval) w.setInterval(reconcileCookieFence, 1000);
  refresh();
})(window);
