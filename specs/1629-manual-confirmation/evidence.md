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
