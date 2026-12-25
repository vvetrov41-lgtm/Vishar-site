import { createSupabaseClient } from './lib/supabase.js';
import { metaCaptureScopes, runMetaInboundCapture } from './lib/muse-meta-capture.js';
import { observedDeliveryOutages, MARKETING_SPEND_INCIDENT_URL } from './lib/marketing-spend-incident.mjs';
import telegramWorker from './telegram-drain-worker.js';
import { drainMetaConversionOutbox } from './lib/meta-ads.js';
import { PILOT_EXPECTED, matchesPilotScheduledTime, pilotSummary, pilotRecord } from './lib/creative-observation-pilot-evidence.mjs';

const MAX_AI_JOBS_PER_TICK = 3;
const AI_DRAIN_URL = 'https://tattooai.internal/internal/enquiry-ai/drain';
const CRM_AGENT_DRAIN_URL = 'https://tattooai.internal/internal/crm-agent/drain';
const WHATSAPP_DRAIN_URL = 'https://whatsapp.internal/internal/whatsapp/drain';
const MAX_WHATSAPP_JOBS_PER_TICK = 20;
const INSTAGRAM_MAINTENANCE_URL = 'https://instagram.internal/internal/instagram/maintain';
const MAX_INSTAGRAM_TARGETS = 10;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function assertDrainSummary(value, invalidCode, failedCode, message) {
  if (!value || typeof value !== 'object') throw failure(invalidCode, message);
  if (!Number.isInteger(value.processed) || value.processed < 0 || value.processed > MAX_AI_JOBS_PER_TICK) {
    throw failure(invalidCode, message);
  }
  if (value.ok !== true) {
    const remoteCode = typeof value.errorCode === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(value.errorCode)
      ? value.errorCode
      : failedCode;
    throw failure(remoteCode, message);
  }
  return { processed: value.processed };
}

export function assertEnquiryAiSummary(value) {
  return assertDrainSummary(
    value,
    'enquiry_ai_shared_drain_summary_invalid',
    'enquiry_ai_shared_drain_failed',
    'invalid enquiry AI drain summary',
  );
}

export function assertCrmAgentSummary(value) {
  return assertDrainSummary(
    value,
    'crm_agent_shared_drain_summary_invalid',
    'crm_agent_shared_drain_failed',
    'invalid CRM agent drain summary',
  );
}

// The Service Binding itself is the capability boundary. Do not couple two
// Workers by requiring their independent Supabase backend secrets to be
// byte-for-byte identical. The synthetic tattooai.internal host is checked by
// the callee so neither route is reachable through the public Worker URL.
async function runSharedDrain(env, { url, assert, label, errorCode }) {
  try {
    if (!env?.TATTOOAI_SERVICE || typeof env.TATTOOAI_SERVICE.fetch !== 'function') {
      throw failure('tattooai_service_binding_unavailable', 'TattooAI service binding unavailable');
    }
    const response = await env.TATTOOAI_SERVICE.fetch(url, { method: 'POST' });
    if (!response?.ok) throw failure('tattooai_service_unavailable', 'TattooAI service unavailable');
    const summary = assert(await response.json());
    console.log(label, JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code
      : errorCode;
    console.error(`${label} failed`, JSON.stringify({ code }));
    throw error;
  }
}

export async function runSharedEnquiryAiDrain(env) {
  return runSharedDrain(env, {
    url: AI_DRAIN_URL,
    assert: assertEnquiryAiSummary,
    label: 'enquiry ai shared drain',
    errorCode: 'enquiry_ai_shared_drain_error',
  });
}

export async function runSharedCrmAgentDrain(env) {
  return runSharedDrain(env, {
    url: CRM_AGENT_DRAIN_URL,
    assert: assertCrmAgentSummary,
    label: 'crm agent shared drain',
    errorCode: 'crm_agent_shared_drain_error',
  });
}

export function assertWhatsappSummary(value) {
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_WHATSAPP_JOBS_PER_TICK;
  if (!value || typeof value !== 'object') {
    throw failure('whatsapp_shared_drain_summary_invalid', 'invalid WhatsApp drain summary');
  }
  if (value.ok !== true) {
    const code = typeof value.errorCode === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(value.errorCode)
      ? value.errorCode
      : 'whatsapp_shared_drain_failed';
    throw failure(code, 'WhatsApp drain failed');
  }
  if (![value.claimed, value.succeeded, value.failed, value.unrecorded].every(count)
      || value.succeeded + value.failed + value.unrecorded !== value.claimed) {
    throw failure('whatsapp_shared_drain_summary_invalid', 'invalid WhatsApp drain summary');
  }
  return {
    skipped: value.skipped === true,
    claimed: value.claimed,
    succeeded: value.succeeded,
    failed: value.failed,
    unrecorded: value.unrecorded,
  };
}

// Audit follow-up: the WhatsApp outbound drain has no cron of its own (the
// account's cron triggers are exhausted), so it rides this existing cron over
// a Service Binding, exactly like the TattooAI drains above.
export async function runSharedWhatsappDrain(env) {
  try {
    if (!env?.WHATSAPP_SERVICE || typeof env.WHATSAPP_SERVICE.fetch !== 'function') {
      throw failure('whatsapp_service_binding_unavailable', 'WhatsApp service binding unavailable');
    }
    const response = await env.WHATSAPP_SERVICE.fetch(WHATSAPP_DRAIN_URL, { method: 'POST' });
    if (!response?.ok) throw failure('whatsapp_service_unavailable', 'WhatsApp service unavailable');
    const summary = assertWhatsappSummary(await response.json());
    console.log('whatsapp shared drain', JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code
      : 'whatsapp_shared_drain_error';
    console.error('whatsapp shared drain failed', JSON.stringify({ code }));
    throw error;
  }
}

export function assertInstagramMaintenanceSummary(value) {
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_INSTAGRAM_TARGETS;
  if (!value || typeof value !== 'object') {
    throw failure('instagram_maintenance_summary_invalid', 'invalid Instagram maintenance summary');
  }
  if (value.ok !== true) {
    const code = typeof value.errorCode === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(value.errorCode)
      ? value.errorCode
      : 'instagram_maintenance_failed';
    throw failure(code, 'Instagram maintenance failed');
  }
  if (![value.targets, value.checked, value.subscribed, value.failed].every(count)
      || value.checked > value.targets
      || value.subscribed + value.failed !== value.checked) {
    throw failure('instagram_maintenance_summary_invalid', 'invalid Instagram maintenance summary');
  }
  return {
    targets: value.targets,
    checked: value.checked,
    subscribed: value.subscribed,
    failed: value.failed,
  };
}

// Instagram webhook delivery must be enabled per connected account, and the
// account's long-lived token must be renewed before it lapses even when nobody
// replies from the CRM. The Instagram Worker has no cron of its own (the
// account's cron triggers are exhausted), so this rides the existing cron over
// a Service Binding. The Worker asks Meta at most every 12 hours per healthy
// account, so most ticks are a single database read.
export async function runSharedInstagramMaintenance(env) {
  try {
    if (!env?.INSTAGRAM_SERVICE || typeof env.INSTAGRAM_SERVICE.fetch !== 'function') {
      throw failure('instagram_service_binding_unavailable', 'Instagram service binding unavailable');
    }
    const response = await env.INSTAGRAM_SERVICE.fetch(INSTAGRAM_MAINTENANCE_URL, { method: 'POST' });
    if (!response?.ok) throw failure('instagram_service_unavailable', 'Instagram service unavailable');
    const summary = assertInstagramMaintenanceSummary(await response.json());
    if (summary.checked > 0) console.log('instagram shared maintenance', JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code
      : 'instagram_shared_maintenance_error';
    console.error('instagram shared maintenance failed', JSON.stringify({ code }));
    throw error;
  }
}

export async function runSharedGmailMetadataRefresh(env) {
  try {
    if (!env?.GMAIL_SERVICE || typeof env.GMAIL_SERVICE.refreshClientMetadataSnapshot !== 'function') {
      throw failure('gmail_metadata_service_binding_unavailable', 'Gmail metadata service binding unavailable');
    }
    const summary = await env.GMAIL_SERVICE.refreshClientMetadataSnapshot();
    if (!summary || typeof summary !== 'object'
        || !Number.isInteger(summary.artists) || summary.artists < 0
        || !Number.isInteger(summary.refreshed) || summary.refreshed < 0
        || !Number.isInteger(summary.failed) || summary.failed < 0
        || summary.refreshed + summary.failed > summary.artists) {
      throw failure('gmail_metadata_summary_invalid', 'invalid Gmail metadata refresh summary');
    }
    console.log('gmail metadata snapshot refresh', JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code
      : 'gmail_metadata_refresh_error';
    console.error('gmail metadata snapshot refresh failed', JSON.stringify({ code }));
    throw error;
  }
}

export async function runSharedLeadMagnetDrain(env) {
  try {
    if(typeof env?.GMAIL_SERVICE?.drainLeadMagnetOutbox!=='function') throw Error('lead_magnet_binding_missing');
    const result=await env.GMAIL_SERVICE.drainLeadMagnetOutbox();
    if(!result || !Number.isInteger(result.processed) || result.processed<0 || result.processed>20 || !Number.isInteger(result.sent) || !Number.isInteger(result.attention) || result.sent<0 || result.attention<0 || result.sent+result.attention>result.processed) throw Error('lead_magnet_invalid_summary');
    return result;
  } catch {
    console.error('lead_magnet.scheduled_drain_failed');
    throw Error('lead_magnet_scheduled_drain_failed');
  }
}

export async function runMetaAdsDrain(env) {
  try {
    const summary = await drainMetaConversionOutbox(env);
    console.log('meta ads outbox drain', JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code
      : 'meta_ads_drain_error';
    console.error('meta ads outbox drain failed', JSON.stringify({ code }));
    throw error;
  }
}

// Dedicated service binding, no Meta tokens or CRM write keys in this scheduler.
// A refresh failure must not cancel the unrelated email or appointment jobs.
const MARKETING_SPEND_REFRESH_URL = 'https://meta-analytics.internal/internal/marketing-spend/refresh';
const MARKETING_ACCOUNTS = new Set(['act_2128002004809955','act_899170029105750']);

export function assertMarketingSpendRefresh(value) {
  if (!value || value.status !== 'ok' || !Array.isArray(value.accounts)
      || value.accounts.length < 1 || value.accounts.length > 2) {
    throw failure('marketing_spend_refresh_invalid', 'invalid marketing spend refresh summary');
  }
  const seen = new Set();
  const summary = { applied: 0, duplicate: 0, stale: 0, throttled: 0 };
  for (const row of value.accounts) {
    if (!row || !MARKETING_ACCOUNTS.has(row.account_id) || seen.has(row.account_id)
        || !Object.hasOwn(summary,row.status)) {
      throw failure('marketing_spend_refresh_invalid', 'invalid marketing spend refresh account');
    }
    seen.add(row.account_id);
    summary[row.status]++;
  }
  return summary;
}

// Read only a bounded body, and never log the raw response or exception.
async function readMarketingRefreshSummary(response) {
  if (!response?.body) return null;
  const reader=response.body.getReader();let size=0;const chunks=[];
  try {
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
      if(size>4096){await reader.cancel().catch(()=>{});return null;}chunks.push(value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch {return null;} finally {reader.releaseLock();}
}
const MARKETING_FAILURE_STAGES=new Set(['configuration','quota','grant','collect','recheck','deliver']);
const MARKETING_FAILURE_REASONS=new Set(['invalid_key_map','missing_account_key','invalid_receiver_url','unconfigured','rate_limited','failed']);
const MARKETING_DELIVERY_FAILURE_REASONS=new Set([
  'delivery_network','delivery_invalid_snapshot','delivery_access_denied','delivery_not_found',
  'delivery_rate_limited','delivery_unavailable','delivery_redirect','delivery_upstream_error','delivery_rejected',
]);
export function marketingRefreshFailure(status,value) {
  const safe={http_status:Number.isInteger(status)&&status>=100&&status<=599?status:0,result:['disabled','unconfigured','partial_failure'].includes(value?.status)?value.status:'unrecognized',accounts:[]};
  if(Array.isArray(value?.accounts)&&value.accounts.length<=2){
    for(const row of value.accounts){
      if(MARKETING_ACCOUNTS.has(row?.account_id)&&row.status==='failed'&&MARKETING_FAILURE_STAGES.has(row.stage)){
        const knownReason=MARKETING_FAILURE_REASONS.has(row.reason)
          || (row.stage==='deliver'&&MARKETING_DELIVERY_FAILURE_REASONS.has(row.reason));
        safe.accounts.push({account_id:row.account_id,stage:row.stage,reason:knownReason?row.reason:'failed'});
      }
    }
  }
  return safe;
}

export async function runSharedMarketingSpendRefresh(env) {
  try {
    if (typeof env?.META_ANALYTICS_SERVICE?.fetch !== 'function') {
      throw failure('marketing_spend_binding_missing', 'marketing spend binding unavailable');
    }
    const response = await env.META_ANALYTICS_SERVICE.fetch(MARKETING_SPEND_REFRESH_URL, {method:'POST'});
    const value = await readMarketingRefreshSummary(response);
    if (!response.ok) {
      console.error('marketing spend refresh diagnostics', JSON.stringify(marketingRefreshFailure(response.status,value)));
      // Only an authenticated producer's post-grant delivery failure may
      // trigger the existing receiver. Never suppress the original failure.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.MARKETING_SPEND_SHARED_REFRESH_ENABLED === 'true'
          && env?.MARKETING_SPEND_OUTAGE_ALERTS_ENABLED === 'true') {
        const accounts=observedDeliveryOutages(response.status,value);
        if(accounts.length){
          try{
            const incident=await env.TATTOOAI_SERVICE.fetch(MARKETING_SPEND_INCIDENT_URL,{
              method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accounts})
            });
            const receipt=await readMarketingRefreshSummary(incident);
            if(!incident.ok||!Number.isSafeInteger(receipt?.created)||receipt.created<0||receipt.created>50)
              throw Error('marketing_spend_incident_unavailable');
            console.log('marketing spend incident alerts',JSON.stringify({created:receipt.created}));
          }catch{console.error('marketing spend incident unavailable');}
        }
      }
      throw failure('marketing_spend_refresh_failed', 'marketing spend refresh failed');
    }
    const summary = assertMarketingSpendRefresh(value);
    if (summary.applied || summary.duplicate || summary.stale) console.log('marketing spend refresh',JSON.stringify(summary));
    return summary;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(error.code)
      ? error.code : 'marketing_spend_refresh_error';
    console.error('marketing spend refresh failed',JSON.stringify({code}));
    throw failure(code,'marketing spend refresh failed');
  }
}

// Independent, default-off history refresh on the existing scheduler.
// No new cron, provider credentials or retry loop. Meta owns the durable gap.
const CREATIVE_OBSERVATION_REFRESH_URL='https://meta-analytics.internal/internal/marketing-creative-observations/refresh';
// A pilot grants exactly one natural five-minute cron slot, not persistent
// collection. The provider still owns its durable per-ad cooldown.
export function creativeObservationPilotEligible(env, scheduledTime, now = Date.now()) {
  const pinned = env?.MARKETING_CREATIVE_OBSERVATION_PILOT_AT;
  if (env?.VISHAR_ENVIRONMENT !== 'production' ||
      env?.MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED !== 'false' ||
      typeof pinned !== 'string' || !/^[1-9][0-9]{12}$/.test(pinned) ||
      !Number.isSafeInteger(scheduledTime) || !Number.isSafeInteger(now)) return false;
  const target = Number(pinned);
  return matchesPilotScheduledTime(target,scheduledTime) &&
    now >= scheduledTime && now - target < 300000;
}

function emitPilotRecord(slot,outcome,counts=null) {
  const record=pilotRecord(slot,outcome,counts);
  if(record)console.log(JSON.stringify(record));
}
export async function runSharedCreativeObservationRefresh(env, { scheduledTime, now = Date.now() } = {}) {
  const pilot=creativeObservationPilotEligible(env,scheduledTime,now);
  const pilotSlot=pilot?Number(env.MARKETING_CREATIVE_OBSERVATION_PILOT_AT):null;
  let evidence=null;
  try {
    if (env?.VISHAR_ENVIRONMENT !== 'production' ||
        (env?.MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED !== 'true' && !pilot) ||
        typeof env?.META_ANALYTICS_SERVICE?.fetch !== 'function') {
      throw Error('creative_observation_refresh_unavailable');
    }
    const response=await env.META_ANALYTICS_SERVICE.fetch(CREATIVE_OBSERVATION_REFRESH_URL,{
      method:'POST',signal:AbortSignal.timeout(120000)
    });
    const value=await readMarketingRefreshSummary(response);
    if(pilot){
      evidence=pilotSummary(value);
      if(!evidence||!response.ok||value.status!=='ok'){
        // Only a structurally valid partial_failure may carry error counts.
        if(!evidence||value.status!=='partial_failure')evidence=null;
        throw Error('creative_observation_pilot_invalid');
      }
      const outcome=evidence.accepted===PILOT_EXPECTED?'accepted':'limited';
      emitPilotRecord(pilotSlot,outcome,evidence);
      return {accepted:evidence.accepted,throttled:evidence.throttled};
    }
    const keys=['status','accepted','failed','throttled'];
    if (!response.ok || !value || Array.isArray(value) ||
        Object.keys(value).length!==keys.length || !keys.every(k=>Object.hasOwn(value,k)) ||
        value.status!=='ok' || value.failed!==0 ||
        !['accepted','failed','throttled'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=4) ||
        value.accepted+value.throttled<1 || value.accepted+value.throttled>4) {
      throw Error('creative_observation_refresh_invalid');
    }
    if(value.accepted) console.log('creative observation refresh',JSON.stringify({accepted:value.accepted,throttled:value.throttled}));
    return {accepted:value.accepted,throttled:value.throttled};
  } catch {
    if(pilot)emitPilotRecord(pilotSlot,'error',evidence);
    // Fixed code, no account IDs, keys, raw payload or provider errors.
    console.error('creative observation refresh failed');
    throw failure('creative_observation_refresh_failed','creative observation refresh failed');
  }
}

// Default-off capture of committed communication references. No provider
// access or classifier dispatch; existing shared cron owns the periodic work.
export async function runSharedMuseMetaCapture(env) {
  const plan = metaCaptureScopes(env);
  if (plan.state === 'disabled') return plan;
  try {
    if (plan.state !== 'ready') throw Error('muse_meta_scope_invalid');
    const client = createSupabaseClient(env);
    const result = await runMetaInboundCapture(env, { rpc: client.rpc });
    console.log('muse meta capture', JSON.stringify(result));
    if (result.state !== 'completed') throw Error('muse_meta_capture_incomplete');
    return result;
  } catch {
    console.error('muse meta capture failed');
    throw failure('muse_meta_capture_failed', 'Muse Meta capture failed');
  }
}

async function settle(tasks) {
  const results = await Promise.allSettled(tasks);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map((result) => result.value);
}

export function createProductionScheduler(baseWorker = telegramWorker) {
  return {
    fetch(request, env, ctx) {
      return baseWorker.fetch(request, env, ctx);
    },
    scheduled(controller, env, ctx) {
      const tasks = [];
      const childContext = {
        ...ctx,
        waitUntil(promise) {
          tasks.push(Promise.resolve(promise));
        },
      };

      baseWorker.scheduled(controller, env, childContext);

      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.ENQUIRY_AI_SHARED_DRAIN_ENABLED === 'true') {
        tasks.push(runSharedEnquiryAiDrain(env));
      }

      // Independently switched. The derived-state queue can be turned on and
      // off without disturbing enquiry intake, and either failing is reported
      // on its own rather than as one opaque scheduler error.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.CRM_AGENT_SHARED_DRAIN_ENABLED === 'true') {
        tasks.push(runSharedCrmAgentDrain(env));
      }

      // Gmail remains HTTP-only. The existing production scheduler owns the
      // periodic refresh through the same service binding already used for the
      // email outbox, so page loads never become the provider scheduler.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.GMAIL_SHARED_DRAIN_ENABLED === 'true') {
        tasks.push(runSharedGmailMetadataRefresh(env));
      }

      if (env?.VISHAR_ENVIRONMENT === 'production' && env?.LEAD_MAGNET_SHARED_DRAIN_ENABLED === 'true') {
        tasks.push(runSharedLeadMagnetDrain(env));
      }

      // Outbound WhatsApp replies queued by operators in the CRM.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.WHATSAPP_SHARED_DRAIN_ENABLED === 'true') {
        tasks.push(runSharedWhatsappDrain(env));
      }

      // Capture references only, separately from provider maintenance.
      // Explicit artist configuration plus database policy are both required.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.MUSE_META_CAPTURE_ENABLED === 'true') {
        tasks.push(runSharedMuseMetaCapture(env));
      }

      // Instagram webhook subscription and token renewal.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.INSTAGRAM_SHARED_MAINTENANCE_ENABLED === 'true') {
        tasks.push(runSharedInstagramMaintenance(env));
      }

      // Meta CAPI is isolated from Telegram/Gmail/automation. A provider outage
      // can fail this task without suppressing any sibling task or invalidating
      // the already-committed CRM event.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.META_ADS_DRAIN_ENABLED === 'true') {
        tasks.push(runMetaAdsDrain(env));
      }

      // Remain dormant until the separate protected release installs the
      // service binding and enables both sides. The provider enforces an
      // account-scoped durable hourly limit across scheduler ticks.
      if (env?.VISHAR_ENVIRONMENT === 'production'
          && env?.MARKETING_SPEND_SHARED_REFRESH_ENABLED === 'true') {
        tasks.push(runSharedMarketingSpendRefresh(env));
      }

      // Ordinary collection uses the hourly tick; the explicit pilot allows one
      // separate slot. The provider enforces a rolling six-hour per-ad cooldown.
      const historyTick = controller?.scheduledTime;
      const historyNow = Date.now();
      const ordinaryHistoryTick = env?.VISHAR_ENVIRONMENT === 'production'
        && env?.MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED === 'true'
        && Number.isSafeInteger(historyTick)
        && historyTick >= 0 && historyTick % 3600000 === 0;
      const pilotTick = creativeObservationPilotEligible(env, historyTick, historyNow);
      // Report an explicitly seen but ineligible pinned slot. Missing frames
      // are unknown, not evidence of a skipped run.
      const configuredPilot=env?.MARKETING_CREATIVE_OBSERVATION_PILOT_AT;
      const pinnedSlot=typeof configuredPilot==='string'&&/^[1-9][0-9]{12}$/.test(configuredPilot)
        ?Number(configuredPilot):NaN;
      if (env?.VISHAR_ENVIRONMENT === 'production' &&
          matchesPilotScheduledTime(pinnedSlot,historyTick) && !pilotTick) {
        emitPilotRecord(pinnedSlot,'skipped');
      }
      if (ordinaryHistoryTick || pilotTick) {
        tasks.push(runSharedCreativeObservationRefresh(env, { scheduledTime: historyTick, now: historyNow }));
      }

      if (!tasks.length) return;
      ctx.waitUntil(settle(tasks));
    },
  };
}

export default createProductionScheduler();

export const __testing = Object.freeze({
  AI_DRAIN_URL,
  CRM_AGENT_DRAIN_URL,
  WHATSAPP_DRAIN_URL,
  INSTAGRAM_MAINTENANCE_URL,
  MAX_AI_JOBS_PER_TICK,
  runMetaAdsDrain,
  runSharedGmailMetadataRefresh,
  settle,
});