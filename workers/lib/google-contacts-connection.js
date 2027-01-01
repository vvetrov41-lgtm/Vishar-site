import { CalendarConnectorError, decryptTokenRecord, encryptTokenRecord, loadArtistTokenRecord, validateCalendarRoute, validateCalendarTokenRecord } from './google-calendar.js';
import { validateGoogleContactsTokenScope } from './google-contacts.js';
import { readSupabaseConfig } from './supabase.js';
import { OAuthSecurityError } from './calendar-oauth-security.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const changed = () => new CalendarConnectorError('google_contacts_recovery_binding_changed');
const account = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const SHA256 = /^[a-f0-9]{64}$/;
async function envelopeDigest(value) {
  if(typeof value!=='string'||value.length===0||value.length>65536)throw changed();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

export function googleContactsCredentialKey(artistId, generation) {
  if (!UUID.test(artistId || '') || !UUID.test(generation || '')) throw changed();
  return 'artist:' + artistId + ':contacts:' + generation;
}

// Fixed endpoints, reused validated backend configuration, bounded request,
// no redirect or automatic mutation retry. All arguments originate server-side.
export function createContactsConnectionBackend(env, fetchImpl = fetch) {
  const {url,authHeaders}=readSupabaseConfig(env);
  async function call(name, body) {
    try {
      const response=await fetchImpl(url+'/rest/v1/rpc/'+name,{
        method:'POST',headers:{...authHeaders,'Content-Type':'application/json',Accept:'application/json'},
        redirect:'manual',signal:AbortSignal.timeout(15000),body:JSON.stringify(body),
      });
      if(!response.ok) throw changed();
      return await response.json();
    } catch { throw changed(); }
  }
  const identity=expected=>({
    p_artist_id:expected.artistId,p_integration_key:expected.integrationKey,
  });
  return {
    async inspect(expected) {
      const result=await call('inspect_google_contacts_oauth_connection',identity(expected));
      if (!result || result.artistId!==expected.artistId || result.integrationKey!==expected.integrationKey
        || (result.integrationId!==null && !UUID.test(result.integrationId || ''))
        || (result.generation!==null && !UUID.test(result.generation || ''))
        || (result.bindingUpdatedAt!==null && !timestamp(result.bindingUpdatedAt))
        || (result.integrationId===null && (result.generation!==null || result.bindingUpdatedAt!==null))
        || (result.integrationId!==null && !timestamp(result.bindingUpdatedAt))
        || (result.accountEmail!==null && typeof result.accountEmail!=='string')) throw changed();
      return result;
    },
    async reserveCredential(expected,before,envelopeSha256) {
      if(!SHA256.test(envelopeSha256||''))throw changed();
      const result=await call('reserve_google_contacts_credential',{
        ...identity(expected),p_account_label:expected.accountEmail,p_generation:expected.generation,
        p_expected_integration_id:before.integrationId,p_expected_binding_updated_at:before.bindingUpdatedAt,
        p_expected_previous_generation:before.generation,p_envelope_sha256:envelopeSha256,
      });
      if(!result || result.state!=='reserved' || result.artistId!==expected.artistId
        || result.generation!==expected.generation) throw changed();
    },
    async recordCredentialWritten(expected) {
      const result=await call('record_google_contacts_credential_written',{
        p_artist_id:expected.artistId,p_generation:expected.generation,
      });
      if(result!==true) throw changed();
    },
    async claimReservedCredentials(limit=2) {
      if(!Number.isSafeInteger(limit)||limit<1||limit>4)throw changed();
      const rows=await call('claim_reserved_google_contacts_credentials',{p_limit:limit});
      if(!Array.isArray(rows)||rows.length>limit||rows.some(row=>!row||Object.keys(row).sort().join(',')!=='artistId,envelopeSha256,generation'
        ||!UUID.test(row.artistId||'')||!UUID.test(row.generation||'')||!SHA256.test(row.envelopeSha256||''))
        ||new Set(rows.map(row=>row.generation)).size!==rows.length)throw changed();
      return rows;
    },
    async recordObservedCredential(row,observedSha256) {
      if(!SHA256.test(observedSha256||'')||observedSha256!==row.envelopeSha256)throw changed();
      const result=await call('record_observed_google_contacts_credential',{p_artist_id:row.artistId,p_generation:row.generation,p_envelope_sha256:observedSha256});
      if(typeof result!=='boolean')throw changed();
      return result;
    },
    async connect(expected,before) {
      return call('finalize_google_contacts_credential',{
        ...identity(expected),p_account_label:expected.accountEmail,p_generation:expected.generation,
        p_expected_integration_id:before.integrationId,p_expected_binding_updated_at:before.bindingUpdatedAt,
        p_expected_previous_generation:before.generation,
      });
    },
    async disconnect(expected,before) {
      if (!UUID.test(before.integrationId || '') || !UUID.test(before.generation || '')
        || !timestamp(before.bindingUpdatedAt)) throw changed();
      const result=await call('disconnect_google_contacts_oauth_generation',{
        ...identity(expected),p_expected_integration_id:before.integrationId,
        p_expected_binding_updated_at:before.bindingUpdatedAt,p_expected_generation:before.generation,
      });
      if(!result || result.disconnected!==true || result.artistId!==expected.artistId
        || result.integrationKey!==expected.integrationKey || result.integrationId!==before.integrationId
        || result.generation!==before.generation) throw changed();
      return result;
    },
    async readBinding(expected) {
      const result=await call('read_google_contacts_oauth_binding',{
        ...identity(expected),p_account_label:expected.accountEmail,p_generation:expected.generation,
      });
      if(!result || result.enabled!==true || result.artistId!==expected.artistId
        || result.integrationKey!==expected.integrationKey || result.generation!==expected.generation
        || account(result.accountEmail)!==account(expected.accountEmail)
        || !timestamp(result.bindingUpdatedAt) || !timestamp(result.observedAt)) throw changed();
      return result;
    },
    async claimRetiredCredentials(limit=2, staged=false) {
      if(!Number.isSafeInteger(limit)||limit<1||limit>4) throw changed();
      const rows=await call(staged?'claim_abandoned_google_contacts_credentials':'claim_retired_google_contacts_credentials',{p_limit:limit});
      if(!Array.isArray(rows)||rows.length>limit||rows.some(row=>!row
        ||typeof row.artistId!=='string'||typeof row.generation!=='string'
        ||!UUID.test(row.artistId)||!UUID.test(row.generation)
        ||Object.keys(row).length!==2)
        ||new Set(rows.map(row=>row.generation)).size!==rows.length) throw changed();
      return rows;
    },
    async ackRetiredCredential(row, staged=false) {
      const result=await call(staged?'ack_abandoned_google_contacts_credential':'ack_retired_google_contacts_credential',{
        p_artist_id:row.artistId,p_generation:row.generation,
      });
      if(typeof result!=='boolean') throw changed();
      return result;
    },
    async claimRecoveryChecks(limit=2) {
      if(!Number.isSafeInteger(limit)||limit<1||limit>4) throw changed();
      const result=await call('claim_google_contacts_recovery_checks',{p_limit:limit});
      if(!Array.isArray(result)||result.length>limit||result.some(row=>!row
        ||!UUID.test(row.artistId||'')||!UUID.test(row.generation||'')||!UUID.test(row.attemptId||'')
        ||!Number.isSafeInteger(row.attemptCount)||row.attemptCount<1||row.attemptCount>8
        ||!/^google_calendar_[a-z][a-z0-9-]{1,62}$/.test(row.integrationKey||'')
        ||!/^\S+@\S+$/.test(account(row.accountEmail)))) throw changed();
      if(new Set(result.map(row=>row.generation)).size!==result.length) throw changed();
      return result;
    },
    async recordRecoveryFailure(row,error) {
      const result=await call('record_google_contacts_recovery_check_failure',{
        p_generation:row.generation,p_attempt_id:row.attemptId,p_error:error,
      });
      if(typeof result!=='boolean') throw changed();
      return result;
    },
    async recover(proof) {
      const result=await call('recover_google_contacts_after_oauth',{
        ...identity(proof),p_account_label:proof.accountEmail,p_generation:proof.generation,
        p_binding_updated_at:proof.bindingUpdatedAt,p_verified_at:proof.verifiedAt,
      });
      if(!Number.isSafeInteger(result)||result<0) throw changed();
      return result;
    },
  };
}

// Bind consent to the server-observed generation at the authenticated start,
// not to a fresh snapshot acquired by a potentially delayed callback.
// Store no provider email or credential in this additional state.
const consentBindingFields = ['artistId','integrationKey','integrationId','bindingUpdatedAt','generation'];

function consentBinding(snapshot) {
  return Object.fromEntries(consentBindingFields.map(field => [field,snapshot[field]]));
}

export async function captureContactsConsentBinding(env, identity, fetchImpl = fetch) {
  if (env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED !== 'true') return {};
  const snapshot = await createContactsConnectionBackend(env,fetchImpl).inspect(identity);
  return {contactsBinding:consentBinding(snapshot)};
}

export async function verifyContactsConsentBinding(backend, identity, stored, errorCode='oauth_state_invalid_or_expired') {
  const invalid = () => new OAuthSecurityError(errorCode,409);
  const hasBinding = Object.hasOwn(stored,'contactsBinding');
  // In-flight consent cannot silently cross a feature-mode transition.
  if (!backend) {
    if (hasBinding) throw invalid();
    return null;
  }
  const original = stored.contactsBinding;
  if (!hasBinding || !original || typeof original !== 'object'
    || original.artistId !== identity.artistId || original.integrationKey !== identity.integrationKey
    || !consentBindingFields.every(field=>Object.hasOwn(original,field))) throw invalid();
  const current = await backend.inspect(identity);
  if (!consentBindingFields.every(field=>original[field]===current[field])) throw invalid();
  // Preserve the same verified version for the existing transactional CAS.
  return current;
}

export async function prepareVersionedContactsCredential(env,expected,record) {
  googleContactsCredentialKey(expected.artistId,expected.generation);
  const envelope=await encryptTokenRecord({...record,oauthGeneration:expected.generation},env.CALENDAR_TOKEN_ENCRYPTION_KEY);
  return {envelope,envelopeSha256:await envelopeDigest(envelope)};
}
export async function writePreparedContactsCredential(env,expected,prepared) {
  if(!prepared||await envelopeDigest(prepared.envelope)!==prepared.envelopeSha256)throw changed();
  await env.CALENDAR_OAUTH_TOKENS.put(googleContactsCredentialKey(expected.artistId,expected.generation),prepared.envelope);
}

export async function storeVersionedContactsCredential(env,expected,record) {
  const key=googleContactsCredentialKey(expected.artistId,expected.generation);
  const envelope=await encryptTokenRecord({...record,oauthGeneration:expected.generation},
    env.CALENDAR_TOKEN_ENCRYPTION_KEY);
  await env.CALENDAR_OAUTH_TOKENS.put(key,envelope);
  return envelope;
}

// No read of the mutable Calendar token for fenced Contacts. A delayed
// callback can only write its own immutable generation key.
export async function loadVersionedContactsCredential(env,expected) {
  const raw=await env.CALENDAR_OAUTH_TOKENS.get(googleContactsCredentialKey(expected.artistId,expected.generation));
  if(!raw) throw changed();
  const record=validateGoogleContactsTokenScope(await decryptTokenRecord(raw,env.CALENDAR_TOKEN_ENCRYPTION_KEY));
  if(record.oauthGeneration!==expected.generation || account(record.accountEmail)!==account(expected.accountEmail)) {
    throw changed();
  }
  return record;
}


// Both Calendar drains must agree with Contacts on credential authority.
// A legacy projection is never evidence of the current OAuth generation.
// This is a read-side guard, not a transaction spanning provider side effects.
export async function loadCalendarConnectionCredential(env, job, route, fetchImpl = fetch) {
  if (env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED !== 'true') {
    return { credential: await loadArtistTokenRecord(env, job, route), verifyAfterRefresh: null };
  }
  const {artist}=validateCalendarRoute(route,job);
  const backend=createContactsConnectionBackend(env,fetchImpl);
  const identity={artistId:job.artist_id,integrationKey:route.integration_key};
  const snapshot=await backend.inspect(identity);
  if(!snapshot.generation || account(snapshot.accountEmail)!==artist.expectedEmail) throw changed();
  const expected={...identity,generation:snapshot.generation,accountEmail:artist.expectedEmail};
  const before=await backend.readBinding(expected);
  if(before.bindingUpdatedAt!==snapshot.bindingUpdatedAt) throw changed();
  const credential=await loadVersionedContactsCredential(env,expected);
  if(typeof credential.scope!=='string') throw changed();
  const validated=validateCalendarTokenRecord(credential,artist);
  const after=await backend.readBinding(expected);
  if(after.bindingUpdatedAt!==before.bindingUpdatedAt) throw changed();
  // Refresh can race a reconnect or a Calendar destination change.
  // Compare the original binding, never adopt a newer one for this job.
  async function verifyAfterRefresh(currentRoute) {
    const current = validateCalendarRoute(currentRoute, job).artist;
    if (Object.keys(artist).some(key => artist[key] !== current[key])) throw changed();
    const binding = await backend.readBinding(expected);
    if (binding.bindingUpdatedAt !== before.bindingUpdatedAt) throw changed();
  }
  return { credential: validated, verifyAfterRefresh };
}


// Only positive terminal-generation receipts from the database can select a
// key. No KV listing, mutable-key deletion, credential read or Google revoke.
// A lost delete/ack is retried by the bounded database admission schedule.
export async function drainRetiredContactsCredentials(env,{fetchImpl=fetch,limit=2,staged=false}={}) {
  const result={claimed:0,deleted:0,failed:0,unrecorded:0};
  if(env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED!=='true') return result;
  if(typeof env.CALENDAR_OAUTH_TOKENS?.delete!=='function') throw changed();
  const backend=createContactsConnectionBackend(env,fetchImpl);
  const rows=await backend.claimRetiredCredentials(limit,staged);
  result.claimed=rows.length;
  for(const row of rows) {
    try {
      await env.CALENDAR_OAUTH_TOKENS.delete(googleContactsCredentialKey(row.artistId,row.generation));
    } catch {
      result.failed++;
      continue;
    }
    try {
      if(await backend.ackRetiredCredential(row,staged)) result.deleted++;
      else result.unrecorded++;
    } catch {
      result.unrecorded++;
    }
  }
  return result;
}

// Dormant reconciliation seam. Exact ciphertext digest is reserved before the
// one original put. A positive matching read proves only key presence, never
// authorizes a fresh connection, finalization, delete, legacy write or revoke.
// Missing/stale reads, wrong digest or errors leave the reservation fenced.
export async function reconcileReservedContactsCredentials(env,{fetchImpl=fetch,limit=2}={}) {
  const result={claimed:0,observed:0,unresolved:0};
  if(env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED!=='true')return result;
  const backend=createContactsConnectionBackend(env,fetchImpl);
  const rows=await backend.claimReservedCredentials(limit);
  result.claimed=rows.length;
  for(const row of rows){
    try {
      const ciphertext=await env.CALENDAR_OAUTH_TOKENS.get(googleContactsCredentialKey(row.artistId,row.generation));
      const observedSha256=await envelopeDigest(ciphertext);
      if(observedSha256!==row.envelopeSha256||!await backend.recordObservedCredential(row,observedSha256)){
        result.unresolved++;continue;
      }
      result.observed++;
    }catch{result.unresolved++;}
  }
  return result;
}
