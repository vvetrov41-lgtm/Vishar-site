// Offline contract only. Input comes from a trusted recovery worker, not a browser.
// Enumeration is necessary, but never sufficient, for an inbox commit receipt.
const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{4,255}$/u.test(v);
const token = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && v.trim() === v;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MAX_TRACKED_CURSORS = 500;
const incomplete = (reason) => ({ status: 'incomplete', reason });

export function assessPage(input) {
  if (!object(input)) return incomplete('invalid_shape');
  const { listing, observations, budgetExhausted, limit = 20 } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) return incomplete('invalid_limit');
  if (budgetExhausted !== false) return incomplete('budget_unknown_or_exhausted');
  if (!object(listing) || !Array.isArray(observations)) return incomplete('invalid_shape');
  const next = listing.nextPageToken;
  if (next !== undefined && !token(next)) return incomplete('invalid_cursor');
  // Gmail may omit messages on an empty result. Require explicit zero evidence;
  // the adapter must still prove the actual recovery window separately.
  const messages = listing.messages === undefined && listing.resultSizeEstimate === 0 && next === undefined
    ? [] : listing.messages;
  if (!Array.isArray(messages)) return incomplete('invalid_listing');
  if (messages.length > limit) return incomplete('page_over_limit');
  if (!messages.length && next === undefined && listing.resultSizeEstimate !== undefined
      && listing.resultSizeEstimate !== 0) return incomplete('ambiguous_empty_listing');
  const ids = Array.from(messages, (m) => m?.id);
  if (!ids.every(validId) || new Set(ids).size !== ids.length) return incomplete('invalid_or_duplicate_id');
  if (observations.length !== ids.length) return incomplete('unresolved_metadata');
  const remaining = new Set(ids);
  for (const o of observations) {
    if (!object(o) || !remaining.delete(o.requestedId) || o.returnedId !== o.requestedId
        || o.readOk !== true || !['included', 'verified_excluded'].includes(o.disposition)) {
      return incomplete('unresolved_metadata');
    }
  }
  return next === undefined ? { status: 'enumerated' } : { status: 'more_pages', nextCursor: next };
}

// Cursor advancement is a pure proposal. The caller must durably commit the
// page evidence/checkpoint together before using nextState; retries use the old state.
export function advancePage(state, page) {
  if (!object(state) || !object(page) || !token(state.binding) || !token(state.window)
      || state.binding !== page.binding || state.window !== page.window
      || (state.cursor !== null && !token(state.cursor)) || page.cursor !== state.cursor
      || !Array.isArray(state.seenCursors) || !Array.from(state.seenCursors).every(token)
      || new Set(state.seenCursors).size !== state.seenCursors.length
      || (state.cursor === null ? state.seenCursors.length !== 0 : state.seenCursors.at(-1) !== state.cursor)) {
    return incomplete('scope_or_checkpoint_mismatch');
  }
  if (state.seenCursors.length > MAX_TRACKED_CURSORS) return incomplete('cursor_limit');
  const result = assessPage(page);
  if (result.status !== 'more_pages') return result;
  if (state.seenCursors.includes(result.nextCursor)) return incomplete('cursor_cycle');
  if (state.seenCursors.length >= MAX_TRACKED_CURSORS) return incomplete('cursor_limit');
  return { status: 'more_pages', nextState: {
    binding: state.binding, window: state.window, cursor: result.nextCursor,
    seenCursors: [...state.seenCursors, result.nextCursor],
  } };
}
