// Apex-only exclusive transaction adapter. No fallback to unlocked writes.
export function createConsentJournal({ storage, locks }) {
  const key = 'vishar-measurement-journal-v1';
  const lock = 'vishar-measurement-consent-v1';
  function pending() {
    try { return storage.getItem(key) !== 'clear'; } catch { return true; }
  }
  function set(value) {
    storage.setItem(key,value);
    if (storage.getItem(key)!==value) throw new Error('Journal write not confirmed');
  }
  return Object.freeze({
    pending,
    begin:()=>set('pending'),
    finish:()=>set('clear'),
    async exclusive(task) {
      if (!locks || typeof locks.request !== 'function') return null;
      try { return await locks.request(lock,{mode:'exclusive'},task); } catch { return null; }
    },
  });
}
