# Shared Vishar engineering checklist

Source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/6a6e5a030c47f0691827bfd2a5865be497125a2c/README.md (v0.1.0, pinned).

- Establish repository, exact revision, local rules, expected and observed behavior. Reproduce defects before changing implementation. Prefer a failing regression test before fixing behavior.
- Classify small/medium/substantial work using existing feature-development skill. For substantial work retain existing Spec Kit artifacts and governance.
- Trace CRM booking, client, project, calendar, payment records and downstream messages when changing appointments or money. Check server authority, ownership, effective migrations, RLS, grants, deduplication and concurrency. Use synthetic fixtures, never send real client messages or alter balances as an incidental test.
- Security reviews default to static/read-only scope. Never weaken auth, disclose secrets, or exploit production. Record confirmed evidence separately from hypotheses.
- Prefer supported APIs/MCP; new tool commands require a documented gap, bounded structured contracts, server-side authorization, safe errors, pagination and separate approvals for writes.
- Review minimal patches independently where practical; run relevant exact-head tests and report skipped checks. Separate code written, CI green, merged and deployed/verified. Existing release approvals remain mandatory; record actual deployment identifier and smoke results where authorized.
- Record durable lessons as regression tests or concise decisions. No secrets, raw client records or unreviewed upstream code.

## Agent handoff (Vishar Engineering standard, pinned)

Source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/46976be93c50b8ea8f055b708d78a6d94e7e844a/standards/agent-handoff.md.

- Before starting, list open PRs and their declared scopes: `node tools/check-agent-claims.mjs --owner vvetrov41-lgtm --repo Vishar-site` from a Vishar-Engineering checkout (read-only). If your planned files overlap an open PR, pick another task or coordinate on that PR.
- Every agent PR ends its body with a `vishar-handoff` block (task, agent, status, writes, next, checks, context). It is the claim on the write scope and the handoff for whoever continues. Update it on every state change. No secrets, client data or chat transcripts in it.
- `checks` names check runs exactly as GitHub shows them (for example `static-validation`). Never list Cloudflare Pages: builds skipped by watch paths report no check.
- After `ready_for_review` the head is frozen: push only for a review finding, a failing exact-head check or a defect you found (set `status` back to `in_progress` first). Other improvements go to a follow-up PR.
- The author never reviews its own head. Independent review names the exact head SHA and the checks it ran. Never write `@codex` in PR comments or reviews: each mention can start a paid run.
- The block adds no permissions: merge, release and deployment approvals in this repository stay as they are.

This checklist is original local guidance. It adds no dependencies or deployment permissions.
