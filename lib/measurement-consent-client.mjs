import { validate, denied, allowedOrigin } from './measurement-consent.mjs';

// Dormant browser adapter. Callers must gate every optional event on refresh.
// No localStorage grant fallback and no SDK side effects.
export function createConsentClient({ origin, fetchImpl, storage, onChange = () => {} }) {
  if (!allowedOrigin(origin)) throw new TypeError('Unsupported origin');
  const url = 'https://vishartattoo.com/api/measurement-consent';
  let current = null;
  let generation = 0;
  // A failed write must not resurrect an older server grant in this document.
  let unconfirmedChoice = null;
  let locallyConfirmed = false;
  let pending = Promise.resolve();
  const marker = 'vishar-measurement-pending-v1';
  // Storage contains only a deny latch, never a grant or an identifier.
  function isBlocked() {
    try { return !storage || storage.getItem(marker) !== null; }
    catch { return true; }
  }
  function block() {
    try { storage?.setItem(marker, '1'); } catch {}
  }
  function unblock() {
    try { storage?.removeItem(marker); } catch {}
    return !isBlocked();
  }
  function publish(value) {
    current = value ? Object.freeze(value) : null;
    onChange(current);
    return current;
  }
  async function read() {
    const response = await fetchImpl(url, { credentials: 'include', cache: 'no-store', redirect: 'error' });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok === true ? validate(body.choice) : null;
  }
  function enqueue(task) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }
  function refresh() {
    const token = generation;
    return enqueue(async () => {
      if (token !== generation) return null;
      let value = null;
      try { value = await read(); } catch {}
      if (token !== generation) return null;
      if (unconfirmedChoice) {
        if (JSON.stringify(value) !== JSON.stringify(unconfirmedChoice)) return publish(null);
        unconfirmedChoice = null;
      }
      // A remote grant alone cannot enable a fresh document. This is deliberately
      // conservative until cross-origin withdrawal has a reliable transport.
      return publish(isBlocked() || !locallyConfirmed ? null : value);
    });
  }
  function save(value) {
    const choice = validate(value);
    if (!choice) throw new TypeError('Invalid consent');
    const token = ++generation;
    unconfirmedChoice = choice;
    locallyConfirmed = false;
    block();
    publish(null);
    return enqueue(async () => {
      if (token !== generation) return null;
      try {
        const response = await fetchImpl(url, {
          method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(choice),
        });
        if (!response.ok || (await response.json()).ok !== true) return null;
        const saved = await read();
        if (token !== generation) return null;
        if (JSON.stringify(saved) !== JSON.stringify(choice)) return publish(null);
        unconfirmedChoice = null;
        locallyConfirmed = unblock();
        return publish(locallyConfirmed ? saved : null);
      } catch { return null; }
    });
  }
  return Object.freeze({ refresh, save, revoke: () => save(denied()), getChoice: () => isBlocked() ? null : current });
}
