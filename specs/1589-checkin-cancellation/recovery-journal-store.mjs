// Isolated IndexedDB primitive for #1590. No RPCs, no product wiring and no
// permission to prepare or cancel. Missing storage is NEVER authoritative clear.
const keys = ['actorId', 'artistId', 'sessionId', 'jobId'];
const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const scopeKey = scope => keys.every(key => valid(scope?.[key]))
  ? JSON.stringify(keys.map(key => scope[key])) : null;
const canonicalAttempt = (scope, attempt) => {
  const key = scopeKey(scope);
  if (!key || key !== scopeKey(attempt) || !valid(attempt.operationId) || !valid(attempt.revision)) return null;
  return Object.fromEntries([...keys, 'operationId', 'revision'].map(field => [field, attempt[field]]));
};
const unavailable = () => ({ state: 'unavailable' });
function decode(scope, value) {
  if (value === undefined) return { state: 'missing' };
  const attempt = canonicalAttempt(scope, value?.attempt);
  if (value?.schema !== 1 || value?.state !== 'pending' || !attempt) return unavailable();
  return { state: 'pending', attempt };
}

export function createJournalStore(indexedDB, name) {
  function open() {
    return new Promise((resolve, reject) => {
      let abandoned = false;
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = event => {
        if (abandoned || event.oldVersion !== 0) { request.transaction.abort(); return; }
        request.result.createObjectStore('attempts');
      };
      request.onblocked = () => { abandoned = true; reject(new Error('journal blocked')); };
      request.onerror = () => reject(new Error('journal unavailable'));
      request.onsuccess = () => {
        const db = request.result;
        if (abandoned) { db.close(); return; }
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }
  async function run(scope, attempt) {
    const key = scopeKey(scope);
    if (!key || (attempt !== undefined && !canonicalAttempt(scope, attempt))) return unavailable();
    let db;
    try {
      db = await open();
      return await new Promise(resolve => {
        const writing = attempt !== undefined;
        const tx = writing ? db.transaction('attempts', 'readwrite', { durability: 'strict' })
          : db.transaction('attempts', 'readonly');
        let result = unavailable();
        tx.onabort = () => resolve(unavailable());
        tx.onerror = () => resolve(unavailable());
        tx.oncomplete = () => resolve(result);
        // An unsupported browser must not silently downgrade durability.
        if (writing && tx.durability !== 'strict') { tx.abort(); return; }
        const store = tx.objectStore('attempts');
        const request = store.get(key);
        request.onsuccess = () => {
          try {
            const existing = decode(scope, request.result);
            if (!writing) { result = existing; return; }
            if (existing.state !== 'missing') {
              result = existing.state === 'pending' ? { state: 'conflict' } : unavailable();
              return;
            }
            // Atomic read and add in ONE write transaction. Only oncomplete
            // may report success. Never replace an unresolved record here.
            store.add({ schema: 1, state: 'pending', attempt: canonicalAttempt(scope, attempt) }, key);
            result = { state: 'stored' };
          } catch { tx.abort(); }
        };
      });
    } catch { return unavailable(); }
    finally { db?.close(); }
  }
  return Object.freeze({ read: scope => run(scope), reserve: (scope, attempt) => {
    if (!canonicalAttempt(scope, attempt)) return Promise.resolve(unavailable());
    return run(scope, attempt);
  } });
}
