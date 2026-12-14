# Handoff to Opus: PR #1630, authorization lifecycle

2026-12-14. Implementation HEAD: 681f85b5c47e4a1241b9844c0311e02a3bedd004. The follow-up commit changes regression coverage and this handoff only. No provider or migration changes. PR remains draft; no release, real messages, WhatsApp changes or reviewer request.

## Coverage added

Existing 407 tests cover initial manual confirmation, proposed-to-confirmed, cancellation/supersession, epoch disable/restart, late payment and provider handoff. They did not cover the authority marker across scope change, cancellation/reopen or same-client reschedule.

New rollback-only pgTAP 408_manual_confirmation_authority_lifecycle.sql: 22/22 on clean local ordered schema, no provider calls.
- Same-client project-only reassignment deletes authority, blocks old card and does not revive authorization on restoring the original project.
- Client reassignment with matching project deletes authority, blocks old recipient card and does not restore authorization on reverting identity.
- Cancellation deletes authority; public status RPC rejects cancelled-to-confirmed (42501). Synthetic privileged restoration to confirmed is ineligible. Synthetic restoration to proposed followed by real authenticated confirmation mints a fresh marker and exactly one new eligible card. These internal writes are defensive fixtures, not a newly supported reopen operation.
- Real authenticated reschedule of same client/project retains exact marker, invalidates old version, withdraws old email job and makes one new eligible card.

## Confirmed emergency-stop boundary (carry into release assessment)

Prior evidence at implementation HEAD: Resend 24/24, Instagram 75/75, pgTAP 407 83/83, actual Worker/local PostgreSQL with mocked providers 10/10; prior hosted CI green. Not rerun for this tests-only commit.

Stop/restart committed before the final database authorization prevents POST; old activation epoch does not become valid again. Once the final successful database decision is computed and its response is in flight, a subsequent stop cannot retract that decision or an already handed-off external request. Two explicit integration boundary cases demonstrated one mock POST per provider in that window. Acknowledged acceptance is retained; lost response stays uncertain, not falsely classified as cancelled/unsent; no automatic replay. Instagram may reclaim a definitively blocked job under its bounded retry policy but the old epoch remains ineligible. Do not describe this as an atomic zero-POST guarantee after stop. See evidence.md for reproduction and residual limitations.

No release authorization implied. Retain existing independent review gate. Do not request duplicate review or start WhatsApp/provider actions on the basis of this handoff.
