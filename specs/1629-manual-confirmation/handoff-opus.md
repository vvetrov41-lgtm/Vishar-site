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

## Rollback readiness rehearsal — 2026-12-14

**Verdict: BLOCKED by one rollback-specific lifecycle defect. No production release or rollback performed.**

Exact candidate tested: [a993db2e44516af6214ed976eed7b4ad82d59063](https://github.com/vvetrov41-lgtm/Vishar-site/commit/a993db2e44516af6214ed976eed7b4ad82d59063). Current remote integration base (verified ls-remote): [5424b6bf751f32ee407e01fed69f603c497b8ca2](https://github.com/vvetrov41-lgtm/Vishar-site/commit/5424b6bf751f32ee407e01fed69f603c497b8ca2). Previous Worker/UI extracted from that exact git tree, with byte checks of relevant source files and identical admin package/lockfile. Candidate Worker/UI/migration unchanged since 681f85b5; no duplicate local current-provider suite. [Exact-head CRM CI](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/49207253585) and [Gmail CI](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/49207253684) successful; [prior actual Worker+local DB provider-boundary evidence](https://github.com/vvetrov41-lgtm/Vishar-site/blob/681f85b5c47e4a1241b9844c0311e02a3bedd004/specs/1629-manual-confirmation/evidence.md) remains applicable to identical runtime files.

New isolated rehearsal on clean no-seed migrated local DB:
- Previous Worker 9/9: actual old Gmail and Instagram code denies pending and leased manual cards after stop (zero provider POSTs); expired unacknowledged Resend reservation becomes uncertain/dead using actual expiry RPC; restart epoch does not restore historical manual authority; ordinary paid Instagram and Resend cards accepted through old code (two simulated POSTs only).
- Previous UI: 3/3 compatible render cases with actual migrated DB RPC responses: new manual kind renders without claiming a paid deposit, stopped manual card is ineligible, ordinary paid card shows GBP 250 deposit and GBP 730 balance. Old UI omits the new detailed manual financial label; this is an expected downgrade, not permission to infer delivery. Current UI already covered by exact-head CI.
- **New defect reproduced in two late-deposit cases after stop/supersession:** (1) definitively unsent old Gmail job, (2) expired Resend reservation with uncertain outcome. Real authenticated receipt records GBP 250 correctly, but both statuses return eligible=true, card_kind=tattoo_deposit_paid, card=null, deliveries=[]; only historical superseded manual card remains; no paid booking confirmation is materialized. Both previous and current UI actually render “will be sent” for these responses. The two UI witness tests passed as defect demonstrations, not as successful readiness acceptance.
- Root cause: migration's record_session_receipt override only makes an exception for a **current**, non-superseded manual card (see migration lines 521–541); original v_fresh_deposit_card excludes sessions with any existing card (20261203003023_manual_deposit_booking_card_fast_path.sql lines 99–109). Later project refresh after disabling can supersede the manual card, leaving neither route to paid materialization. The receipt is not lost and old queue is not revived; the missing paid card and lost current visibility of prior uncertain delivery are the blocker. Do not conflate definite no-POST with uncertain delivery when fixing this. Preserve backdate/finance/ownership guards, materialize a correct new paid card for known unsent, retain explicit suppression/reconciliation for uncertain or acknowledged prior handoff, and test both before accepting rollback readiness. No runtime fix requested or made.

### Required rollback order (retain forward migration)

1. Commit artist-specific manual_confirmation_enabled_from=NULL; do not globally disable payments or alter provider approval. Verify no new manual authority and no valid old-epoch final send decisions.
2. Stop admitting new Gmail/Instagram drains as necessary (GMAIL_DRAIN_ENABLED / INSTAGRAM_DRAIN_ENABLED); let already running invocations settle, inventory pending/leased/reserved/accepted/uncertain work and preserve real acknowledgement evidence. A final decision already returned/in flight can still lead to one POST, as proven in earlier tests; stop does not cancel that request. Never fabricate rejection or success, never blindly replay. Expire abandoned Resend reservations only through canonical expiry/reconciliation; keep unknown results distinct. Ensure all active manual invocations are quiescent before reverting Worker code.
3. Revert only Worker/UI to exact integration-base artifacts while manual mode stays off. Retain additive migrated schema, history, financial ledger, guard functions and activation-epoch state. Do not drop the migration: historical new card kinds and receipt/intent evidence are not backward-migration compatible. Old code lacks the new final revalidation, so do not enable manual mode on the old Worker.
4. Resume ordinary drains with manual mode off after checking old-epoch denial. Pending/retryable manual jobs may be claimed and rejected according to existing bounded policy; old cards cannot obtain a valid send gate, terminal reserved unknowns remain non-replayable. Paid bookings with no stopped manual history remain functional. **Do not execute this production rollback procedure until the late-deposit blocker above is resolved.**
5. A future activation must use a new epoch only on the reviewed current Worker/UI; old jobs must remain blocked. No mass replay, no automatic historical backfill.

### Reproduction (local only; no live credentials or external requests)

Use a fresh dedicated local Supabase Docker project vishar-crm-1629 with isolated ports, exact candidate migration set, reset --local --no-seed. Archive the integration-base workers/admin with git archive into a temporary directory; attach the already installed matching pinned admin/node_modules by symlink. Run from candidate checkout:
- node scripts/test-manual-confirmation-rollback.mjs /absolute/path/to/base/archive
- This script intentionally returns nonzero when the two known late-receipt defects reproduce. It commits synthetic fixtures in the disposable DB only; archive contains actual RPC status fixtures.
- Copy specs/1629-manual-confirmation/rollback-status-compatibility.test.tsx into archive/admin/src/test/ and run its pinned Vitest. The first three tests are compatibility checks; the fourth is explicitly a defect witness. For current UI, copy the generated synthetic JSON and test into its admin/src/test/ temporarily and run only -t 'missing-card blocker'; remove both afterward. No existing provider suite rerun. Discard isolated DB and archive.
- Initial UI uncertain fixture expectation failed because paid card was absent, not because old UI rejected a valid new response; the corrected negative witness was run on both UIs. Previous Worker 9/9 and three successful old UI cases were not rerun.

Independent review remains the separate release authorization gate; no new review requested. WhatsApp is out of this rollback-only scope and unchanged. The one **technical rollback blocker** is paid-card lifecycle reconciliation after disabled/superseded manual history. No merge, production writes, messages, or releases.
