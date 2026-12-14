---
name: vishar-independent-review
description: Use when a Vishar change is ready for review, when asked to review another agent's PR, or when review findings arrive; builds a bounded exact-head review package, records verdicts in the handoff protocol and handles findings with verification.
---

# Independent review

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/805f6b8a78c82dc8f94456c3408e9931e20a1665/skills/vishar-independent-review/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

Follow local workflow, security and release standards. This skill grants no new approvals, reviewer capability or spend.

## Roles

For medium or substantial work separate coordinator (scope, dependencies, evidence), implementer (bounded change and tests) and reviewer (independent specification and quality judgment). The author agent never reviews its own head. Small changes follow the existing risk-appropriate workflow; never waive required local review. If independence is unavailable, label the review self-review; the required independent review stays pending.

## Review package

Give the reviewer one bounded input, built from the recorded base, not `HEAD~1`:

```
git merge-base --is-ancestor BASE HEAD && test "$(git rev-list --count BASE..HEAD)" -gt 0
git log --oneline BASE..HEAD; git diff --stat BASE..HEAD; git diff -U10 BASE..HEAD
```

Add the task brief, binding constraints, sanitized test commands with exit status, and open findings. Do not pre-judge findings or hide evidence. A Claude reviewer runs in a fresh session or subagent with no author context; Codex uses `fork_turns: "none"`.

## Verdict

The reviewer names the exact head SHA, the checks it ran and two verdicts: specification compliance and implementation quality (security, regressions, tests). Record it with the [exact-head protocol](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/main/standards/agent-handoff.md#independent-review): on the owner account `vishar-independent-review: approve|changes` with the reviewer's session link (Claude) or `reviewer=<agent>`; a distinct account uses GitHub's review state. Never put the Codex bot mention in any review, even in code blocks. Agent reports and comment verdicts are evidence, not formal GitHub approval.

## Receiving findings

Read all findings first. Restate each as a technical requirement and check it against the code. If one is unclear, clarify before implementing any related item. Push back with evidence when a finding is wrong for this codebase, breaks existing behavior or adds unused scope. No performative agreement. Implement in order: blocking and security, then simple, then complex; test each.

## Fix loop

Use vishar-verified-debugging. Each fix cycle records finding IDs, hypothesis, exact diff, covering tests and an actual scoped re-review with a new package for the new range. New regressions in the fix are included; unrelated observations are logged separately. Apply the fix-cycle budget from vishar-execution-diagnostics; the dispatcher hand-off budget never resets it. Do not park critical, security, contractual or required-check findings to mark work done. Minor deferrals carry rationale, risk and owner.

## Final review

For a combined branch, review the full scope at the current head, rerun integrated checks and satisfy all existing reviews and release gates. Group related fixes and verify the resulting head. Implementation, CI, merge and deployment stay distinct.
