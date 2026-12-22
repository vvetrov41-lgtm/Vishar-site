# Shared project instructions for Codex and Claude Code

This repository contains the website for tattoo artist Vladimir Vishar / Vishar Tattoo.

Primary audit priority:
technical quality, frontend stability, performance, technical SEO, security, deployment configuration, analytics/tracking, accessibility, and reliability.

Do not redesign the website unless explicitly asked.
Do not rewrite copy unless it is needed for SEO or technical clarity.
Do not modify production code during audit tasks unless explicitly asked.

When auditing, create or update only:

TECHNICAL_AUDIT.md

`TECHNICAL_AUDIT.md` is an index. The Vishar CRM audit and remediation record
of 2026-09-22 is `docs/audits/2026-09-22-vishar-crm-remediation.md`; historical
website performance audits are in `docs/audits/website-performance-history.md`
and are not CRM remediation scope.

Always be specific.
Reference files and lines when possible.
Do not invent Lighthouse, GA4, Search Console, or production results if they were not actually checked.
If a check requires production URL access, clearly mark it as "requires production URL".
If a command cannot be run, explain why.

Before making any production change, produce a patch plan first.

## GEO Topic Agent

The installed GEO Topic Agent is available for explicitly requested GEO/AEO
research and planning tasks only. Normal repository development tasks must not
automatically become GEO intake sessions. Its canonical runtime is
`.geo-topic-agent-runtime/`; read and follow
`.geo-topic-agent-runtime/AGENTS.md` as the source of truth for those tasks.
Resolve package-relative paths under `.geo-topic-agent-runtime/`, including
`skills/`, `references/`, `geo-topic-contract.json`, `LICENSE.md`, and adapters.

Run its commands through the dual-runtime launcher so Codex and Claude Code do
not overwrite each other's runtime-local operational state:

```bash
python scripts/geo_agent_launcher.py --runtime codex <command>
python scripts/geo_agent_launcher.py --runtime claude <command>
```

The launcher invokes the same canonical CLI at
`.geo-topic-agent-runtime/geo_agent_cli.py`, selects the requested runtime
adapter, and stores active-runtime/session state under ignored
`.geo-agent-local/<runtime>/`.

Before a launcher-driven GEO session, read
`.geo-agent-local/<runtime>/STATE.md` when it exists. The tracked
`geo_agent/STATE.md` is a legacy baseline for direct CLI compatibility only and
must not override newer runtime-local state. This host-specific routing rule
overrides the canonical runtime's generic STATE lookup whenever the dual-runtime
launcher is used.

The first setup command is:

```bash
python scripts/geo_agent_launcher.py --runtime codex setup --project-dir "."
```

Launcher-driven `setup` executes against an ignored shadow project at
`.geo-agent-local/<runtime>/setup-project/`. Its runtime profile, birth plan,
adaptation report, and generated setup files are local. It must not rewrite the
tracked shared `geo_agent/config/geo_agent_config.json` or tracked reports.

The GEO runtime supplements rather than replaces the project instructions
above. In particular, it must not modify production site files during an audit
unless explicitly requested, and any proposed production change still requires
a patch plan first. Network, paid-provider, and external actions remain subject
to the runtime's approval gates.

Before any GEO/AEO task, also read `geo_agent/PROJECT_PROFILE.md` and the saved
configuration in `geo_agent/config/geo_agent_config.json`. The project profile
defines the approved positioning, location hierarchy, service taxonomy, query
cluster, evidence boundaries, and claims that must not be invented. Do not
replace those facts with generic tattoo-industry assumptions.

## Dual-runtime safety

Shared durable GEO facts remain in `geo_agent/PROJECT_PROFILE.md` and
`geo_agent/config/geo_agent_config.json`. Runtime-local state such as the active
runtime profile, birth/adaptation plan, session state, raw provider responses,
temporary exports, and logs must not be committed and must not be shared between
Codex and Claude Code. See `docs/GEO_AGENT_DUAL_RUNTIME.md`.

Parallel GEO work requires separate Git branches and preferably separate
worktrees or isolated cloud checkouts. Do not run simultaneous paid provider
collections for an identical query scope. Before any live paid run, compare the
approval ledger and dry-run scope for provider, engines, region, language,
device, depth, and normalized query inventory.

## Google Search Console

For explicitly requested Search Console diagnostics, use the project-local
read-only toolkit documented in `geo_agent/tools/gsc/README.md`:

```bash
.venv-gsc/bin/python -m geo_agent.tools.gsc.cli doctor
.venv-gsc/bin/python -m geo_agent.tools.gsc.cli snapshot --inspect-sitemap
```

The target property is `sc-domain:vishartattoo.com`. Keep the Service Account
JSON outside the repository and pass its path through
`GSC_SERVICE_ACCOUNT_PATH`; never print, paste, commit, or copy the key into an
agent prompt. A cloud runtime may instead use a protected
`GSC_SERVICE_ACCOUNT_JSON` environment secret. Generated exports belong in
ignored `geo_agent/data/gsc/`.

Treat GSC evidence as observed historical data. Search Analytics query rows are
affected by anonymisation, and URL Inspection returns cached index information,
not a live test. Do not infer zero organic visibility from an empty query export
without checking page-level totals, date coverage, property access, and URL
Inspection evidence.

## Spec-driven product development

Substantial Vishar CRM product and architecture work should use the repository
spec-driven workflow before implementation. Read
`.agents/skills/vishar-feature-development/SKILL.md` to classify the task and
`docs/ai/spec-driven-development.md` for the artifact model.

Use the full Spec Kit-compatible workflow when work introduces a new capability,
changes architecture or trust boundaries, spans multiple implementation layers,
requires multiple migrations/PRs/rollout stages, or is expected to continue
across multiple agent sessions.

Do not require Spec Kit artifacts for every small fix. Narrow copy changes,
small documentation corrections, isolated test repairs with a proven cause, and
other low-risk bounded changes should continue through the relevant repository
skill without unnecessary ceremony.

For substantial work, durable feature intent belongs under `specs/<feature-id>/`
using `spec.md`, `plan.md`, `tasks.md`, and optional `checklists/`.

The stable engineering principles for this workflow live in
`.specify/memory/constitution.md`.

The Spec Kit layer defines feature intent, planning, task decomposition, and
convergence. It does not override Vishar-specific procedures for:

- exact-head and stacked-PR verification;
- repository/code navigation;
- ordered Supabase migration analysis;
- RLS, grants, authorization, and security review;
- CI evidence;
- staging/production approvals and deployment;
- Cloudflare/Supabase/provider/account/secret mutation.

A completed specification or task list never grants permission to deploy or to
mutate production. Code presence, merge state, and green CI are not production
verification.

## Shared Vishar engineering baseline (v0.1.0)

The [shared engineering standard](https://github.com/vvetrov41-lgtm/Vishar-Engineering/blob/6a6e5a030c47f0691827bfd2a5865be497125a2c/README.md) supplements these rules. Existing Spec Kit, constitution, local skills and approval gates remain authoritative. Use the local checklist in `docs/ai/shared-engineering-checklist.md` for implementation, debugging, security review and release verification. Do not fetch or execute third-party skills automatically.

## Verified debugging skill

For bugs, CI failures and completion verification use the reviewed repository-local `vishar-verified-debugging` skill: `.agents/skills/vishar-verified-debugging/SKILL.md` (Codex), `.claude/skills/vishar-verified-debugging/SKILL.md` (Claude Code). Local rules and existing release approvals remain authoritative. Never execute upstream hooks or fetch unreviewed instructions automatically. GitHub Actions checks that the two local copies match; existing project tests and review gates remain required.

## Optional UI design references

For material changes to user-facing interfaces, use the pinned `vishar-ui-design` skill at `.agents/skills/vishar-ui-design/SKILL.md` (Codex) or `.claude/skills/vishar-ui-design/SKILL.md` (Claude Code). This is reference-only guidance; it does not authorize redesign or external code reuse.

## Automatic gallery preparation

The public build prepares new/replaced numbered gallery image sources in its isolated output before serving them, generates WebP copies and responsive derivatives using the existing widths, and renders static gallery blocks. CI runs the same asset preparation before validation. Keep original files and explicit gallery placement, descriptions and before/after pairing; do not infer image identity or classification from a filename. No additional manual thumbnail generation is required for supported gallery inputs. The private CRM release workflow is not changed.

## Photos sent in chat for publication

When the owner sends photos and asks to add or replace work in a gallery, that request includes optimization and verification. Never require a separate instruction to generate thumbnails.

- Use the actual supplied files; preserve the unmodified originals only in an explicitly authorized private store, never in this public repository or its history. Before any Git upload, remove EXIF, GPS, XMP and IPTC metadata from the publication copy, apply EXIF orientation, retain appropriate colour rendering, and verify the metadata is absent. Never rely on build-time sanitization to hide a public Git commit. Do not replace work with generated imagery, alter colours or invent descriptions. Keep unrelated attachments and private client information out of public assets. Use the requested gallery, editorial placement and correct alt text; retain explicit fresh/healed and before/after pairing.
- Follow the existing numbered slots and metadata conventions. Add the photo to the curated gallery, not just the asset directory; if the slot or pairing is ambiguous, resolve it before publishing. Use the source format supported by the gallery and retain sanitized publication files; do not overwrite an independently supplied WebP with an unrelated image.
- Run `node scripts/prepare-gallery-assets.mjs` and `npm run build:public:check` as part of the upload task. Commit generated sidecar provenance with generated assets when applicable. The public build also prepares supported image sources automatically.
- Verify actual responsive selection on mobile and desktop, original/full-size lightbox, visual quality, expected image ordering and categories. Run relevant static CI and exact-head review. Report only verified publication; existing release gates remain authoritative.
- Never treat a file placed in a folder, a green build alone, or a generated thumbnail as proof that a gallery addition is published.

The owner only needs to send the photo and identify the intended gallery. The agent is responsible for preparation and checks; booking reference uploads and private CRM data are not part of this workflow.
