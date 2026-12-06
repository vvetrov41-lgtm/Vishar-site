# Canonical migration preparation

This workflow uses the existing pinned Supabase CLI in disposable CI to generate an ordered migration filename, compose the four previously validated SQL source files under the private muse_inbound schema, reset the full local migration history, then run installed-schema smoke and RPC authorization checks. It prints only the generated filename and content SHA-256. No generated file is committed by CI; no hosted database, deployment secret, or provider account is used.

Before committing the generated migration, verify the exact CI result, the generated name remains newer than the latest integration migration, and the exact content hash. Before any rollout, complete trusted Gmail account enrollment and bootstrap/gap recovery, source retention, authorized operator projection, Meta runtime capture, data-plane privacy and release gates. Keep the Worker flag disabled; no automatic account enrollment, migration-triggered provider access, or customer messages.

Source production read-only check: migration head 20261206190040, no existing muse_inbound schema or conflicting public Gmail RPCs. Base integration head b8a7642dadb12d21258ecac3eb6939a857c86909. Recheck before committing/releasing.
