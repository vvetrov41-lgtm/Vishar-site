// Offline candidate: no provider calls, credentials, database or CRM mutations.
// The caller must bind scope and current checkpoint using trusted server state.
const historyId = v => typeof v === 'string' && /^[1-9][0-9]{0,39}$/.test(v);
const providerId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{4,255}$/.test(v);
const pageToken = v => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\x00-\x20\x7f]/.test(v);
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = reason => ({state:'review_required',reason});

export function planHistoryPage(checkpoint, response) {
  if (!object(checkpoint) || !historyId(checkpoint.start) ||
      !(checkpoint.page === null || pageToken(checkpoint.page))) return fail('invalid_checkpoint');
  if (!object(response) || !historyId(response.historyId) ||
      BigInt(response.historyId) < BigInt(checkpoint.start)) return fail('invalid_history');
  const next = Object.hasOwn(response,'nextPageToken') ? response.nextPageToken : null;
  if (next !== null && !pageToken(next)) return fail('invalid_continuation');
  if (next !== null && next === checkpoint.page) return fail('continuation_repeated');
  const rows = Object.hasOwn(response,'history') ? response.history : [];
  if (!Array.isArray(rows) || rows.length > 500) return fail('invalid_history');
  let previous = BigInt(checkpoint.start);
  const ids = new Map();
  for (const row of rows) {
    if (!object(row) || !historyId(row.id) || BigInt(row.id) <= previous ||
        BigInt(row.id) > BigInt(response.historyId)) return fail('invalid_history_order');
    previous = BigInt(row.id);
    const added = Object.hasOwn(row,'messagesAdded') ? row.messagesAdded : [];
    if (!Array.isArray(added)) return fail('invalid_added');
    for (const event of added) {
      const msg = event?.message;
      if (!object(msg) || !providerId(msg.id) || !providerId(msg.threadId)) return fail('invalid_message');
      if (ids.has(msg.id) && ids.get(msg.id) !== msg.threadId) return fail('message_conflict');
      ids.set(msg.id,msg.threadId);
      if (ids.size > 2000) return fail('page_budget_exceeded');
    }
  }
  return {state:'commit_required', expected:{start:checkpoint.start,page:checkpoint.page},
    next:next === null ? {start:response.historyId,page:null} : {start:checkpoint.start,page:next},
    candidates:[...ids].map(([message_id,thread_id])=>({message_id,thread_id}))};
}

// A bounded single-page orchestrator. The store must atomically compare the
// checkpoint, persist candidates (deduped per trusted mailbox) and advance it.
// A failed response/commit is never interpreted as success. 404 needs explicit
// reconciliation; the cursor must not be reset to the current mailbox head.
export async function captureOnePage(checkpoint,{readPage,commitPage}) {
  let response;
  try { response = await readPage(checkpoint); }
  catch (error) { return fail(error?.status === 404 ? 'history_expired' : 'provider_unavailable'); }
  const plan = planHistoryPage(checkpoint,response);
  if (plan.state !== 'commit_required') return plan;
  try {
    const result = await commitPage(plan);
    if (result === 'continuation_held') return fail('continuation_held');
    if (result !== 'committed') return fail('commit_unconfirmed');
  } catch { return fail('commit_unconfirmed'); }
  return {state:'committed',more:plan.next.page !== null,candidate_count:plan.candidates.length};
}
