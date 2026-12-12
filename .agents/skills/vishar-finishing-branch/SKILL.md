---
name: vishar-finishing-branch
description: Use when implementation on a Vishar branch is complete and you need to decide whether to merge, hand off or keep the PR open; checks every gate on the exact head, merges when they pass and releases changes in owner-admitted categories without per-release approval; anything else goes to the owner.
---

# Finishing a branch

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/805f6b8a78c82dc8f94456c3408e9931e20a1665/skills/vishar-finishing-branch/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

Repository-local rules and release gates prevail. This skill never authorizes provider changes, secrets, data changes, bypassing protections or a merge the project's own gates forbid.

## 1. Gates on the exact head

All must hold for the current head SHA; a later push resets them:

- Full relevant test suite exits 0 locally, and every required check (repository rules plus `handoff.checks`) is completed and green on that SHA.
- Independent review per vishar-independent-review approves that SHA, with no unresolved required findings.
- `check-agent-claims` shows no conflict, the branch is current with its base (or the merge result was tested), and no other agent holds the PR `in_progress` within 45 minutes.
- The PR body states scope, evidence and the `vishar-handoff` block.

Any gate unknown or pending: do not merge. Record what is missing in `next` and stop or switch to independent work.

## 2. Decide the integration

Owner standing rules: agents merge PRs that pass every gate (2026-12-06), and a release in an admitted low-risk category needs no separate owner confirmation ([decision 2026-12-07](https://github.com/vvetrov41-lgtm/Vishar-Engineering/pull/34#issuecomment-7487908277); the owner's 2026-12-10 confirmation was relayed by an agent session in [issue #9](https://github.com/vvetrov41-lgtm/Vishar-Engineering/issues/9#issuecomment-7596269925)).

A release is **safe** only when all of these hold:

- Every file in the complete current diff falls in a change category that is admitted for automatic release, either by a merged and enabled repository release policy, or by an owner decision that explicitly admits that category for automatic release (a note that only names a pilot category does not). The owner admits categories after evidence; an unlisted, mixed or unclassified change is never treated as low-risk. This skill admits no category, and **as of 2026-12-12 no category is admitted in any Vishar repository.**
- Nothing in the diff is manual-risk, even inside an admitted category: schema or data migrations, payments, access or security rules, sensitive-action visibility, provider, credential or secret changes, deployment or CI settings that loosen checks, unusual production operations.
- The repository's own release path exists and is used unchanged (its workflow, branch, required checks), with a rollback (revert of the merge) and a smoke check you can run.
- Evidence is complete and current for the exact head. Stale or missing evidence means not safe.

Dot's Engineering PR #52 (merged 2026-12-11, default off) is the eligibility check for the first pilot category, Vishar-site Calendar CSS. That category counts as admitted only after #52 is switched on in Vishar-site; until then such a change goes to the owner, and afterwards it releases only through #52's checks, never around them. Do not widen it.

| Situation | Action |
|---|---|
| All gates pass and merging starts no production build or deployment | Merge (squash or the repository's convention), then step 3 |
| All gates pass, merging starts a production build or deployment (for example Cloudflare on `main` of kisa, Tattooguide, TattooBodyMap, vishar-gsc-mcp, Vishar-Browser), and the release is safe as defined above | Merge without asking for per-release confirmation, then step 3 and verify the deployment (vishar-release-check) |
| Merge would release a change outside an admitted category, a manual-risk change, or the repository's own release gates require a named approver | Set `ready_for_review`, state the category and the release decision needed, stop |
| Gates fail | Fix within scope (vishar-verified-debugging) or set `blocked` with `blockedBy` |
| Owner asked to keep or discard | Follow exactly; discard only on an explicit request and confirm what is deleted |

Check the merge state on GitHub before merging; never force-push or rewrite someone else's branch. Do not bypass branch protection.

## 3. After merge

Verify the merged commit SHA on the base branch and the post-merge CI run for that SHA. Set the handoff `status` to `done` with the merged SHA. Deployment, if any, is a separate state and needs its own evidence (vishar-release-check): the active revision equals the merged SHA and the smoke check passed. If either fails, revert through the same release path and report. Record the outcome once, in the PR. Report implementation, CI, merge and deployment separately.
