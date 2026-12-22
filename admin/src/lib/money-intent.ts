// A money record whose answer has not arrived, remembered across a reload.
//
// Only the random idempotency key is stored, under who asked, on which invoice,
// for which operation. No amount, reason or client detail: what was written is
// read back from the server by that key.

export type MoneyKind = 'payment' | 'credit';

// Used when the browser refuses storage: the key then lasts as long as the tab.
const memory = new Map<string, string>();

export function moneyIntentSlot(userId: string, artistId: string, invoiceId: string, kind: MoneyKind): string {
  return `vishar-crm:money-intent:${userId}:${artistId}:${invoiceId}:${kind}`;
}

export function readMoneyIntent(slot: string): string | null {
  try {
    return window.localStorage.getItem(slot) ?? memory.get(slot) ?? null;
  } catch {
    return memory.get(slot) ?? null;
  }
}

export function writeMoneyIntent(slot: string, key: string): void {
  try {
    window.localStorage.setItem(slot, key);
  } catch {
    memory.set(slot, key);
  }
}

/** Removes the key only if it is still the one that was answered. */
export function clearMoneyIntent(slot: string, key: string): void {
  if (memory.get(slot) === key) memory.delete(slot);
  try {
    if (window.localStorage.getItem(slot) === key) window.localStorage.removeItem(slot);
  } catch { /* nothing stored */ }
}
