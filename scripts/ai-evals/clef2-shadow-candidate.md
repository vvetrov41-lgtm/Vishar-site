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
