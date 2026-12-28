# ADR 0008: one deterministic next-action authority per enquiry or project

Status: proposed, documentation only. No code, migration, flag or runtime change.

Source revision: `f2f12b328dd4c13f2b9c464d9302c103ceb86fbd` on
`agent/platform-telegram-self-service`. Every anchor in this ADR and in
`specs/next-action-authority/` refers to that revision.

## Context

The CRM answers "what happens next with this client" in several places, and
they can disagree:

| Answer | Source | Granularity |
|---|---|---|
| Today rows, server | `crm_private.pulse_items`, `supabase/migrations/20261116113000_today_next_session_missing.sql:42-377` | mixed: conversation, client, project, session |
| Today rows, browser fallback | `summariseToday`, `admin/src/lib/today-workspace.ts:212-477` | mixed, with fewer kinds |
| Enquiry page | `nextEnquiryAction`, `admin/src/lib/enquiry-next-action.ts:17-78` | enquiry |
| AI recommendation | `client_ai_next_actions`, `20260910160000_crm_agent_client_ai.sql:370-418` | one open row per artist and client |
| Allowed actions | `attention_allowed_actions`, `20260924080000_confirm_booking_invariant.sql:81-108` | client |

The facts exist. What is missing is one rule set that turns them into one
answer for each piece of work and says which event it rests on. The audit in
`specs/next-action-authority/spec.md` lists the consequences, chiefly that one
project's follow-up or paid deposit can silence another project.

Reply actionability (#1639) already gives an exact-message answer for a
conversation. This ADR builds on it and does not replace it. Two of its inputs are
weaker than an authority needs: a reply is matched by time only, and a personal
mark hides later messages.

## Decision

1. **SQL decides.** One read-only resolver computes the next action from
   current rows. The browser, Telegram, the enquiry page and any model display
   or comment on its answer; none computes a second one.
2. **The unit is a piece of work, not a client.** A unit is an enquiry with its
   converted project, a project without an enquiry, or a conversation that
   cannot be assigned to exactly one of them. Every unit belongs to one artist.
3. **Each unit holds obligations; one is primary.** Lower-ranked obligations
   stay in the response and in the expansion. Nothing is dropped by ranking.
4. **Six states:** `artist_turn`, `client_turn`, `ready` (`booking` or
   `deposit`), `snoozed`, `closed`, `needs_review`.
5. **Every answer names its basis:** the exact message or record, its time,
   provider account, rule code and evidence kind. No basis means
   `needs_review`.
6. **Time order is not proof.** A later reply, an existing project, an `accepted`
   status or a promise in a chat does not by itself close a message, make a unit
   ready or pass the turn to the client. That takes exact evidence or a recorded
   operator decision.
7. **Uncertainty is visible.** Missing, ambiguous, stale or contradictory
   evidence gives `needs_review`. It never hides a unit, claims a client is
   waiting, or sends a reminder. A personal (`not_crm`) mark covers routine chat
   only; a possible new request in that chat is shown for review.
8. **Operator overrides are append-only and versioned.** Each has a reason,
   author, time and the basis it was made against. A superseding event ends it.
9. **Computed at read time.** No stored state, job, trigger or notification.
   Only overrides are stored.
10. **Models stay in shadow.** Model evidence may be compared with the answer. It
   is not an input, a tie-breaker or a reason to call a provider.
11. **Today does not change** until the validation gate in
    `specs/next-action-authority/plan.md` passes and the owner approves it.

## Alternatives rejected

- **Extend `pulse_items`.** It is a list of alerts and has no row for a quiet
  unit. Changing it would also change live Today and Telegram before validation.
- **Promote `client_ai_next_actions`.** It has one open row per client and is
  written by a model, so it can neither hold two projects nor be deterministic.
- **Store a state column on enquiries and projects.** Every writer would have to
  maintain it, and a late message or reaction would leave it wrong. Reconsider
  only if the measured read cost fails the budget in slice S2.
- **Use enquiry status as the turn.** `reviewing` is set by any outbound contact
  (`20260928160000_enquiry_reviewing_on_contact.sql:61-101`), for every new
  enquiry of that client and artist. It records contact, not whose turn it is.

## Consequences

- Separate projects for one client become separate answers. The client still
  occupies one row, with the rest behind a count.
- `needs_review` will be common at first, because old replies have no exact
  evidence and nobody recorded whose turn it was. These cases form a separate "To
  confirm" group, one per conversation, and are measured in shadow first.
- It stays common until CRM sends record what the author had seen and operators
  record the next step. Provider-app replies will always need an attestation.
- Today, the enquiry page and Telegram can later drop their own rules (S6).
- The rule set needs a version, so that a rule change is never mistaken for a
  data change.

## Related

- `specs/next-action-authority/spec.md`: audit, decision table, acceptance matrix
- `specs/next-action-authority/plan.md`: slices, ACL, rollout, rollback
- `specs/1639-reply-actionability/spec.md`: reply semantics this depends on
- `specs/crm-ai-architecture/decision-layer.md`: model boundary this keeps
