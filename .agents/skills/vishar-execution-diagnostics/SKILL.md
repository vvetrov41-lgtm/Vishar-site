---
name: vishar-execution-diagnostics
description: Use when a Vishar run repeats a check, a fix fails again, CI or review is pending, a tool is unavailable or work looks blocked; stops polling loops, caps fix cycles and reports blockers once.
---

# Execution diagnostics

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/805f6b8a78c82dc8f94456c3408e9931e20a1665/skills/vishar-execution-diagnostics/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

Use only available authorized evidence: PR handoff and existing evidence, current Git revision, CI run IDs, sanitized tool results and timestamps. Never access unavailable transcripts or private credentials, export sessions, or send diagnostic material externally. Cite each observation by source and revision or event ID; distinguish confirmed evidence from inference. No new authority is granted.

Track a normalized observation key (task, operation, target revision/run, material result). After two unchanged observations, do not begin a polling loop. Wait for an existing event (Claude PR activity subscription, Codex `wait_agent` in 5-10 minute stretches, Dot's schedule), provider retry-after plus an authorized check, or the next scheduled run. A short-timeout poll costs a tool call and context without arriving sooner. A noted next observation is not a promise of background work. Advance independent ready tasks. Reset the unchanged count only on meaningful new evidence. Never count ordinary queued/running CI as a failed fix.

A fix cycle is one distinct attempted repair plus its covering verification and, when applicable, scoped review; do not reset the cycle count through context loss, agent changes or repeated polling. At three unsuccessful cycles, reassess architecture/root cause before any further change. At five unsuccessful fix/review cycles, block dependent work, retain findings and request the necessary decision. For non-review CI failures apply the same conservative ceiling to failed repair/verification cycles. Stop sooner when risk or authorization requires it. No automatic model upgrade or new paid operation. These are fix cycles, not dispatcher hand-offs. The [resume standard](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/main/standards/agent-resume.md#safety-rules-enforced-in-code) separately limits hand-offs to six and defines a 45-minute stall. Stop when either applicable limit is reached; do not reset, extend, or override the other limit.

On unavailable tools, try one justified authorized alternative, otherwise record the blocker. On unknown external-write outcome, stop retries until reconciled. Authentication, security, scope, budget and approval blockers cannot be worked around. Continue only independent authorized work. Report once per materially changed blocker, with evidence, impact, required action and next step. If no safe work remains, end the run.

For pilot measurements, use the [existing evidence sources](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/main/audits/superpowers-expansion-pilot/LEDGER.md). Measure elapsed time, distinct completed tasks, repeated checks, conflicts, repair cycles and token usage only when observable. Missing measurements remain unknown. Never claim independent review, parallelism, success or production verification without evidence.
