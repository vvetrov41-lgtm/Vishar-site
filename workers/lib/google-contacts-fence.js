import { CalendarConnectorError } from './google-calendar.js';
import { readSupabaseConfig } from './supabase.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknown = () => new CalendarConnectorError('google_contacts_create_result_unknown');
const bindingChanged = () => new CalendarConnectorError('google_contacts_recovery_binding_changed');

export function contactsBoundedFetch(fetchImpl) {
  return async (url, init = {}) => {
    const response = await fetchImpl(url, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new CalendarConnectorError('google_contacts_provider_unavailable');
    }
    return response;
  };
}

// Narrow service-only client for the new candidate endpoints. Use the existing
// credential/HTTPS validation, not a caller-provided endpoint. No retries of
// side-effecting RPCs and no provider/DB response bodies in error messages.
export function createGoogleContactsFence(env, fetchImpl = fetch) {
  const { url, authHeaders } = readSupabaseConfig(env);
  const boundedFetch = contactsBoundedFetch(fetchImpl);
  async function call(name, body) {
    let response;
    try {
      response = await boundedFetch(url + '/rest/v1/rpc/' + name, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw bindingChanged();
      return await response.json();
    } catch {
      // An ambiguous reservation receipt is never permission to create.
      throw bindingChanged();
    }
  }
  return {
    async readBinding(job, route, credential) {
      const generation = credential?.oauthGeneration;
      if (!UUID.test(generation || '')) throw bindingChanged();
      const expected = {
        p_artist_id: job.artist_id, p_integration_key: route.integration_key,
        p_account_label: route.external_account_label, p_generation: generation,
      };
      const result = await call('read_google_contacts_oauth_binding', expected);
      if (!result || result.enabled !== true || result.artistId !== job.artist_id
        || result.integrationKey !== route.integration_key || result.generation !== generation
        || typeof result.accountEmail !== 'string'
        || result.accountEmail.trim().toLowerCase() !== String(route.external_account_label).trim().toLowerCase()
        || typeof result.bindingUpdatedAt !== 'string' || !Number.isFinite(Date.parse(result.bindingUpdatedAt))) {
        throw bindingChanged();
      }
      return result;
    },
    async prepare(job, workerId, binding, existing) {
      return call('prepare_google_contact_send', {
        p_outbox_id: job.outbox_id, p_worker_id: workerId, p_phone: job.phone_normalized,
        p_account_label: binding.accountEmail, p_generation: binding.generation,
        p_binding_updated_at: binding.bindingUpdatedAt, p_observed_existing: existing,
      });
    },
    async fail(job,workerId,binding,errorCode) {
      return call('fail_google_contact_send',{
        p_outbox_id:job.outbox_id,p_worker_id:workerId,p_phone:job.phone_normalized,
        p_account_label:binding.accountEmail,p_generation:binding.generation,
        p_binding_updated_at:binding.bindingUpdatedAt,p_error_code:errorCode,
      });
    },
    async complete(job, workerId, binding, intentId, resultCode) {
      return call('complete_google_contact_send', {
        p_outbox_id:job.outbox_id,p_worker_id:workerId,p_phone:job.phone_normalized,
        p_account_label:binding.accountEmail,p_generation:binding.generation,
        p_binding_updated_at:binding.bindingUpdatedAt,p_intent_id:intentId,p_result_code:resultCode,
      });
    },
    async finish(job, workerId, binding, intentId, disposition) {
      return call('finish_google_contact_send', {
        p_outbox_id: job.outbox_id, p_worker_id: workerId, p_phone: job.phone_normalized,
        p_account_label: binding.accountEmail, p_generation: binding.generation,
        p_binding_updated_at: binding.bindingUpdatedAt, p_intent_id: intentId,
        p_disposition: disposition,
      });
    },
  };
}

// Each bounded fetch allows up to 15s. Leave a small margin for processing
// and for the authoritative SQL guard. These are candidate admission budgets,
// not a guarantee of timely acknowledgement or an extension of the lease.
const RPC_BUDGET_MS = 15_000;
const LEASE_MARGIN_MS = 5_000;

export async function executeFencedContact({ job, workerId, binding, provider, fence, hasLeaseBudget }) {
  const existing = await provider.hasExactPhone(job.phone_normalized);
  const required = (existing ? 2 : 3) * RPC_BUDGET_MS + LEASE_MARGIN_MS;
  if (!hasLeaseBudget(required)) {
    throw new CalendarConnectorError('google_contacts_lease_budget_insufficient');
  }
  const permit = await fence.prepare(job, workerId, binding, existing);
  if (existing) {
    if (permit?.status !== 'existing') throw bindingChanged();
    const receipt=await fence.complete(job,workerId,binding,null,'existing');
    if(receipt?.status!=='succeeded') throw unknown();
    return 'existing';
  }
  if (permit?.status !== 'reserved' || !UUID.test(permit?.intent_id || '')) throw unknown();
  const intent = permit.intent_id;
  // A late permit response is not a definitive provider refusal. Do not POST
  // without time for both the write and acknowledgement; retain the intent.
  if (!hasLeaseBudget(2 * RPC_BUDGET_MS + LEASE_MARGIN_MS)) throw unknown();
  try {
    await provider.createContact(job, { allowMinimalFallback: false });
  } catch (error) {
    if (error instanceof CalendarConnectorError && error.definitiveContactRejection === true) {
      // Only a confirmed refusal may release this exact still-live permit.
      // If the release cannot be proven, keep the unknown state instead.
      try {
        if (await fence.finish(job, workerId, binding, intent, 'definitive_rejection') === true) {
          throw error;
        }
      } catch (finishError) {
        if (finishError === error) throw error;
      }
    }
    throw unknown();
  }
  try {
    if ((await fence.complete(job, workerId, binding, intent, 'created'))?.status !== 'succeeded') throw unknown();
  } catch {
    throw unknown();
  }
  return 'created';
}
