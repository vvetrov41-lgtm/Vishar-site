import { CalendarConnectorError, decryptTokenRecord, refreshGoogleAccessToken } from './google-calendar.js';
import { validateGoogleAccount } from './calendar-oauth-security.js';
import { validateGoogleContactsTokenScope } from './google-contacts.js';
import { googleContactsCredentialKey, createContactsConnectionBackend } from './google-contacts-connection.js';

const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CONTACTS_PROBE_URL = 'https://people.googleapis.com/v1/people/me/connections?personFields=metadata&pageSize=1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizedAccount(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
function requireBinding(binding, expected) {
  if (!binding || binding.artistId !== expected.artistId
    || binding.integrationKey !== expected.integrationKey
    || normalizedAccount(binding.accountEmail) !== normalizedAccount(expected.accountEmail)
    || binding.generation !== expected.generation
    || !validTimestamp(binding.bindingUpdatedAt)
    || !validTimestamp(binding.observedAt)
    || Date.parse(binding.observedAt) < Date.parse(binding.bindingUpdatedAt)
    || binding.enabled !== true) {
    throw new CalendarConnectorError('google_contacts_recovery_binding_changed');
  }
  return binding;
}

async function readJson(response, failure) {
  if (!response.ok) {
    if (response.status === 401) throw new CalendarConnectorError('calendar_oauth_expired');
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      throw new CalendarConnectorError('google_contacts_provider_unavailable');
    }
    throw new CalendarConnectorError(failure);
  }
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CalendarConnectorError(failure);
  }
  return payload;
}

// Candidate trusted OAuth adapter. Neither callback nor scheduler calls this
// until the durable generation and recovery receipt RPCs have been installed.
// readBinding/recover must be service-only database adapters, never browser
// inputs. A new OAuth generation is persisted in the encrypted KV record and
// in the authoritative binding; timestamp alone does not prove generation.
export async function recoverVerifiedGoogleContacts({
  env, expected, readBinding, recover, fetchImpl = fetch,
}) {
  if (!expected || !UUID.test(expected.artistId || '') || !UUID.test(expected.generation || '')
    || !/^google_calendar_[a-z][a-z0-9-]{1,62}$/.test(expected.integrationKey || '')
    || !/^[^\s@]+@[^\s@]+$/.test(normalizedAccount(expected.accountEmail))
    || !env?.CALENDAR_OAUTH_TOKENS || !env?.CALENDAR_TOKEN_ENCRYPTION_KEY
    || typeof readBinding !== 'function' || typeof recover !== 'function') {
    throw new CalendarConnectorError('google_contacts_recovery_binding_changed');
  }
  const before = requireBinding(await readBinding(expected), expected);
  const key = googleContactsCredentialKey(expected.artistId, expected.generation);
  const raw = await env.CALENDAR_OAUTH_TOKENS.get(key);
  if (!raw) throw new CalendarConnectorError('calendar_not_configured');
  const credential = validateGoogleContactsTokenScope(
    await decryptTokenRecord(raw, env.CALENDAR_TOKEN_ENCRYPTION_KEY),
  );
  if (credential.oauthGeneration !== expected.generation
    || normalizedAccount(credential.accountEmail) !== normalizedAccount(expected.accountEmail)) {
    throw new CalendarConnectorError('google_contacts_recovery_binding_changed');
  }

  // Never follow redirects with credentials and bound each provider request.
  const boundedFetch = async (url, options = {}) => {
    const response = await fetchImpl(url, {
      ...options, redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new CalendarConnectorError('google_contacts_provider_unavailable');
    }
    return response;
  };
  let accessToken;
  try {
    accessToken = await refreshGoogleAccessToken(env, credential.refreshToken, boundedFetch);
  } catch (error) {
    if (error instanceof CalendarConnectorError) throw error;
    throw new CalendarConnectorError('google_contacts_provider_unavailable');
  }
  const headers = { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' };
  async function probe(url, failure) {
    let response;
    try {
      response = await boundedFetch(url, { headers });
    } catch {
      throw new CalendarConnectorError('google_contacts_provider_unavailable');
    }
    return readJson(response, failure);
  }
  const user = await probe(USERINFO_URL, 'google_account_mismatch');
  try {
    validateGoogleAccount(true, user, expected.accountEmail);
  } catch {
    throw new CalendarConnectorError('google_account_mismatch');
  }
  const contacts = await probe(CONTACTS_PROBE_URL, 'google_contacts_recovery_probe_failed');
  // A bare HTTP 200 or error-shaped JSON cannot authorize a recovery. Require
  // positive response structure; an explicitly empty address book is valid.
  if ('error' in contacts
    || ('connections' in contacts && !Array.isArray(contacts.connections))
    || ('totalPeople' in contacts && (!Number.isInteger(contacts.totalPeople) || contacts.totalPeople < 0))
    || (!Array.isArray(contacts.connections) && !Number.isInteger(contacts.totalPeople))) {
    throw new CalendarConnectorError('google_contacts_recovery_probe_failed');
  }

  // Detect a rotated KV envelope or binding during the read-only provider
  // probes. A provider success is not proof of the still-current binding.
  const latest = await env.CALENDAR_OAUTH_TOKENS.get(key);
  if (typeof raw !== 'string' || latest !== raw) {
    throw new CalendarConnectorError('google_contacts_recovery_binding_changed');
  }
  const after = requireBinding(await readBinding(expected), expected);
  if (after.bindingUpdatedAt !== before.bindingUpdatedAt
    || Date.parse(after.observedAt) < Date.parse(before.observedAt)) {
    throw new CalendarConnectorError('google_contacts_recovery_binding_changed');
  }

  // Only sanitized binding proof crosses the RPC. The implementation must
  // atomically recheck generation/account and consume the receipt. Never pass
  // provider payloads, contact data, access or refresh credentials to SQL.
  return recover({
    artistId: expected.artistId, integrationKey: expected.integrationKey,
    accountEmail: normalizedAccount(expected.accountEmail), generation: expected.generation,
    bindingUpdatedAt: after.bindingUpdatedAt, verifiedAt: after.observedAt,
  });
}

function recoveryFailureCategory(error) {
  const code=error?.code;
  if(['calendar_oauth_expired','google_contacts_scope_missing','google_account_mismatch'].includes(code)) return 'authorization';
  if(['google_contacts_provider_unavailable','calendar_provider_unavailable','calendar_not_configured'].includes(code)) return 'temporary';
  if(code==='google_contacts_recovery_binding_changed') return 'binding';
  if(['google_contacts_recovery_probe_failed','calendar_provider_rejected'].includes(code)) return 'provider';
  return 'internal';
}

// Use the existing Calendar cron, not a separate timer or a public endpoint.
// No POST to People; only fresh provider proof and a generation-scoped receipt.
export async function drainGoogleContactsRecoveryChecks(env,{fetchImpl=fetch,limit=2}={}) {
  const result={claimed:0,verified:0,failed:0,stale:0,unrecorded:0};
  if(env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED!=='true') return result;
  const backend=createContactsConnectionBackend(env,fetchImpl);
  const rows=await backend.claimRecoveryChecks(limit);
  result.claimed=rows.length;
  // At most four attempts per invocation; parallel bounded reads prevent
  // later rows consuming their entire retry interval while awaiting earlier I/O.
  await Promise.all(rows.map(async row=>{
    try{
      await recoverVerifiedGoogleContacts({env,expected:row,
        readBinding:backend.readBinding,recover:backend.recover,fetchImpl});
      result.verified++;
    }catch(error){
      try{
        const changed=await backend.recordRecoveryFailure(row,recoveryFailureCategory(error));
        if(changed) result.failed++;
        else result.stale++;
      }catch{
        result.unrecorded++;
      }
    }
  }));
  return result;
}
