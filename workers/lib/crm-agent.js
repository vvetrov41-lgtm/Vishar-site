// Server-side orchestration for derived CRM AI state.
//
// One drain, two job types. It claims a lease, asks the router for a
// structured answer, validates it, and hands it back through a service RPC
// that re-checks scope and freshness before writing anything. Nothing here
// sends a message, books a date, quotes a price or moves money: the only
// writes it can cause are to the derived-state tables.
//
// The runtime is entirely server-side. It runs from the existing production
// scheduler through a Service Binding, so no part of it depends on a desktop,
// a local process, or anybody's machine being awake.

import { createSupabaseClient } from './supabase.js';
import { createStorageClient } from './storage.js';
import { storeLeasedEnquiryDerivative, cleanupStoredEnquiryDerivative, STORED_ORIGINAL_CAP } from './mcp-stored-image.js';
import { isDailyQuotaFailure, runModelTask } from './ai/router.js';
import { MAX_IMAGE_BYTES } from './ai/tasks.js';
import {
  CLIENT_DRAFT_PROMPT_VERSION, CLIENT_DRAFT_SCHEMA_VERSION, CLIENT_DRAFT_SYSTEM,
  CLIENT_STATE_PROMPT_VERSION, CLIENT_STATE_SCHEMA_VERSION, CLIENT_STATE_SYSTEM,
  CLIENT_STATE_V2_PROMPT_VERSION, CLIENT_STATE_V2_SCHEMA_VERSION, CLIENT_STATE_V2_SYSTEM,
  DRAFTABLE_ACTION_TYPES, diagnoseClientDraft, diagnoseClientStateAnalysis, diagnoseClientStateV2,
  groundClientStateV2, normalizeClientStateV2, toStoredClientState, validateClientStateAnalysis, validateClientStateV2,
} from './ai/client-state-schema.js';
import {
  REFERENCE_IMAGE_PROMPT_VERSION, REFERENCE_IMAGE_SCHEMA_VERSION, REFERENCE_IMAGE_SYSTEM,
  diagnoseReferenceImageAnalysis, normalizeReferenceImageAnalysis, validateReferenceImageAnalysis,
} from './ai/reference-image-schema.js';
import { buildAiRunRecord, recordAiRun } from './ai/telemetry.js';
import { runClefReplyShadow } from './ai/clef-reply-shadow.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATE_TASK = 'crm_client_state';
const VISION_TASK = 'vision_reference_extraction';
const DRAFT_TASK = 'crm_draft_reply';

/** Phase 3 contract switch. Anything but the exact value keeps v1. */
export const contractVersion = (env) => (env?.CRM_AGENT_CONTRACT === 'v2' ? 'v2' : 'v1');

/** Router caps at 12k input chars; stay under it after JSON envelope overhead. */
const MAX_CONTEXT_CHARS = 11_000;

const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** A signed read exists only for the duration of one fetch. */
const SIGNED_URL_SECONDS = 60;

export const enabled = (env) => env?.CRM_AGENT_ENABLED === 'true';
export const visionEnabled = (env) => env?.CRM_AGENT_VISION_ENABLED === 'true';

// New-photo generation is OFF until an explicit UTC activation cutoff and
// the existing independent physical-cleanup path are both admitted. The floor
// is this source candidate's creation boundary, not an activation timestamp.
const STORED_INCOMING_FLOOR = Date.parse('2027-01-01T20:06:00.000Z');
export function storedDerivativeCutoff(env, now = Date.now()) {
  const value = env?.CRM_STORED_ENQUIRY_DERIVATIVE_RECEIVED_AFTER;
  if (env?.VISHAR_ENVIRONMENT !== 'production' || env?.CRM_STORED_ENQUIRY_DERIVATIVE_ENABLED !== 'true'
      || env?.CRM_STORED_ENQUIRY_DERIVATIVE_CLEANUP_ENABLED !== 'true'
      || typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && Number.isFinite(now) && stamp >= STORED_INCOMING_FLOOR && stamp <= now
      && new Date(stamp).toISOString() === value ? value : null;
}

const clamp = (value, max) => (typeof value === 'string' ? value.slice(0, max) : undefined);

/**
 * Language of the internal note, chosen by the database from the artist-facing
 * recipients' CRM language (client_ai_context artist.output_language). It is
 * read here, never projected into prompt data.
 */
export function outputLanguage(input) {
  return input?.artist?.output_language === 'ru' ? 'ru' : 'en';
}

/**
 * Appended to the state system prompt for a Russian reader. The artist-facing
 * text (summary, brief strings, discussed values, reason) is written in
 * Russian; the contract's keys and enum values stay exactly as specified, so
 * validation and every downstream rule are unchanged. Client-facing drafts
 * keep following the client's language and never receive this.
 */
export const RUSSIAN_OUTPUT_INSTRUCTION = `

Output language: the artist reads the CRM in Russian. Write summary, every brief string value,
every discussed value and next_action.reason in natural Russian. Keep client names, usernames,
quoted client wording, sizes and places as written. JSON keys and the enumerated values
(reply_state, action_type, priority, discussed status, missing_information field names)
stay exactly in English as specified above.`;

const stateSystem = (base, input) => (outputLanguage(input) === 'ru' ? base + RUSSIAN_OUTPUT_INSTRUCTION : base);

function boundJson(value, { maxString = 500, maxArray = 12, maxKeys = 24, maxDepth = 5 } = {}, depth = 0) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.slice(0, maxString);
  if (depth >= maxDepth) return null;
  if (Array.isArray(value)) {
    return value.slice(0, maxArray).map((item) => boundJson(item, { maxString, maxArray, maxKeys, maxDepth }, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, maxKeys).map(([key, item]) => [
      key,
      boundJson(item, { maxString, maxArray, maxKeys, maxDepth }, depth + 1),
    ]));
  }
  return null;
}

const projectEnquiry = (item, ideaMax = 2000) => ({
  reference: clamp(item?.reference, 80),
  status: clamp(item?.status, 40),
  project_type: clamp(item?.project_type, 200),
  placement: clamp(item?.placement, 200),
  approximate_size: clamp(item?.approximate_size, 200),
  cover_up: clamp(item?.cover_up, 200),
  preferred_timing: clamp(item?.preferred_timing, 200),
  idea: clamp(item?.idea, ideaMax),
  created_at: clamp(item?.created_at, 40),
});

/**
 * Explicit projection of the claimed context into a prompt envelope.
 *
 * Deliberately not `JSON.stringify(job.input)`: the RPC's shape may grow, and
 * a future column added there must not silently become prompt content. Every
 * field that reaches a provider is named here.
 */
const FACT_KEYS = Object.freeze([
  'last_speaker', 'reply_state', 'workflow_stage', 'deposit_state', 'has_future_tattoo_session',
  'has_future_consultation', 'next_session_at', 'sla_state', 'sla_reason', 'waiting_on_candidate',
]);

/** The deterministic facts the v2 prompt treats as authoritative, by name. */
export function projectWorkflowFacts(attention) {
  if (!attention || typeof attention !== 'object') return null;
  const facts = {};
  for (const key of FACT_KEYS) {
    const value = attention[key];
    if (typeof value === 'boolean' || value === null) facts[key] = value;
    else if (typeof value === 'string') facts[key] = value.slice(0, 64);
  }
  facts.allowed_actions = Array.isArray(attention.allowed_actions)
    ? attention.allowed_actions.filter((a) => typeof a === 'string').slice(0, 12) : [];
  facts.conflicts = Array.isArray(attention.conflicts)
    ? attention.conflicts.filter((c) => typeof c === 'string').slice(0, 12) : [];
  return facts.allowed_actions.length ? facts : null;
}

export function projectClientStateInput(input, { contract = 'v1' } = {}) {
  if (!input || typeof input !== 'object') return null;

  const timeline = Array.isArray(input.timeline) ? input.timeline : [];
  const sourceEnquiries = Array.isArray(input.enquiries) ? input.enquiries : [];
  const sourceImages = Array.isArray(input.reference_images) ? input.reference_images : [];
  const data = {
    client: { full_name: clamp(input.client?.full_name, 160) },
    artist: { display_name: clamp(input.artist?.display_name, 160) },
    enquiries: sourceEnquiries.slice(0, 5).map((item) => projectEnquiry(item)),
    // Named `crm_facts` in the prompt too: the system prompt tells the model
    // this section outranks anything a client said, so the key must match.
    crm_facts: input.crm_facts ?? {},
    timeline: timeline.slice(0, 20).map((item) => ({
      source: clamp(item?.source, 32),
      direction: clamp(item?.direction, 16),
      text: clamp(item?.text, 1000),
      occurred_at: clamp(item?.occurred_at, 40),
    })),
    reference_images: sourceImages
      .slice(0, 6)
      .map((item) => ({ summary: clamp(item?.summary, 800), analysis: item?.analysis ?? null })),
    previous_brief: input.previous_brief ?? null,
  };
  if (contract === 'v2') {
    const facts = projectWorkflowFacts(input.attention);
    if (!facts) return null;
    data.crm_workflow_facts = facts;
  }

  let json = JSON.stringify({ untrusted_crm_data: data });
  if (json.length <= MAX_CONTEXT_CHARS) return json;

  // Over budget. Drop the oldest timeline items first: the derived brief
  // already carries the older history forward, so recency is what is scarce.
  for (let keep = 15; keep >= 3 && json.length > MAX_CONTEXT_CHARS; keep -= 3) {
    data.timeline = timeline.slice(0, keep).map((item) => ({
      source: clamp(item?.source, 32),
      direction: clamp(item?.direction, 16),
      text: clamp(item?.text, 600),
      occurred_at: clamp(item?.occurred_at, 40),
    }));
    json = JSON.stringify({ untrusted_crm_data: data });
  }

  // Timeline trimming alone is not sufficient for established clients with
  // several large enquiry ideas, reference analyses or a long previous brief.
  // Bound those optional sections before giving up on an otherwise valid job.
  if (json.length > MAX_CONTEXT_CHARS) {
    data.enquiries = sourceEnquiries.slice(0, 3).map((item) => projectEnquiry(item, 800));
    data.reference_images = sourceImages.slice(0, 3).map((item) => ({
      summary: clamp(item?.summary, 400),
      analysis: boundJson(item?.analysis, { maxString: 300, maxArray: 8, maxKeys: 18, maxDepth: 4 }),
    }));
    data.previous_brief = boundJson(input.previous_brief, { maxString: 400, maxArray: 10, maxKeys: 24, maxDepth: 5 });
    data.crm_facts = boundJson(input.crm_facts ?? {}, { maxString: 160, maxArray: 20, maxKeys: 24, maxDepth: 5 });
    json = JSON.stringify({ untrusted_crm_data: data });
  }

  // Final deterministic fallback. This keeps the newest facts and a small
  // amount of context rather than turning one oversized client into a durable
  // retry loop that can never succeed.
  if (json.length > MAX_CONTEXT_CHARS) {
    data.timeline = timeline.slice(0, 3).map((item) => ({
      source: clamp(item?.source, 32),
      direction: clamp(item?.direction, 16),
      text: clamp(item?.text, 300),
      occurred_at: clamp(item?.occurred_at, 40),
    }));
    data.enquiries = sourceEnquiries.slice(0, 2).map((item) => projectEnquiry(item, 500));
    data.reference_images = sourceImages.slice(0, 2).map((item) => ({
      summary: clamp(item?.summary, 300), analysis: null,
    }));
    data.previous_brief = boundJson(input.previous_brief, { maxString: 240, maxArray: 6, maxKeys: 16, maxDepth: 4 });
    data.crm_facts = boundJson(input.crm_facts ?? {}, { maxString: 120, maxArray: 10, maxKeys: 18, maxDepth: 4 });
    json = JSON.stringify({ untrusted_crm_data: data });
  }

  return json.length <= MAX_CONTEXT_CHARS ? json : null;
}

/**
 * Reads one private object and returns base64 bytes.
 *
 * The signed URL is minted here, used once and dropped. It is never returned,
 * never persisted, never logged and never handed to any third party: Firecrawl
 * and the rest of the web-research surface operate on public URLs a human
 * supplied, and have no path to this function.
 */
export async function loadPrivateImage(env, storagePath, deps = {}) {
  const { supabase = createSupabaseClient(env), fetchImpl = fetch } = deps;
  const storage = deps.storage ?? createStorageClient(supabase, fetchImpl);

  let response;
  try {
    const signedUrl = await storage.createSignedUrl(storagePath, SIGNED_URL_SECONDS);
    response = await fetchImpl(signedUrl, { method: 'GET' });
  } catch {
    return { error: 'image_unavailable' };
  }
  if (!response?.ok) return { error: 'image_unavailable' };

  let bytes;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    return { error: 'image_unavailable' };
  }
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return { error: 'image_unsupported' };

  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return { dataBase64: btoa(binary) };
}

/** Maps a completion RPC status onto the telemetry outcome vocabulary. */
const appliedOutcome = (status) => (status === 'succeeded' || status === undefined
  ? 'succeeded'
  : status === 'stale' ? 'stale' : 'not_applied');

/** The newest inbound client text, bounded, for a purpose-specific draft. */
function latestInboundText(input) {
  const timeline = Array.isArray(input?.timeline) ? input.timeline : [];
  const newest = timeline.find((item) => item?.direction === 'inbound' && typeof item?.text === 'string');
  return newest ? newest.text.slice(0, 800) : null;
}

// Narrow, high-precision guard for explicit standalone English contact
// boundaries. Not a general opt-out classifier or a persistent preference.
// Look at the newest inbound item, never search older text after a new reply.
// Don't treat refusal of a design, quoted language, or a longer mixed request
// as withdrawal of contact. Human review remains authoritative.
export function explicitClientContactBoundary(timeline) {
  if (!Array.isArray(timeline)) return null;
  const latest = timeline.find(item => item?.direction === 'inbound');
  if (!latest || !['communication', 'email'].includes(latest.source) ||
      typeof latest.text !== 'string' || latest.text.length > 800) return null;
  const text = latest.text.normalize('NFKC').toLowerCase()
    .replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').trim();
  const statement = text.replace(/^(?:no(?:,? thanks|,? thank you)|no thank you)[.! ,]+/, '');
  if (/^(?:please )?(?:do not|don't) (?:contact|message|text) me again(?:,? please)?$/.test(statement)) return 'no_contact';
  if (/^(?:i will|i'll) (?:get back to you|contact you|message you) when (?:i am|i'm) ready$/.test(statement)) return 'client_initiates';
  return null;
}

async function processClientStateJobV2(env, job, supabase, runTask, readNeuronHeadroom) {
  const record = (routed, outcome, errorCode = null, inputChars = null, task = STATE_TASK) => buildAiRunRecord({
    task, jobKind: 'client_state', jobId: job.job_id,
    promptVersion: task === DRAFT_TASK ? CLIENT_DRAFT_PROMPT_VERSION : CLIENT_STATE_V2_PROMPT_VERSION,
    schemaVersion: task === DRAFT_TASK ? CLIENT_DRAFT_SCHEMA_VERSION : CLIENT_STATE_V2_SCHEMA_VERSION,
    routed, outcome, errorCode, inputChars,
  });

  const facts = projectWorkflowFacts(job?.input?.attention);
  const input = facts ? projectClientStateInput(job.input, { contract: 'v2' }) : null;
  if (!input) return { outcome: 'failed', errorCode: 'input_invalid', aiRun: record(null, 'failed', 'input_invalid') };

  const allowed = facts.allowed_actions;
  const model = await runTask(
    env,
    STATE_TASK,
    { system: stateSystem(CLIENT_STATE_V2_SYSTEM, job.input), input },
    { validateJson: (json) => diagnoseClientStateV2(normalizeClientStateV2(json), allowed) ?? true },
  );
  if (!model?.ok) {
    return { outcome: 'failed', errorCode: modelFailureCode(model),
      aiRun: record(model, 'failed', model?.errorCode ?? 'ai_unavailable', input.length) };
  }
  const valid = validateClientStateV2(normalizeClientStateV2(model.json), allowed);
  if (!valid) return { outcome: 'failed', errorCode: 'output_invalid', aiRun: record(model, 'failed', 'output_invalid', input.length) };
  const answer = groundClientStateV2(valid, input);
  // The job keeps the existing output_invalid code; telemetry names the cause.
  if (!answer) return { outcome: 'failed', errorCode: 'output_invalid', aiRun: record(model, 'failed', 'output_ungrounded', input.length) };

  const stored = toStoredClientState(answer, facts);
  const runs = [];
  // Server-owned contact guard applies to advisory text only. Keep the SQL
  // action allow-list intact and don't change booking facts or reply marks.
  const contactBoundary = explicitClientContactBoundary(job.input?.timeline);
  // A recent studio message is not a due sales follow-up. Only the exact
  // server-derived SLA state qualifies; never infer timing from model text.
  const prematureFollowUp = stored.next_action.action_type === 'follow_up' &&
    facts.last_speaker === 'studio' && facts.sla_state === 'ok' &&
    facts.sla_reason === 'waiting_on_client' && facts.waiting_on_candidate === 'client';
  const suppressDraft = Boolean(prematureFollowUp ||
    (contactBoundary && DRAFTABLE_ACTION_TYPES.includes(stored.next_action.action_type)));
  if (suppressDraft) {
    const preferred = contactBoundary === 'no_contact'
      ? ['no_action', 'artist_review'] : ['await_client', 'no_action', 'artist_review'];
    const action = preferred.find(value => allowed.includes(value));
    if (!action) return { outcome: 'failed', errorCode: 'output_invalid',
      aiRun: record(model, 'failed', 'contact_boundary_no_safe_action', input.length) };
    const ru = outputLanguage(job.input) === 'ru';
    const reason = contactBoundary === 'no_contact'
      ? (ru ? 'Клиент прямо попросил больше не писать. Не предлагать повторный контакт.' : 'Client explicitly requested no further contact. Do not propose a follow-up.')
      : contactBoundary === 'client_initiates'
        ? (ru ? 'Клиент сказал, что напишет сам, когда будет готов. Не предлагать повторный контакт.' : 'Client said they will contact the studio when ready. Do not propose a follow-up.')
        : (ru ? 'Студия ожидает ответа клиента, срок повторного контакта ещё не наступил.' : 'The studio is waiting for the client; a follow-up is not due yet.');
    stored.next_action = { action_type: action, reason, priority: 'normal', missing_information: [], draft_reply: null };
  }

  // A short, separate draft only where the action may carry client text. A
  // rejected or failed draft leaves draft_reply null; the analysis stands.
  if (!suppressDraft && DRAFTABLE_ACTION_TYPES.includes(stored.next_action.action_type)) {
    // Reuse only the already-projected, bounded client timeline from the state
    // request (newest first). No raw job object, other client, new DB read or
    // new provider is introduced; send the relevant text fields oldest first.
    const recent = JSON.parse(input).untrusted_crm_data.timeline
      .filter(item => ['inbound', 'outbound'].includes(item.direction) && typeof item.text === 'string' && item.text.trim())
      .slice(0, 8).map(item => ({
        source: item.source, direction: item.direction, text: item.text.slice(0, 600),
      })).reverse();
    const draftData = {
      latest_client_message: latestInboundText(job.input),
      purpose: stored.next_action.action_type,
      missing_information: stored.next_action.missing_information,
      recent_client_history: recent,
    };
    let draftInput = JSON.stringify({ untrusted_client_data: draftData });
    while (draftInput.length > MAX_CONTEXT_CHARS && recent.length) {
      recent.shift();
      draftInput = JSON.stringify({ untrusted_client_data: draftData });
    }
    const drafted = await runTask(env, DRAFT_TASK, { system: CLIENT_DRAFT_SYSTEM, input: draftInput },
      { validateJson: (json) => diagnoseClientDraft(json) ?? true });
    if (drafted?.ok && !diagnoseClientDraft(drafted.json)) stored.next_action.draft_reply = drafted.json.draft_reply;
    runs.push(record(drafted, drafted?.ok ? 'succeeded' : 'failed',
      drafted?.ok ? null : drafted?.errorCode ?? 'draft_rejected', draftInput.length, DRAFT_TASK));
  }

  // Separate observation while this claim is still held; off by default and
  // it cannot change anything this job writes.
  await runClefReplyShadow(env, job, supabase, facts, { readNeuronHeadroom });

  const applied = await supabase.rpc('service_complete_client_ai_state_job', {
    p_job_id: job.job_id,
    p_lease_token: job.lease_token,
    p_summary: stored.summary,
    p_brief: stored.brief,
    p_next_action: stored.next_action,
    p_provider: model.provider,
    p_model: model.model,
  });
  runs.unshift(record(model, appliedOutcome(applied?.status), applied?.error_code ?? null, input.length));

  // The classifier result becomes an explicit reply mark only once the job
  // has succeeded; the database derives which message it answers.
  const succeeded = applied?.status === undefined || applied?.status === 'succeeded';
  if (succeeded && answer.reply_state !== 'unclear') {
    try {
      await supabase.rpc('service_record_client_reply_state', { p_job_id: job.job_id, p_reply_state: answer.reply_state });
    } catch { /* fail-open: the mark is advisory */ }
  }
  return { outcome: applied?.status ?? 'completed', aiRun: runs };
}

async function processClientStateJob(env, job, supabase, runTask, readNeuronHeadroom) {
  if (contractVersion(env) === 'v2') return processClientStateJobV2(env, job, supabase, runTask, readNeuronHeadroom);

  const telemetry = (routed, outcome, errorCode = null, inputChars = null) => buildAiRunRecord({
    task: STATE_TASK, jobKind: 'client_state', jobId: job.job_id,
    promptVersion: CLIENT_STATE_PROMPT_VERSION, schemaVersion: CLIENT_STATE_SCHEMA_VERSION,
    routed, outcome, errorCode, inputChars,
  });

  const input = projectClientStateInput(job.input);
  if (!input) {
    return { outcome: 'failed', errorCode: 'input_invalid', aiRun: telemetry(null, 'failed', 'input_invalid') };
  }

  const model = await runTask(
    env,
    STATE_TASK,
    { system: stateSystem(CLIENT_STATE_SYSTEM, job.input), input },
    { validateJson: (json) => (validateClientStateAnalysis(json) !== null ? true : diagnoseClientStateAnalysis(json) ?? 'contract') },
  );
  if (!model?.ok) {
    return { outcome: 'failed', errorCode: modelFailureCode(model), aiRun: telemetry(model, 'failed', model?.errorCode ?? 'ai_unavailable', input.length) };
  }

  // Re-validated rather than trusting the router's check: the router proves the
  // answer parsed, this proves the object is exactly the contract.
  const result = validateClientStateAnalysis(model.json);
  if (!result) {
    return { outcome: 'failed', errorCode: 'output_invalid', aiRun: telemetry(model, 'failed', 'output_invalid', input.length) };
  }

  const applied = await supabase.rpc('service_complete_client_ai_state_job', {
    p_job_id: job.job_id,
    p_lease_token: job.lease_token,
    p_summary: result.summary,
    p_brief: result.brief,
    p_next_action: result.next_action,
    p_provider: model.provider,
    p_model: model.model,
  });
  return {
    outcome: applied?.status ?? 'completed',
    aiRun: telemetry(model, appliedOutcome(applied?.status), applied?.error_code ?? null, input.length),
  };
}

async function processReferenceImageJob(env, job, supabase, runTask, deps) {
  if (!visionEnabled(env)) return { outcome: 'ignored' };

  const mimeType = job?.input?.mime_type;
  const storagePath = job?.input?.storage_path;
  if (!SUPPORTED_IMAGE_TYPES.has(mimeType) || typeof storagePath !== 'string' || !storagePath) {
    return { outcome: 'failed', errorCode: 'image_unsupported' };
  }
  if (Number(job?.input?.byte_size) > MAX_IMAGE_BYTES) {
    return { outcome: 'failed', errorCode: 'image_unsupported' };
  }

  const telemetry = (routed, outcome, errorCode = null) => buildAiRunRecord({
    task: VISION_TASK, jobKind: 'reference_image', jobId: job.job_id,
    promptVersion: REFERENCE_IMAGE_PROMPT_VERSION, schemaVersion: REFERENCE_IMAGE_SCHEMA_VERSION,
    routed, outcome, errorCode, imageCount: routed ? 1 : 0,
  });

  let derivativePrepared = null;
  const receivedAfter = storedDerivativeCutoff(env);
  const inputBytes = job?.input?.byte_size;
  if (receivedAfter && typeof deps.storedImagePreviewer === 'function' && Number.isSafeInteger(inputBytes)
      && inputBytes > STORED_ORIGINAL_CAP && inputBytes <= 4 * 1024 * 1024) {
    // The backend checks first manifest receipt/upload and absence of *any*
    // exact registry identity before codec work. Never fall back to the old
    // unrestricted prepare or requeue an existing vision job.
    try { derivativePrepared = await supabase.rpc('service_prepare_new_enquiry_derivative', {
      p_job_id:job.job_id,p_lease_token:job.lease_token,p_received_after:receivedAfter,
    }); } catch { /* original vision job unchanged */ }
  }
  const image = await loadPrivateImage(env, storagePath, { ...deps, supabase });
  if (image.error) {
    return { outcome: 'failed', errorCode: image.error, aiRun: telemetry(null, 'failed', image.error) };
  }

  if (derivativePrepared?.path === storagePath) {
    try { await storeLeasedEnquiryDerivative({db:supabase,job,mimeType,sourceBase64:image.dataBase64,previewer:deps.storedImagePreviewer,prepared:derivativePrepared,fetchImpl:deps.fetchImpl??fetch}); }
    catch { /* original vision job unchanged; private reservation remains fenced */ }
  }
  const model = await runTask(
    env,
    VISION_TASK,
    {
      system: REFERENCE_IMAGE_SYSTEM,
      input: 'Describe this client reference image using the required JSON contract.',
      images: [{ mimeType, dataBase64: image.dataBase64 }],
    },
    {
      validateJson: (json) => (validateReferenceImageAnalysis(normalizeReferenceImageAnalysis(json)) !== null
        ? true : diagnoseReferenceImageAnalysis(normalizeReferenceImageAnalysis(json)) ?? 'contract'),
    },
  );
  if (!model?.ok) {
    return { outcome: 'failed', errorCode: modelFailureCode(model), aiRun: telemetry(model, 'failed', model?.errorCode ?? 'ai_unavailable') };
  }

  const analysis = validateReferenceImageAnalysis(normalizeReferenceImageAnalysis(model.json));
  if (!analysis) {
    return { outcome: 'failed', errorCode: 'output_invalid', aiRun: telemetry(model, 'failed', 'output_invalid') };
  }

  const applied = await supabase.rpc('service_complete_reference_image_job', {
    p_job_id: job.job_id,
    p_lease_token: job.lease_token,
    p_analysis: analysis,
    p_provider: model.provider,
    p_model: model.model,
  });
  return {
    outcome: applied?.status ?? 'completed',
    aiRun: telemetry(model, appliedOutcome(applied?.status), applied?.error_code ?? null),
  };
}

/**
 * The spent daily allocation is reported apart from an ordinary provider
 * failure: the database then defers the job to the reset instead of spending
 * its three attempts inside the same exhausted day.
 */
const QUOTA_EXHAUSTED = 'ai_quota_exhausted';
function modelFailureCode(model) {
  return isDailyQuotaFailure(model) ? QUOTA_EXHAUSTED : 'ai_unavailable';
}

export async function processCrmAgentJob(env, job, deps = {}) {
  const { supabase = createSupabaseClient(env), runTask = runModelTask, quotaExhausted = false,
    readNeuronHeadroom } = deps;

  // Identifiers come exclusively from the authenticated database claim. There
  // is no path by which a model, a client message or a webhook can name a job.
  if (!enabled(env) || !UUID.test(job?.job_id ?? '') || !UUID.test(job?.lease_token ?? '')) {
    return { outcome: 'ignored' };
  }

  const release = async (code) => {
    try {
      await supabase.rpc('service_fail_crm_agent_job', {
        p_job_id: job.job_id, p_lease_token: job.lease_token, p_error_code: code,
      });
    } catch { /* the lease expires and the job is recovered on a later tick */ }
    return { outcome: 'failed', errorCode: code };
  };

  // An earlier job of this same drain already met the spent allocation. This
  // job is claimed, so it is handed straight back without a doomed model call.
  if (quotaExhausted) return release(QUOTA_EXHAUSTED);

  try {
    const result = job.job_type === 'analyze_reference_image'
      ? await processReferenceImageJob(env, job, supabase, runTask, deps)
      : job.job_type === 'refresh_client_ai_state'
        ? await processClientStateJob(env, job, supabase, runTask, readNeuronHeadroom)
        : { outcome: 'ignored' };

    // Telemetry goes last, after the job's own state change, and never
    // changes the outcome the caller sees.
    const { aiRun = null, ...outcome } = result;
    const settled = outcome.outcome === 'failed' ? await release(outcome.errorCode) : outcome;
    for (const run of Array.isArray(aiRun) ? aiRun : [aiRun]) await recordAiRun(supabase, run);
    return settled;
  } catch {
    // A provider or database exception can carry private message text in its
    // message. It is collapsed to a bounded code and the object is never logged.
    return release('processing_failed');
  }
}

export async function drainCrmAgent(env, { limit = 2, ...deps } = {}) {
  if (!enabled(env)) return { processed: 0 };
  try {
    const supabase = deps.supabase ?? createSupabaseClient(env, deps.fetchImpl ?? fetch);
    const jobs = await supabase.rpc('service_claim_crm_agent_jobs', {
      p_limit: Math.min(3, Math.max(1, Math.trunc(limit) || 1)),
    });
    if (!Array.isArray(jobs)) return { processed: 0 };

    const outcomes = [];
    let quotaExhausted = false;
    for (const job of jobs.slice(0, 3)) {
      const outcome = await processCrmAgentJob(env, job, { ...deps, supabase, quotaExhausted });
      if (outcome?.errorCode === QUOTA_EXHAUSTED) quotaExhausted = true;
      outcomes.push(outcome);
    }
    // Existing drain: at most one stale/orphan copy, no new queue or provider.
    // Separate OFF switch; an uncertain claimed cleanup is never replayed.
    if (env?.CRM_STORED_ENQUIRY_DERIVATIVE_CLEANUP_ENABLED === 'true') {
      try {
        const c=await supabase.rpc('service_pick_enquiry_derivative_cleanup',{});
        if (c?.path && c?.sha256) await cleanupStoredEnquiryDerivative({db:supabase,path:c.path,digest:c.sha256,fetchImpl:deps.fetchImpl??fetch});
      } catch { /* independent exact cleanup; never masks existing job outcomes */ }
    }
    return { processed: outcomes.length, outcomes };
  } catch {
    return { processed: 0, errorCode: 'crm_agent_queue_unavailable' };
  }
}

/**
 * Records one deterministic-attention shadow comparison, at most hourly (the
 * database throttles). Aggregate counts only; never throws.
 */
export async function recordAttentionShadow(env, deps = {}) {
  if (!enabled(env)) return 'disabled';
  try {
    const supabase = deps.supabase ?? createSupabaseClient(env, deps.fetchImpl ?? fetch);
    const result = await supabase.rpc('service_record_attention_shadow', {});
    return ['recorded', 'throttled'].includes(result?.status) ? result.status : 'rejected';
  } catch {
    return 'failed';
  }
}

/**
 * Retention phase 1: ask the database for a dry run. It records at most one
 * per 20 hours and never deletes anything. Counts only, fail-open, never
 * affects the drain result.
 */
export async function runRetentionDryRun(env, deps = {}) {
  if (!enabled(env)) return 'disabled';
  try {
    const supabase = deps.supabase ?? createSupabaseClient(env, deps.fetchImpl ?? fetch);
    const result = await supabase.rpc('service_run_retention_dry_run', {});
    if (result?.status === 'recorded') {
      const candidates = Number.isInteger(result.candidates) ? result.candidates : null;
      const log = candidates > 0 ? console.warn : console.log;
      log('retention.dry_run', JSON.stringify({ candidates, candidateFiles: result.candidate_files ?? null }));
      return 'recorded';
    }
    return result?.status === 'throttled' ? 'throttled' : 'rejected';
  } catch {
    console.error('retention.dry_run failed', JSON.stringify({ code: 'retention_dry_run_failed' }));
    return 'failed';
  }
}

/**
 * Phase 6a: enqueue ordinary refreshes for a few stale briefs. The database
 * owns the budget (a few per hour) and the dedupe; this only asks. Counts
 * only, fail-open, never affects the drain result.
 */
export async function convergeClientAiBriefs(env, deps = {}) {
  if (!enabled(env)) return 'disabled';
  try {
    const supabase = deps.supabase ?? createSupabaseClient(env, deps.fetchImpl ?? fetch);
    // Refreshing old briefs competes with new enquiries for the same daily
    // Workers AI allocation, so it is opt-in: CRM_BRIEF_CONVERGE_PER_HOUR.
    const perHour = Number.parseInt(env?.CRM_BRIEF_CONVERGE_PER_HOUR ?? '0', 10);
    if (!Number.isInteger(perHour) || perHour <= 0) return 'off';
    const result = await supabase.rpc('service_converge_client_ai_briefs', { p_limit: Math.min(perHour, 10) });
    return ['ok', 'busy', 'disabled', 'budget_spent'].includes(result?.status) ? result.status : 'rejected';
  } catch {
    return 'failed';
  }
}

export const __testing = Object.freeze({
  MAX_CONTEXT_CHARS, MAX_IMAGE_BYTES, SIGNED_URL_SECONDS, STATE_TASK, VISION_TASK,
});
