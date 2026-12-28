# Clef 2 reply-state candidate, inactive

The exact approved synthetic benchmark (15 cases, all three models compared on the same cases) found:
- Clef 2: 15/15, no false suppression or false unnecessary reply on 5 closure cases, 3 intended abstentions, p50 181 ms/p95 536 ms, 7615 input tokens/zero output.
- GLM 4.7 Flash: 11/15, three unsafe suppressions (new details, ambiguity, standalone emoji), no abstentions.
- Clef Flash: 5/15 correct, 13 abstentions, no unsafe suppression.
- The actual first Gemma response used a different returned model identity and is not comparable. The current configured Llama alias had no current official REST schema/rate readback; no substitution was made.
- Only 15 synthetic cases, not a production acceptance or validated real-message error rate. No model changes are authorized.

The typed decision contract is now a pure reusable candidate module. The existing synthetic evaluator imports the same literal policy, questions and strict decoder; this is not a second model execution loop. A pure selection seam demonstrates opt-in **shadow** only, preserving incumbent writer outcome even on candidate disagreement, malformed result or stale admission. There is no Worker entrypoint import, environment flag, live invocation, migration, external call, or change to the existing CRM writer/brief/summary/draft pipeline.

## Before real shadow use
- Finish the existing protected Calendar/T09 source freeze and reaction identity correction. Do not add unrelated migrations to these batches.
- A future source slice must positively admit an exact current inbound text event from the existing DB writer claim (artist, client, conversation, channel, immutable integration account/event ID, job admission epoch/watermark). Do not infer identity from timestamps, missing reaction metadata or a generic job. Reaction-only/replay never creates a new model decision; remove/replace and changed message invalidates stale evidence.
- Project only bounded, necessary current conversation text and server workflow facts; no identities, assets, arbitrary input, other conversations or unrelated CRM fields to the decision model. Use the existing Workers AI binding, no new outside provider. Exact request shaping will need independent review because the synthetic fixture omits real data.
- Preserve the existing generative CRM brief and its model attribution. The current reply RPC only stores a job ID + label and the brief model lives on client_ai_state. Do not misattribute Clef verdicts to the incumbent brief model. Add a separately scoped inert shadow evidence/provenance contract (model ID, contract version, exact event and admission epoch, bounded outcome) under normal reviewed migration order before any production candidate use.
- Gate paid/shared daily Neuron allowance before each invocation, one call per eligible exact event, no retries/fallback. On missing/invalid result or timeout, shadow is unclear and never hides a message, cancels a reminder or sends anything. Existing incumbent remains unchanged in shadow. No production AI flag or approval inferred from this source.

## Additive enquiry/request candidate (not measured)

The historical 15-case reply-only benchmark, decoder, questions and reported scores remain byte-for-byte unchanged. A separately versioned proposal returns a six-question plan (the original two reply questions alongside four new independent typed enquiry questions) for one future admitted text request. This combined prompt and enquiry thresholds are **not** validated by the historical result; offline fixtures only test the selection/decoding contract. Future combined-call accuracy and actual cost must be measured separately before rollout.

The new axis distinguishes explicit new enquiries (including existing clients starting a new project), actionable existing-project requests (not a new lead), potential enquiries, clearly routine/non-enquiry and review. Ambiguous, invalid, contradictory or missing evidence produces review; no reply score is re-scored. Verified provider reaction metadata is an upstream fact and does not admit a model call; standalone emoji text is still text. Unknown event kind is review, not a reaction. No decision changes incumbent reply handling, closes messages, creates cards/leads or invokes any runtime/provider. The source remains default off and only an exact current upstream claim can opt into shadow. The new enquiry output is evidence for a future separate review, not admission, business automation or an instruction to any writer.

The authoritative relationship fact must travel with the exact event/admission in a future request: `new_contact` means a verified identity with no existing client relationship; `known_client` means a verified existing relationship; missing/untrusted relationship is `unknown`. This is not an inference from a greeting or from a missing client record. A simple greeting or general studio/work/location question from a new contact is potential enquiry; an ordinary greeting from a known client is not automatically a new enquiry; a location question for an existing booking is an existing request. Unknown relationship forces enquiry review independently of reply scoring; an unadmitted account/event receives no plan at all.

## Shadow runtime (source only, off)

`processClientStateJobV2` calls `runClefReplyShadow` while the job claim is still held. It does nothing unless all of these are on: Worker variable `CLEF_REPLY_SHADOW=shadow`, the reply-writer admission (`writer_since`), and `clef_reply_shadow_admission.daily_call_limit > 0` (0 to 200, default 0). Evidence lives in `crm_private.clef_reply_shadow_evidence` with its own model and contract; no consumer reads it, and the incumbent brief, `p_provider`, `p_model` and reply mark are unchanged.

A message is eligible only if it is the latest inbound text, at most 2000 characters, bound by this job's writer claim, with the account recorded at ingestion. It is reserved once, before the call. One call, 3 s timeout, no retry or fallback; an invalid or late answer is stored as `unclear` / `review`.

Before switching it on:
1. Release 20261227150000 and 20261227160000 through the protected database path.
2. Verify that the Neuron allowance covers the cap, or that the owner accepts paid overage. The daily cap limits calls, not money, and Workers Paid does not stop at the free allowance.
3. Admit the writer, then set a small cap, then the Worker variable.

Acceptance before any replacement is proposed, measured on recorded shadow rows against the artist's own judgement: zero `no_reply_needed` where a reply was owed, zero `no_new_enquiry` for a new or potential enquiry, the share of `invalid` and `stale`, p95 latency and actual Neurons. A replacement is a separate reviewed change: only `recorded` + `classified` rows with a matching identity may count; invalid, abstained, stale, missing or timed out never suppresses. Today, reminder and attention switches stay off.

Rollback: unset the variable, or set the cap to 0. No data the CRM shows depends on these tables.
