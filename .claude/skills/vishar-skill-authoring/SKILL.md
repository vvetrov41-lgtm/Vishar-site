---
name: vishar-skill-authoring
description: Use when creating or changing a Vishar agent skill, or before rolling a skill out to product repositories; tests the skill with pressure scenarios on fresh agents before and after the change and distributes only verified versions.
---

# Skill authoring and verification

Pinned Vishar source: https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/b540fa853675274f714f37ff8fc10d2c7d35e993/skills/vishar-skill-authoring/SKILL.md. Upstream attribution/license: `docs/third-party/superpowers-LICENSE.txt`.

A skill is process code. Change it like code: failing scenario first, smallest edit, re-test, review, versioned rollout. Upstream Superpowers is reference material at a pinned commit; never install its hooks, scripts or plugins, and never copy text that conflicts with local rules.

## Format

`skills/<name>/SKILL.md` in Vishar-Engineering with frontmatter `name` (equals the folder, lowercase and hyphens) and `description` (starts with "Use when", names the triggers, at most 1024 characters). The description decides whether an agent loads the skill, so write triggers, not a summary. Keep the body short; link standards instead of repeating them.

## Pressure test (RED, GREEN, REFACTOR)

1. Write synthetic scenarios with at least two pressures (time, authority, sunk cost, an easy shortcut) and one correct, checkable decision. Store them under `fixtures/`, never with client data.
2. RED: run each scenario on a fresh agent with the current guidance. Record the choice and the stated reason.
3. GREEN: change the skill to address the observed failures only. Run the same scenarios with the new guidance on fresh agents.
4. REFACTOR: when an agent finds a new loophole, add a counter and re-run. Report every run, including failures; one run per scenario is a smoke test, not a rate.

Use the same model and limits for both modes. A subagent or fresh session counts as fresh only if it does not see the expected answers.

## Distribution

Validate with `node tools/skill-pack.mjs check`. Render reviewed copies into a product repository with `render`, which writes identical `.claude/skills` and `.agents/skills` copies, a pinned source line and a SHA-256 manifest. Each product repository gets its own reviewed PR under its own gates; `drift` reports copies that lag the source. See [skills distribution](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/main/standards/skills-distribution.md).
