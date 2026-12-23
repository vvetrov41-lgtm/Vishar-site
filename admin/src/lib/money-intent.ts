// A money record whose answer has not arrived, remembered across a reload.
//
// Only the random idempotency key is stored, under who asked, on which invoice,
// payment request or session, for which operation. A deposit payment also keeps the time
// it was first sent, which the database compares on a retry. No amount, reason
// or client detail: what was written is read back from the server by that key.

import { ApiError } from './api';

export type MoneyKind = 'payment' | 'credit' | 'deposit' | 'receipt-deposit' | 'receipt-session_balance';

// What this tab has sent and not yet resolved. Storage is shared with other
// tabs, and one of them reading the record back removes the entry while our own
// retry may still be out, so the tab's copy wins over storage.
const held = new Map<string, string>();
// Keys sent more than once: a refusal of one send says nothing about the others.
const resent = new Set<string>();

/** What a reload of the tab does to it; storage survives. */
export function forgetMoneyIntentMemory(): void {
  held.clear();
  resent.clear();
}

export function moneyIntentSlot(userId: string, artistId: string, subjectId: string, kind: MoneyKind): string {
  return `vishar-crm:money-intent:${userId}:${artistId}:${subjectId}:${kind}`;
}

export function readMoneyIntent(slot: string): string | null {
  const own = held.get(slot);
  if (own) return own;
  try {
    return window.localStorage.getItem(slot);
  } catch {
    return null;
  }
}

/** The key for the next send, stored before the request leaves the tab. */
export function sendMoneyIntent(slot: string, fresh: () => string = () => crypto.randomUUID()): string {
  const unresolved = readMoneyIntent(slot);
  if (unresolved) resent.add(unresolved);
  const key = unresolved ?? fresh();
  held.set(slot, key);
  try {
    // Another tab's unanswered key stays where its reload will find it.
    const stored = window.localStorage.getItem(slot);
    if (!stored || stored === key) window.localStorage.setItem(slot, key);
  } catch { /* held for as long as the tab lives */ }
  return key;
}

export function wasSentOnce(key: string): boolean {
  return !resent.has(key);
}

/** For a confirmed outcome only. Removes the key only where it still matches. */
export function clearMoneyIntent(slot: string, key: string): void {
  if (held.get(slot) === key) held.delete(slot);
  try {
    if (window.localStorage.getItem(slot) === key) window.localStorage.removeItem(slot);
  } catch { /* nothing stored */ }
}

/** An SQL refusal rolled the transaction back. A dropped connection says nothing. */
export function refusedByDatabase(cause: unknown): boolean {
  if (!(cause instanceof ApiError) || !cause.cause || typeof cause.cause !== 'object') return false;
  const { code } = cause.cause as { code?: unknown };
  return typeof code === 'string' && /^(22|23|42|P0)/.test(code);
}
