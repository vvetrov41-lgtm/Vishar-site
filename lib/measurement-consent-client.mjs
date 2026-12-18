import { validate, denied, allowedOrigin } from './measurement-consent.mjs';

// Dormant browser adapter. Callers must gate every optional event on refresh.
// No localStorage fallback and no SDK side effects.
export function createConsentClient({ origin, fetchImpl, onChange = () => {} }) {
  if (!allowedOrigin(origin)) throw new TypeError('Unsupported origin');
  const url = 'https://vishartattoo.com/api/measurement-consent';
  let current = null;
  let generation = 0;
  let pending = Promise.resolve();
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
      return token === generation ? publish(value) : null;
    });
  }
  function save(value) {
    const choice = validate(value);
    if (!choice) throw new TypeError('Invalid consent');
    const token = ++generation;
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
        return publish(JSON.stringify(saved) === JSON.stringify(choice) ? saved : null);
      } catch { return null; }
    });
  }
  return Object.freeze({ refresh, save, revoke: () => save(denied()), getChoice: () => current });
}
