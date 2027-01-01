// Shadow-only Clef 2 observation beside the current client-state writer.
//
// Off unless CLEF_REPLY_SHADOW is exactly 'shadow', 'pilot', or 'paid_v41'. 'shadow' also
// needs a proven reading of the shared account's Neuron usage, which does not
// exist yet (clef-account-usage.js), so it makes no call. 'pilot' needs no
// reading: the owner's separate, finite database admission caps it instead.
// paid_v41 uses a distinct fixed finite admission; it does not reset the old pilot.
// Either way the database reserves the event first. One call, no retry, no
// fallback.
// It returns nothing to the caller and never throws: the job's own result cannot
// depend on it.

import {
  CLEF_ENQUIRY_CONTRACT, CLEF_REPLY_MODEL, clefReplyEnquiryPlan, selectClefReplyEnquiryShadow, pendingStudioFollowup,
} from './clef-reply-state-candidate.js';
import { explicitClientContactBoundary } from '../crm-agent.js';
import { accountNeuronReader, hasNeuronHeadroom } from './clef-account-usage.js';

// Well inside the job lease; a slow answer is recorded as invalid.
const TIMEOUT_MS = 3000;
// Published price (Workers AI pricing page, read 2026-12-28).
const NEURONS_PER_M_INPUT = 21818;
// The request size is our own bound; it is not what the vendor caps billing at.
// The worst case per call is the published context window, output being free,
// and the database reserves the same number before the call.
export const MAX_REQUEST_BYTES = 16_384;
const CONTEXT_TOKENS = 65_536;
export const MAX_CALL_NEURONS = Math.ceil(CONTEXT_TOKENS * NEURONS_PER_M_INPUT / 1e6);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELATIONSHIPS = new Set(['new_contact', 'known_client', 'existing_enquiry', 'unknown']);

const validReservation = (claim) => claim?.status === 'reserved'
  && typeof claim.message_id === 'string' && UUID.test(claim.message_id)
  && RELATIONSHIPS.has(claim.relationship)
  && typeof claim.context_complete === 'boolean'
  && Number.isInteger(claim.dispatch_within_ms) && claim.dispatch_within_ms > 0 && claim.dispatch_within_ms <= 2000
  && typeof claim.has_upcoming_booking === 'boolean' && typeof claim.has_confirmed_booking === 'boolean'
  && typeof claim.deposit_outstanding === 'boolean' && typeof claim.has_pending_booking === 'boolean'
  && typeof claim.has_open_follow_up === 'boolean'
  && Array.isArray(claim.turns) && claim.turns.length >= 1 && claim.turns.length <= 5
  && claim.turns.every((turn) => ['client', 'studio'].includes(turn?.speaker)
    && typeof turn.text === 'string' && turn.text.trim() && turn.text.length <= 2000)
  && claim.turns.at(-1).speaker === 'client';

export async function runClefReplyShadow(env, job, supabase, facts,
  { readNeuronHeadroom = accountNeuronReader(env), timeoutMs = TIMEOUT_MS, now = Date.now } = {}) {
  const pilot = env?.CLEF_REPLY_SHADOW === 'pilot';
  const paidV41 = env?.CLEF_REPLY_SHADOW === 'paid_v41';
  if ((!pilot && !paidV41 && env?.CLEF_REPLY_SHADOW !== 'shadow') || typeof env?.AI?.run !== 'function') return;
  try {
    // Before the reservation, so a refusal spends neither the event nor the cap.
    if (!pilot && !paidV41) {
      if (typeof readNeuronHeadroom !== 'function') return;
      if (!hasNeuronHeadroom(await readNeuronHeadroom(), MAX_CALL_NEURONS, now())) return;
    }
    // Measured from before the request, so it cannot outlast the database's own.
    const asked = now();
    const reserve = paidV41 ? 'service_reserve_clef_reply_shadow_paid_v41'
      : pilot ? 'service_reserve_clef_reply_shadow_residual' : 'service_reserve_clef_reply_shadow';
    const claim = await supabase.rpc(reserve, {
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
        has_confirmed_booking: claim.has_confirmed_booking,
        has_pending_booking: claim.has_pending_booking,
        deposit_outstanding: claim.deposit_outstanding,
        has_open_follow_up: claim.has_open_follow_up,
        workflow_stage: facts?.workflow_stage ?? 'unknown',
        waiting_on_candidate: facts?.waiting_on_candidate ?? 'unknown',
        turns: claim.turns.map(({ speaker, text }) => ({ speaker, text })),
      },
      questions: plan.questions,
    };
    // Oldest turns go first when the request is too large; what is left is then
    // incomplete context. A current message that still does not fit is not sent.
    const size = () => new TextEncoder().encode(JSON.stringify(request)).length;
    let contextComplete = claim.context_complete;
    while (request.state.turns.length > 1 && size() > MAX_REQUEST_BYTES) {
      request.state.turns.shift();
      contextComplete = false;
    }
    if (size() > MAX_REQUEST_BYTES) return;
    // Too late for the lease or the pilot the reservation was made under: no
    // call, and the reservation stays spent.
    if (now() - asked >= claim.dispatch_within_ms) return;
    let candidateResult = null;
    let timer;
    try {
      candidateResult = await Promise.race([
        env.AI.run(plan.model, request),
        new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, null); }),
      ]);
    } catch { /* recorded as invalid below */ } finally { clearTimeout(timer); }
    const { shadow } = selectClefReplyEnquiryShadow({
      ...admitted, text: claim.turns.at(-1).text, confirmedBooking: claim.has_confirmed_booking,
      contextComplete, candidateResult,
      authoritativeContextIncomplete: claim.context_complete === false,
      terminalBookingClosureProven: claim.terminal_booking_closure_proven === true,
      studioFollowupPending: claim.has_open_follow_up || pendingStudioFollowup(request.state.turns),
      clientInitiates: explicitClientContactBoundary(
        [{ source: 'communication', direction: 'inbound', text: claim.turns.at(-1).text }]) === 'client_initiates',
      openObligation: claim.has_upcoming_booking || claim.has_confirmed_booking || claim.has_pending_booking
        || claim.deposit_outstanding || claim.has_open_follow_up,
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
