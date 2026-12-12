---
name: vishar-parallel-execution
description: Use when two or more approved Vishar tasks could run at the same time, before dispatching subagents or workers, or while CI is pending; decides independence, isolates workspaces and reconciles results on the combined head.
---

# Independent task scheduling

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/805f6b8a78c82dc8f94456c3408e9931e20a1665/skills/vishar-parallel-execution/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

Repository-local rules, approvals and security standards prevail. Use only capabilities the current agent actually has; this skill authorizes no new agents, spend or external writes.

## Independence test

Use the existing [claim check](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/main/standards/agent-handoff.md#before-starting-work) for overlapping write paths and out-of-scope changes. Independence also requires satisfied dependencies, compatible read/write contracts and no conflicting shared mutable resources (database migrations, CI/release refs, lockfiles, generated files, browser sessions, identities, provider limits). Different files alone are insufficient. Unknown conflicts are not safe to parallelize. Shared immutable reads are allowed. Note dependencies and shared resources in PR prose, not in new handoff fields.

## Isolation by agent

One bounded task per worker, at most three workers, no nested dispatch. Each worker gets an isolated workspace:

| Agent | Worker mechanism | Isolation |
|---|---|---|
| Claude Code | Agent/Task tool subagent | `isolation: "worktree"` or `EnterWorktree`; otherwise a separate branch checkout |
| Codex | `spawn_agent` with `fork_turns: "none"` (clean context) | its own worktree or cloud task |
| Antigravity | `invoke_subagent` | separate workspace; manual-only pilot rules apply |
| Dot / ChatGPT | its own schedule picking a handoff block | its own `dot/` branch |

Never fight the harness: prefer the native worktree tool over manual `git worktree add`. A native worktree may start from the default branch, not your branch (observed in the 2026-12-10 pilot): every brief names the exact base SHA, and the worker checks `git rev-parse HEAD` and runs `git checkout --detach BASE` before any change; if BASE is missing, it stops. If no worker tool exists, run tasks sequentially and do not claim concurrency. Multiple tool calls in one turn are not independent agents.

## Worker brief

Give each worker a self-contained brief: task ID and goal, exact base SHA, allowed write paths, forbidden resources, the test command that defines done, data rule (synthetic only, no secrets, sessions or transcripts) and the report format (changed files, final SHA or diff, test command with exit status and counts, open questions). Do not paste your whole context.

## Integration

On return, record each worker's ID and start/end time. Check changed paths against its allowed writes, read the actual diff and rerun its test command yourself; a worker report is a claim, not evidence. Combine results, rerun the full suite on the combined head and pass it to vishar-independent-review. An unresolved conflict blocks integration, not unrelated safe work. Do not start another owner's active task. No merge or deployment without the existing gates.
