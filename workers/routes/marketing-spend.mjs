import { createSupabaseClient } from '../lib/supabase.js';
import { MARKETING_SPEND_PATH, receiveMarketingSpend } from '../lib/marketing-spend-transport.mjs';

// Only the verified envelope reaches either of these two service RPCs.
// The caller cannot select an RPC or supply an artist identity.
export function isMarketingSpendPath(request) {
  try { return new URL(request.url).pathname === MARKETING_SPEND_PATH; }
  catch { return false; }
}

export function handleMarketingSpendRequest(request, env, { fetchImpl = fetch, now = Date.now } = {}) {
  let db;
  const rpc = (name, args) => {
    db ??= createSupabaseClient(env, fetchImpl);
    return db.rpc(name, args);
  };
  return receiveMarketingSpend(request, env, {
    now,
    resolveIdentity: account => rpc('service_marketing_spend_identity', { p_account_id: account }),
    store: snapshot => rpc('service_store_marketing_spend_snapshot', { p_snapshot: snapshot }),
  });
}
