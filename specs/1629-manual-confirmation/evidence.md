# Local validation, 2026-12-14

Base: 5424b6bf751f32ee407e01fed69f603c497b8ca2, integration branch. Local CLI 2.110.0; isolated Docker project vishar-crm-1629, no hosted database or provider calls.
- Red: 2/3 assertions failed with deposit_not_paid_for_session and missing canonical card; proposed denial passed.
- Initial green: 13/13 target regression, including canonical email queue, copy/address, no receipts, private provenance, untrusted direct insert, dispatch replay, manual status promotion, and cancellation.
- First full run used development seed in error; invalid for canonical comparison. Clean no-seed baseline: 7861/7861, 310 files.
- First clean candidate run: 2 regressions in 364_approved_lifecycle_email_actions and 369_consultation_private_studio_location. Fixed by patching the effective installed email renderer rather than replacing its later artist-specific changes.
- Final focused suite: 47/47 (407 + 364 + 369).
- Final clean candidate suite: 7874/7874, 311 files. No provider delivery attempted.

Reproduce only on a disposable local stack: reset without seed; apply email-candidate.sql with psql -1 and ON_ERROR_STOP=1; copy regression.sql temporarily into supabase/tests/407_manual_confirmation_without_deposit.sql; run supabase test db --local; reset/discard stack after testing. No canonical migration has been added: the candidate is intentionally dormant.

Remaining release blockers: review late payment vs prior sent/in-flight manual card (avoid duplicate booking); complete Instagram and approved WhatsApp path; test authorization and routing denial/concurrency, reschedule/price revision, actual Gmail lease/worker resolver; operator parity/UI type; reminder timing; canonical migration and manifest, hosted CI and independent review, protected release and scoped affected-booking recovery. Do not promote this candidate alone.

## Follow-up: receipts, short-notice email, Instagram
- Base unchanged: 5424b6bf751f32ee407e01fed69f603c497b8ca2.
- Reproduce in clean local disposable DB by applying, in order, email-candidate.sql, late-payment-candidate.sql, short-notice-candidate.sql, instagram-candidate.sql, then copying regression.sql into supabase/tests/407_manual_confirmation_without_deposit.sql. Run SQL with ON_ERROR_STOP=1 and a separate transaction per candidate. No production migration or live send.
- Late payment: real local receipt RPC, original canonical Gmail lease and acknowledgement, pending vs sent vs in-flight distinction, grouped receipts. Initial RED 3/22, corrected 22/22; grouped RED 3/31, corrected 31/31. Current financial card changes to paid without a duplicate already accepted/potentially in-flight booking notice. Unknown provider outcome is explicitly marked uncertain, never claimed sent.
- Overdue 72h reminder: RED 1/33, GREEN 33/33. Date-neutral title/body/HTML and conditional deposit policy, existing actions and job scheduling retained.
- Full disposable schema after these slices: 7894/7894.
- Instagram: genuine inbound routing fixture, truthful copy and existing actions, actual provider lease resolver and synthetic acknowledgement, actual signed-webhook application after payment, wrong-contact denial, and permanent action revocation after later price edit. RED 1/39 due to invalidation on financial-only transition, corrected. Existing paid and consultation paths stay intact.
- WhatsApp: actual latest-channel decision + synthetic approved paid template, yet zero delivery and no unsafe fallback for an unpaid card. Existing approved tattoo copy says Deposit received, so it cannot be reused. CRM live template-list lookup denied permission; live Meta approval inventory is not established. See whatsapp-proposal.md (draft only).
- Final focused regression: 48/48. Full no-seed disposable database: 7909/7909, 311 files, expected WhatsApp unavailable warning only.
- Remaining: implement and test truthful WhatsApp template contract behind artist/account-specific provider approval; exact-head independent review and canonical migration/manifest; expanded concurrency (including worker claim vs receipt), provider uncertain/failure reconciliation, cross-artist denial, reschedule, UI status/type, protected rollout and scoped recovery. No release or external sends. A prior ambiguous delivery is deliberately not retried as a second booking confirmation until its outcome is reconciled.

## Canonical candidate, 2026-12-14
Migration 20261214021117_manual_tattoo_booking_confirmation.sql integrates the previously tested slices into the actual ordered schema. The canonical test is supabase/tests/407_manual_confirmation_without_deposit.sql; older candidate files are historical evidence only and must NOT be applied on top of the canonical migration.
- Private artist-specific manual_confirmation_enabled_from is NULL by default. No historical backfill. No provider/template activation. Artist authorization is retained; the private provenance table has RLS and revoked grants. Changing the session away from confirmed or altering its identity clears authority. Ambiguous finance, nonzero recorded payment or a mismatch in outstanding balance cannot qualify as a zero-deposit card.
- Clean local migration replay: 53/53 targeted SQL, 7914/7914 full pgTAP (311 files), manifest matches 1199 definitions, 8/8 status-line UI tests, TypeScript typecheck passed. Expected WhatsApp unavailable warning in synthetic fixture.
- Operator UI identifies unpaid manual confirmation and explicitly distinguishes prior sent confirmation from uncertain provider outcome; it never marks uncertain as sent.
- Prior head 70f04589 had hosted CI 8/8; that is not evidence for this canonical migration. Fresh exact-head CI and independent review are mandatory.
- Release/activation are separate. A NULL activation timestamp prevents new manual authorizations; it is not a complete emergency withdrawal of already queued jobs. Review/verify any existing pending or leased card before toggling a live artist setting. Do not automatically resend old sessions. Scope recovery of the affected appointment to a single verified client/session, with current consent/transport and correct financial facts.
- Remaining blockers: truthful approved WhatsApp template integration, race/uncertain delivery reconciliation and rollback, exact-head independent review, hosted CI and release authorization, separately scoped activation and affected-session recovery. No production changes, client messages or new charges.
