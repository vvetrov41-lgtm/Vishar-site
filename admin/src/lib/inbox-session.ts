// What the Messages list remembers while the operator opens a conversation.
//
// Opening a row unmounts the list. Coming back should land on the same row,
// with the same filters and search, without a spinner: the filters and search
// live in the URL, the last loaded page lives here in memory, and the scroll
// offset lives in sessionStorage so a reload of the tab keeps it too.
//
// The cache is per signed-in tab and per scope key (artist + channel + view).
// It holds only what the list already rendered and is refreshed in the
// background on every return, so it never becomes a second source of truth.

const SCROLL_KEY = 'vishar.inbox.scroll.v1';
const MAX_AGE_MS = 10 * 60 * 1000;

interface CacheEntry<T> {
  value: T;
  storedAt: number;
}

const memory = new Map<string, CacheEntry<unknown>>();

export function readInboxCache<T>(key: string, now = Date.now()): T | null {
  const entry = memory.get(key);
  if (!entry) return null;
  if (now - entry.storedAt > MAX_AGE_MS) {
    memory.delete(key);
    return null;
  }
  return entry.value as T;
}

export function writeInboxCache<T>(key: string, value: T, now = Date.now()): void {
  memory.set(key, { value, storedAt: now });
  // A handful of scopes at most; drop the oldest beyond that.
  if (memory.size > 12) {
    const oldest = [...memory.entries()].sort((a, b) => a[1].storedAt - b[1].storedAt)[0];
    if (oldest) memory.delete(oldest[0]);
  }
}

/** Sign-out and tests clear everything; nothing here may outlive a session. */
export function clearInboxCache(): void {
  memory.clear();
  try { sessionStorage.removeItem(SCROLL_KEY); } catch { /* storage unavailable */ }
}

interface ScrollMemory {
  key: string;
  y: number;
  /** Rows that were loaded, so "load more" pages are restored before scrolling. */
  pages: number;
}

export function rememberInboxScroll(key: string, y: number, pages: number): void {
  try {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ key, y: Math.max(0, Math.round(y)), pages }));
  } catch { /* private mode or storage disabled: restoring is best effort */ }
}

export function recallInboxScroll(key: string): ScrollMemory | null {
  try {
    const raw = sessionStorage.getItem(SCROLL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScrollMemory>;
    if (parsed.key !== key || typeof parsed.y !== 'number' || !Number.isFinite(parsed.y)) return null;
    return { key, y: parsed.y, pages: typeof parsed.pages === 'number' && parsed.pages > 0 ? Math.min(parsed.pages, 10) : 1 };
  } catch {
    return null;
  }
}
