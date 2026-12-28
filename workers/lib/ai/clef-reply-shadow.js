// Shadow-only Clef 2 observation beside the current client-state writer.
//
// Off unless CLEF_REPLY_SHADOW is exactly 'shadow', and then only for an event
// the database reserves. One call, no retry, no fallback. It returns nothing
// to the caller and never throws: the job's own result cannot depend on it.

import {
  CLEF_ENQUIRY_CONTRACT, CLEF_REPLY_MODEL, clefReplyEnquiryPlan, selectClefReplyEnquiryShadow,
} from './clef-reply-state-candidate.js';

// Well inside the job lease; a slow answer is recorded as invalid.
const TIMEOUT_MS = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELATIONSHIPS = new Set(['new_contact', 'known_client', 'unknown']);

const validReservation = (claim) => claim?.status === 'reserved'
  && typeof claim.message_id === 'string' && UUID.test(claim.message_id)
  && RELATIONSHIPS.has(claim.relationship)
  && typeof claim.has_upcoming_booking === 'boolean'
  && Array.isArray(claim.turns) && claim.turns.length >= 1 && claim.turns.length <= 5
  && claim.turns.every((turn) => ['client', 'studio'].includes(turn?.speaker)
    && typeof turn.text === 'string' && turn.text.trim() && turn.text.length <= 2000)
  && claim.turns.at(-1).speaker === 'client';

export async function runClefReplyShadow(env, job, supabase, facts, { timeoutMs = TIMEOUT_MS } = {}) {
  if (env?.CLEF_REPLY_SHADOW !== 'shadow' || typeof env?.AI?.run !== 'function') return;
  try {
    const claim = await supabase.rpc('service_reserve_clef_reply_shadow', {
      p_job_id: job.job_id, p_lease_token: job.lease_token,
    });
    if (!validReservation(claim)) return;
    const admitted = {
      mode: 'shadow', admitted: true, currentExactEvent: true, eventKind: 'inbound_text',
      relationship: claim.relationship,
    };
    const plan = clefReplyEnquiryPlan(admitted);
    let candidateResult = null;
    let timer;
    try {
      candidateResult = await Promise.race([
        env.AI.run(plan.model, {
          model: plan.model.split('/').at(-1),
          state: {
            relationship: plan.relationship,
            has_upcoming_booking: claim.has_upcoming_booking,
            workflow_stage: facts?.workflow_stage ?? 'unknown',
            waiting_on_candidate: facts?.waiting_on_candidate ?? 'unknown',
            turns: claim.turns.map(({ speaker, text }) => ({ speaker, text })),
          },
          questions: plan.questions,
        }),
        new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, null); }),
      ]);
    } catch { /* recorded as invalid below */ } finally { clearTimeout(timer); }
    const { shadow } = selectClefReplyEnquiryShadow({ ...admitted, candidateResult });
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
