// Which provider account a message was seen on or sent from, as a
// domain-separated SHA256 of the phone_number_id or professional account id.
// It goes to the database and nowhere else: never log it or hand it to a model.
const ACCOUNT_ID = /^[0-9]{5,40}$/;

export async function providerAccountFingerprint(channel, accountId) {
  if (!['whatsapp', 'instagram'].includes(channel) || !ACCOUNT_ID.test(accountId ?? '')) return null;
  // Provenance never decides whether a message is stored or sent.
  try {
    const digest = await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(`vishar-provider-account:v1:${channel}:${accountId}`));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

// Only PostgREST saying the named wrapper does not exist (404 PGRST202) means
// nothing ran, so the old RPC is called once. Any other answer, another 404
// included, may follow a write and is never replayed.
export async function rpcWithAccount(supabase, accountRpc, legacyRpc, args, accountFingerprint, extra = {}) {
  if (!accountFingerprint) return supabase.rpc(legacyRpc, args);
  try {
    return await supabase.rpc(accountRpc, { ...args, ...extra, p_account_fingerprint: accountFingerprint });
  } catch (error) {
    if (error?.status !== 404 || (error.supabaseCode ?? error.pgcode) !== 'PGRST202') throw error;
    return supabase.rpc(legacyRpc, args);
  }
}
