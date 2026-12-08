import { advancePage } from './coverage.mjs';

// Offline trusted-server port. The window resolver and finalizer are injected
// only by the fixture's server; never expose this to a browser. Page staging is
// in memory here, not a durable production checkpoint.
const sameScope = (a, b) => !!a && !!b && ['artist', 'integration', 'binding', 'window'].every(k => a[k] === b[k]);
const incomplete = reason => ({ status: 'incomplete', reason });

export function createRecoveryHandoff({ scope, readCurrentScope, readReconciledWindow, finalize }) {
  if (!scope || !['artist', 'integration', 'binding', 'window'].every(k => typeof scope[k] === 'string' && scope[k].length)) {
    throw new TypeError('invalid recovery scope');
  }
  const target = Object.freeze({ artist: scope.artist, integration: scope.integration, binding: scope.binding, window: scope.window });
  let state = { binding: target.binding, window: target.window, cursor: null, seenCursors: [] };
  let enumerated = false;
  const observations = new Map();

  function acceptPage(page) {
    if (enumerated) return incomplete('already_enumerated');
    if (!sameScope(page, target)) return incomplete('scope_mismatch');
    const result = advancePage(state, page);
    if (result.status === 'incomplete') return result;
    if (observations.size + page.observations.length > 500 || page.observations.some(o => observations.has(o.requestedId))) {
      return incomplete('unresolved_or_overbound_window');
    }
    for (const o of page.observations) observations.set(o.requestedId, o.disposition);
    if (result.status === 'more_pages') state = result.nextState;
    else enumerated = true;
    return { status: result.status };
  }

  async function commit() {
    if (!enumerated) return incomplete('enumeration_pending');
    if (!sameScope(await readCurrentScope(), target)) return incomplete('scope_changed');
    // This is separate trusted reconciliation evidence for the whole window,
    // not the page result or a caller-supplied scanComplete bit.
    const proof = await readReconciledWindow(target);
    if (!sameScope(proof, target) || !Array.isArray(proof.receipts) || proof.receipts.length !== observations.size) {
      return incomplete('reconciliation_pending');
    }
    const remaining = new Map(observations);
    const rows = [];
    const clients = new Set();
    for (const receipt of proof.receipts) {
      if (!receipt || !remaining.has(receipt.id) || remaining.get(receipt.id) !== receipt.disposition) return incomplete('reconciliation_mismatch');
      remaining.delete(receipt.id);
      if (receipt.disposition === 'verified_excluded') {
        if (receipt.row !== undefined) return incomplete('reconciliation_mismatch');
        continue;
      }
      const row = receipt.row;
      if (!row || typeof row.client_id !== 'string' || !row.client_id || clients.has(row.client_id)
          || typeof row.last_message_at !== 'string' || !Number.isFinite(Date.parse(row.last_message_at))
          || !['inbound', 'outbound'].includes(row.direction)) return incomplete('reconciliation_mismatch');
      clients.add(row.client_id);
      rows.push({ client_id: row.client_id, last_message_at: row.last_message_at, direction: row.direction });
    }
    if (remaining.size || !sameScope(await readCurrentScope(), target)) return incomplete('scope_or_reconciliation_changed');
    // The SQL finalizer still fences races and atomically commits the receipt
    // with the rows. Do not cache success here: an outer transaction may roll back.
    return { status: await finalize({ scope: target, scanComplete: true, rows }) === true ? 'finalizer_accepted' : 'rejected' };
  }

  return Object.freeze({ acceptPage, commit });
}
