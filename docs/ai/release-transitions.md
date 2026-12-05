# Release transitions registry (shadow phase)

`scripts/verify-today-db-release.mjs` and its `approvedTransitions` Map literal
remain the **only** production release decision. Nothing in the release
workflows reads `supabase/release-transitions/`.

During the shadow phase a migration PR that admits a new production transition:

1. adds the `[from, to]` pair to the `approvedTransitions` literal, as before;
2. runs `node scripts/migrate-release-transitions.mjs`, which writes
   `supabase/release-transitions/<from>.json` from the literal;
3. edits no other transition file, `scripts/release-transitions-golden.json`
   or `scripts/test-release-transitions.mjs`.

`npm run test:telegram-production` (run by `crm-booking-validation.yml` on every
pull request) fails if the directory and the literal differ, if any legacy pair
changes, or if the registry and the gate decide any of 20 625 frozen ledger
cases differently. The directory holds only `<from>.json` files.

Switching the gate to the registry is a separate phase that needs explicit owner
approval. Plan and evidence:
[Vishar-Engineering audits/vishar-site-release-transitions-migration-plan-2026-12-04.md](https://github.com/vvetrov41-lgtm/Vishar-Engineering/pull/13).
