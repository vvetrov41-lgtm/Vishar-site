// Shadow-only Clef 2 observation beside the current client-state writer.
//
// Off unless CLEF_REPLY_SHADOW is exactly 'shadow', a fresh reading of the
// shared account's Neuron usage leaves room, and the database reserves the
// event. Nothing in this repository can read that usage, so no caller supplies
// the reader and no call is made. One call, no retry, no fallback. It returns nothing
// to the caller and never throws: the job's own result cannot depend on it.

import {
  CLEF_ENQUIRY_CONTRACT, CLEF_REPLY_MODEL, clefReplyEnquiryPlan, selectClefReplyEnquiryShadow,
} from './clef-reply-state-candidate.js';

// Well inside the job lease; a slow answer is recorded as invalid.
const TIMEOUT_MS = 3000;
// Published price and allocation (Workers AI pricing page, read 2026-12-28).
// The allocation is shared by the whole account, and Workers Paid bills past it.
const NEURONS_PER_M_INPUT = 21818;
const FREE_DAILY_NEURONS = 10000;
// Left for the other Workers AI users of the same account.
const OTHER_TRAFFIC_RESERVE = 5000;
// No request this module can build is larger: at most 4400 characters of turns
// plus the fixed questions. A byte is counted as a whole token, with a margin
// for the model's own template. An estimate, not a measured bill.
export const MAX_REQUEST_BYTES = 48_000;
export const MAX_CALL_NEURONS = Math.ceil((MAX_REQUEST_BYTES + 1024) * NEURONS_PER_M_INPUT / 1e6);
const PROOF_MAX_AGE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELATIONSHIPS = new Set(['new_contact', 'known_client', 'unknown']);

const validReservation = (claim) => claim?.status === 'reserved'
  && typeof claim.message_id === 'string' && UUID.test(claim.message_id)
  && RELATIONSHIPS.has(claim.relationship)
  && typeof claim.has_upcoming_booking === 'boolean' && typeof claim.has_confirmed_booking === 'boolean'
  && Array.isArray(claim.turns) && claim.turns.length >= 1 && claim.turns.length <= 5
  && claim.turns.every((turn) => ['client', 'studio'].includes(turn?.speaker)
    && typeof turn.text === 'string' && turn.text.trim() && turn.text.length <= 2000)
  && claim.turns.at(-1).speaker === 'client';

// Absent, unreadable, stale, from another UTC day or short of room: no call.
const hasHeadroom = (proof, now) => proof?.source === 'cloudflare_account_usage'
  && Number.isFinite(proof.usedNeurons) && proof.usedNeurons >= 0
  && Number.isFinite(proof.observedAt) && proof.observedAt <= now && now - proof.observedAt <= PROOF_MAX_AGE_MS
  && new Date(proof.observedAt).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10)
  && proof.usedNeurons + MAX_CALL_NEURONS + OTHER_TRAFFIC_RESERVE <= FREE_DAILY_NEURONS;

export async function runClefReplyShadow(env, job, supabase, facts,
  { readNeuronHeadroom, timeoutMs = TIMEOUT_MS, now = Date.now } = {}) {
  if (env?.CLEF_REPLY_SHADOW !== 'shadow' || typeof env?.AI?.run !== 'function') return;
  try {
    // Before the reservation, so a refusal spends neither the event nor the cap.
    if (typeof readNeuronHeadroom !== 'function') return;
    if (!hasHeadroom(await readNeuronHeadroom(), now())) return;
    const claim = await supabase.rpc('service_reserve_clef_reply_shadow', {
      p_job_id: job.job_id, p_lease_token: job.lease_token,
    });
    if (!validReservation(claim)) return;
    const admitted = {
      mode: 'shadow', admitted: true, currentExactEvent: true, eventKind: 'inbound_text',
      relationship: claim.relationship,
    };
    const plan = clefReplyEnquiryPlan(admitted);
    const request = {
      model: plan.model.split('/').at(-1),
      state: {
        relationship: plan.relationship,
        has_upcoming_booking: claim.has_upcoming_booking,
        workflow_stage: facts?.workflow_stage ?? 'unknown',
        waiting_on_candidate: facts?.waiting_on_candidate ?? 'unknown',
        turns: claim.turns.map(({ speaker, text }) => ({ speaker, text })),
      },
      questions: plan.questions,
    };
    if (new TextEncoder().encode(JSON.stringify(request)).length > MAX_REQUEST_BYTES) return;
    let candidateResult = null;
    let timer;
    try {
      candidateResult = await Promise.race([
        env.AI.run(plan.model, request),
        new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, null); }),
      ]);
    } catch { /* recorded as invalid below */ } finally { clearTimeout(timer); }
    const { shadow } = selectClefReplyEnquiryShadow({
      ...admitted, text: claim.turns.at(-1).text, confirmedBooking: claim.has_confirmed_booking, candidateResult,
    });
    await supabase.rpc('service_record_clef_reply_shadow', {
      p_job_id: job.job_id,
      p_lease_token: job.lease_token,
      p_message_id: claim.message_id,
      p_model: CLEF_REPLY_MODEL,
      p_contract: CLEF_ENQUIRY_CONTRACT,
      p_reply_state: shadow.replyState,
      p_reply_status: shadow.replyStatus,
      p_enquiry_state: shadow.enquiryState,
      p_enquiry_status: shadow.enquiryStatus,
    });
  } catch { /* observation only */ }
}
