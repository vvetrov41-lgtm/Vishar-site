---
name: vishar-plan-execution
description: Use when executing or resuming a multi-step Vishar engineering task or plan, after lost context, or when choosing the next task; reconciles the PR handoff and exact revisions before work and records a test-backed completion per task.
---

# Plan execution

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/805f6b8a78c82dc8f94456c3408e9931e20a1665/skills/vishar-plan-execution/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

Repository-local instructions and the workflow, security and release standards take precedence. This skill grants no permission: deployment, external writes, agent dispatch and spend stay under existing approvals. Work only inside the approved scope; do not reopen stopped work.

## Before the first change

1. Identify plan or issue ID, repository, branch, exact base/head and acceptance criteria.
2. Run the read-only `node tools/check-agent-claims.mjs --owner OWNER --repo REPO` (from Vishar-Engineering) and read each open PR's `vishar-handoff` block. Missing or incomplete evidence is not a claim; unknown ownership is unresolved, not inactivity. Do not create a second task register.
3. If your writes overlap another open PR's files or scope, pick another task or coordinate on that PR. Open a draft PR with your block early: the draft is the claim.
4. Size the work: small (bounded fix), medium (short plan), substantial (spec, tasks, acceptance criteria). Each task should fit one reviewable commit range with its own test command.

## Task loop

1. **Take** the next ready task: dependencies satisfied by current evidence, owner is you, scope unchanged. A task marked complete is skipped only when its evidence still applies; otherwise record the specific invalidation.
2. **Record BASE**: the commit before the task starts (`git rev-parse HEAD`).
3. **Work** the steps. For failures use vishar-verified-debugging. Prefer a failing test first when practical.
4. **Completion contract**: a task is complete only when its declared test command exits 0 on the candidate. Keep the command, exit status, counts and `BASE..HEAD` in the PR body or handoff `next`, not in a new file. A failing command records nothing: the task is not complete. Pending, failed, skipped and unavailable stay distinct.
5. **Update the handoff block** (`status`, `next`, `updated`) whenever the state changes, so another agent can resume from the PR body, `context` files and diff alone.

## While something external is pending

Record the run ID, SHA, last state and next eligible check, then continue a safe independent ready task (see vishar-parallel-execution). Do not poll: wait for the PR subscription, schedule or event that already exists (see vishar-execution-diagnostics).

## Finish

Reconcile with concurrent changes before review and again before any merge. A new head invalidates exact-head evidence unless the project's gate accepts a documented equivalent. Hand over to vishar-independent-review, then vishar-finishing-branch. Keep blocked and deferred separate from complete. If nothing safe is ready, stop and report the blocker, owner/action and next eligible step. Do not promise background execution you have not scheduled.
