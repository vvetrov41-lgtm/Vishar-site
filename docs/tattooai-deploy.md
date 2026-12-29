# tattooai Worker deployment

The production `tattooai` Worker owns durable CRM booking intake, enquiry AI and CRM agent drains.
Its canonical configuration remains `wrangler.toml` with entry `workers/tattooai-entry.js`, retained for validation and the guarded release path.
The single TattooAI release route is `tattooai-production-release.yml` from an approved immutable canonical CRM SHA, with shared non-cancelling writer custody, exact-head CI and independent review.
The obsolete main-only `deploy-tattooai.yml` workflow is intentionally absent; do not recreate it.
Never run a direct or legacy deploy or change production settings/secrets during source reconciliation. Existing project release approvals remain required.
