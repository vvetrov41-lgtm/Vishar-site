import { SupabaseError, createSupabaseClient } from './supabase.js';
import { contactsBoundedFetch, createGoogleContactsFence, executeFencedContact } from './google-contacts-fence.js';
import { createContactsConnectionBackend, loadVersionedContactsCredential } from './google-contacts-connection.js';
import {
  CalendarConnectorError,
  loadArtistTokenRecord,
  refreshGoogleAccessToken,
} from './google-calendar.js';
import {
  createGoogleContactsProvider,
  validateGoogleContactsRoute,
  validateGoogleContactsTokenScope,
} from './google-contacts.js';

const MAX_DRAIN_LIMIT = 20;
const DEFAULT_DRAIN_LIMIT = 10;
const DEFAULT_LEASE_SECONDS = 120;
// Admission budget, not a hard scheduler timeout. A job already in flight
// must settle through its existing durable fence even after admission closes.
const FENCED_DRAIN_ADMISSION_MS = 95_000;

function randomWorkerId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `google-contacts-${suffix}`;
}

function safeLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return DEFAULT_DRAIN_LIMIT;
  return Math.min(Math.max(parsed, 1), MAX_DRAIN_LIMIT);
}

function safeErrorCode(error) {
  const code = error instanceof CalendarConnectorError ? error.code : error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code)
    ? code
    : 'google_contacts_connector_error';
}

function firstRow(value) {
  return Array.isArray(value) ? value[0] : value;
}

function validateClaimedJob(job) {
  if (
    !job?.outbox_id
    || !job?.artist_id
    || !job?.client_id
    || !Number.isInteger(Number(job?.attempt_count))
    || !Number.isInteger(Number(job?.max_attempts))
  ) {
    throw new CalendarConnectorError('google_contact_job_invalid');
  }
  return {
    ...job,
    attempt_count: Number(job.attempt_count),
    max_attempts: Number(job.max_attempts),
  };
}

async function recordResult(supabase, job, workerId, result) {
  return supabase.rpc('record_google_contact_outbox_result', {
    p_outbox_id: job.outbox_id,
    p_worker_id: workerId,
    p_succeeded: result.succeeded,
    p_result_code: result.succeeded ? result.resultCode : null,
    p_error_code: result.succeeded ? null : result.errorCode,
  });
}

async function resolveGoogleContactsRoute(supabase, claimed) {
  try {
    return await supabase.rpc('resolve_outbox_route', {
      p_outbox_id: claimed.outbox_id,
    });
  } catch (error) {
    if (
      error instanceof SupabaseError
      && error.status >= 400
      && error.status < 500
      && error.status !== 401
      && error.status !== 403
      && error.status !== 429
    ) {
      throw new CalendarConnectorError('google_contacts_not_enabled');
    }
    throw error;
  }
}

async function providerForJob(job, route, env, fetchImpl, sleepImpl, cache) {
  validateGoogleContactsRoute(route, job);
  const existing = cache.get(job.artist_id);
  if (existing) return existing;

  const promise = (async () => {
    const tokenRecord = validateGoogleContactsTokenScope(
      await loadArtistTokenRecord(env, job, route),
    );
    const accessToken = await refreshGoogleAccessToken(
      env,
      tokenRecord.refreshToken,
      fetchImpl,
    );
    const provider = createGoogleContactsProvider({ accessToken, fetchImpl, sleepImpl });
    await provider.warmSearch();
    return {
      provider,
      seenPhones: new Set(),
      uncertainPhones: new Set(),
    };
  })();

  cache.set(job.artist_id, promise);
  return promise;
}

async function processJob(job, env, supabase, workerId, fetchImpl, sleepImpl, providerCache, attempt) {
  const claimed = validateClaimedJob(job);
  if (claimed.job_valid !== true) {
    await recordResult(supabase, claimed, workerId, {
      succeeded: true,
      resultCode: 'skipped_invalid',
    });
    return { outboxId: claimed.outbox_id, outcome: 'skipped_invalid' };
  }

  const resolved = await resolveGoogleContactsRoute(supabase, claimed);
  const route = firstRow(resolved);
  // Disabled until the ordered migration, generation-aware OAuth callback,
  // overlap test and release acceptance have passed. Once enabled, failure
  // of a fence endpoint cannot fall back to the unfenced legacy writer.
  if (env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED === 'true') {
    validateGoogleContactsRoute(route, claimed);
    const backend = createContactsConnectionBackend(env, fetchImpl);
    const identity = { artistId: claimed.artist_id, integrationKey: route.integration_key };
    const snapshot = await backend.inspect(identity);
    const expected = { ...identity, generation: snapshot.generation, accountEmail: route.external_account_label };
    const binding = await backend.readBinding(expected);
    const fence = createGoogleContactsFence(env, fetchImpl);
    attempt.binding=binding;
    attempt.fence=fence;
    const credential = await loadVersionedContactsCredential(env, expected);
    const safeFetch = contactsBoundedFetch(fetchImpl);
    const accessToken = await refreshGoogleAccessToken(env, credential.refreshToken, safeFetch);
    const provider = createGoogleContactsProvider({ accessToken, fetchImpl: safeFetch, sleepImpl });
    const outcome = await executeFencedContact({ job: claimed, workerId, binding, provider, fence, hasLeaseBudget: attempt.hasLeaseBudget });
    // Fenced success is committed by complete_google_contact_send under the
    // exact live binding/lease. Do not follow it with an unfenced success RPC.
    return { outboxId: claimed.outbox_id, outcome };
  }
  const state = await providerForJob(claimed, route, env, fetchImpl, sleepImpl, providerCache);

  const phone = claimed.phone_normalized;
  if (state.seenPhones.has(phone)) {
    await recordResult(supabase, claimed, workerId, {
      succeeded: true,
      resultCode: 'existing',
    });
    return { outboxId: claimed.outbox_id, outcome: 'existing' };
  }

  // A previous POST in this batch may have committed before its response was
  // lost. A warm search is not a read-after-write guarantee. Let the existing
  // delayed retry handle this phone rather than issuing another POST now.
  if (state.uncertainPhones.has(phone)) {
    throw new CalendarConnectorError('google_contacts_create_result_unknown');
  }

  if (await state.provider.hasExactPhone(phone)) {
    state.seenPhones.add(phone);
    await recordResult(supabase, claimed, workerId, {
      succeeded: true,
      resultCode: 'existing',
    });
    return { outboxId: claimed.outbox_id, outcome: 'existing' };
  }

  try {
    await state.provider.createContact(claimed);
  } catch (error) {
    if (error instanceof CalendarConnectorError && error.code === 'google_contacts_create_result_unknown') {
      state.uncertainPhones.add(phone);
    }
    throw error;
  }
  state.seenPhones.add(phone);
  // A successful People POST followed by a lost acknowledgement is not a
  // failed create. Repeating the SAME acknowledgement is safe: the SQL RPC
  // returns succeeded without mutation if it already committed. Never send
  // another People POST here.
  const success = { succeeded: true, resultCode: 'created' };
  try {
    await recordResult(supabase, claimed, workerId, success);
  } catch {
    try {
      await recordResult(supabase, claimed, workerId, success);
    } catch {
      // Preserve the existing delayed unknown-result retry path if neither
      // acknowledgement is confirmed. Cross-drain durable send fencing is a
      // separate release prerequisite.
      throw new CalendarConnectorError('google_contacts_create_result_unknown');
    }
  }
  return { outboxId: claimed.outbox_id, outcome: 'created' };
}

export async function drainGoogleContactsOutbox(env, {
  fetchImpl = fetch,
  sleepImpl = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  limit = DEFAULT_DRAIN_LIMIT,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  workerId = randomWorkerId(),
  nowImpl = () => performance.now(),
} = {}) {
  const supabase = createSupabaseClient(env, fetchImpl);
  const fenced = env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED === 'true';
  const maxJobs = safeLimit(limit);
  const results = [];
  const providerCache = new Map();
  let claimedCount = 0;

  const claim = (count) => supabase.rpc('claim_google_contact_outbox', {
    p_worker_id: workerId,
    p_limit: count,
    p_lease_seconds: leaseSeconds,
  });
  async function* claimJobs() {
    if (!fenced) {
      // Preserve the existing disabled-feature path.
      const jobs = await claim(maxJobs);
      for (const rawJob of Array.isArray(jobs) ? jobs : []) yield { rawJob };
      return;
    }
    const startedAt = nowImpl();
    const seen = new Set();
    for (let n = 0; n < maxJobs; n++) {
      const leaseStartedAt = nowImpl();
      if (leaseStartedAt - startedAt >= FENCED_DRAIN_ADMISSION_MS) break;
      const rows = await claim(1);
      if (!Array.isArray(rows) || rows.length > 1) {
        throw new CalendarConnectorError('google_contact_job_invalid');
      }
      if (!rows.length) break;
      const rawJob = rows[0];
      if (typeof rawJob?.outbox_id !== 'string' || !rawJob.outbox_id || seen.has(rawJob.outbox_id)) {
        throw new CalendarConnectorError('google_contact_job_invalid');
      }
      seen.add(rawJob.outbox_id);
      // Start before the RPC, so its transit time counts against the lease.
      // This is only a conservative local admission guard. SQL remains the
      // authority for actual expiry, lease ownership and generation.
      const hasLeaseBudget = (minimumMs) => {
        const elapsed = nowImpl() - leaseStartedAt;
        return Number.isFinite(elapsed) && elapsed >= 0
          && Number(leaseSeconds) * 1000 - elapsed >= minimumMs;
      };
      yield { rawJob, hasLeaseBudget };
    }
  }

  for await (const {rawJob, hasLeaseBudget} of claimJobs()) {
    claimedCount++;
    let job = rawJob;
    const attempt={hasLeaseBudget};
    try {
      job = validateClaimedJob(rawJob);
      results.push(await processJob(
        job,
        env,
        supabase,
        workerId,
        fetchImpl,
        sleepImpl,
        providerCache,
        attempt,
      ));
    } catch (error) {
      const errorCode = safeErrorCode(error);
      if (job?.outbox_id) {
        try {
          // No failure acknowledgement through the legacy path once fenced.
          // Without a validated generation, leave the lease for safe reclaim.
          if (env.GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED === 'true' && job.job_valid === true && !attempt.binding) {
            results.push({outboxId:job.outbox_id,outcome:'unrecorded',errorCode});
            continue;
          }
          const receipt = firstRow(attempt.binding
            ? await attempt.fence.fail(job,workerId,attempt.binding,errorCode)
            : await recordResult(supabase, job, workerId, {succeeded:false,errorCode}));
          // The first acknowledgement may have committed even if its response
          // was lost. The SQL RPC never downgrades a succeeded row.
          if (receipt?.status === 'succeeded') {
            results.push({ outboxId: job.outbox_id, outcome: 'already_succeeded' });
          } else {
            results.push({ outboxId: job.outbox_id, outcome: 'failed', errorCode });
          }
          continue;
        } catch {
          results.push({ outboxId: job.outbox_id, outcome: 'unrecorded', errorCode });
          continue;
        }
      }
      results.push({ outboxId: null, outcome: 'invalid', errorCode });
    }
  }

  return {
    claimed: claimedCount,
    created: results.filter((item) => item.outcome === 'created').length,
    existing: results.filter((item) => item.outcome === 'existing').length,
    skippedInvalid: results.filter((item) => item.outcome === 'skipped_invalid').length,
    alreadySucceeded: results.filter((item) => item.outcome === 'already_succeeded').length,
    failed: results.filter((item) => item.outcome === 'failed').length,
    unrecorded: results.filter((item) => item.outcome === 'unrecorded').length,
    results,
  };
}

export const __testing = {
  safeLimit,
  safeErrorCode,
  validateClaimedJob,
  resolveGoogleContactsRoute,
};
