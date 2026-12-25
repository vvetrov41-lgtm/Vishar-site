import './test-private-image-apply-gate.mjs';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const expectIncludes = (text, needle, label) => {
  if (!text.includes(needle)) throw new Error(`${label}: missing ${needle}`);
};
const expectExcludes = (text, needle, label) => {
  if (text.includes(needle)) throw new Error(`${label}: forbidden ${needle}`);
};
const expectLineAbsent = (text, directive, label) => {
  if (text.split('\n').includes(directive)) throw new Error(`${label}: forbidden directive ${directive}`);
};

const crm = read('.github/workflows/deploy-private-production-crm.yml');
const database = read('.github/workflows/deploy-private-production-database.yml');
const team = read('.github/workflows/deploy-private-production-team-admin.yml');
const calendar = read('.github/workflows/deploy-private-production-calendar.yml');
const whatsapp = read('.github/workflows/deploy-private-production-whatsapp.yml');
const instagram = read('.github/workflows/deploy-private-production-instagram.yml');
const hostSplit = read('.github/workflows/crm-host-split-operator.yml');
const hostSplitScript = read('scripts/crm-host-split.mjs');
const privateRelease = read('.github/workflows/private-production-release.yml');
const calendarPublicOauthRollout = read('.github/workflows/calendar-public-oauth-production-rollout.yml');
const teamConfig = read('wrangler.team-admin.toml');

// Assertions about a TOML file must describe its directives, not its prose.
// Stripping comments keeps an explanatory comment from either satisfying or
// failing a check that is meant to be about actual configuration.
const directivesOf = (text) => text
  .split('\n')
  .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
  .filter(Boolean)
  .join('\n');
const teamProductionConfig = directivesOf(read('wrangler.team-admin.production.toml'));

for (const [label, text] of [
  ['CRM Pages', crm],
  ['production database', database],
  ['Team admin', team],
  ['Calendar connector', calendar],
  ['WhatsApp drain', whatsapp],
  ['Instagram connector', instagram],
  ['CRM host split', hostSplit],
]) {
  expectIncludes(text, 'environment: crm-production', label);
  expectIncludes(text, 'release/private-crm-rc*', label);
  expectIncludes(text, 'approved_sha', label);
  expectExcludes(text, 'environment: production\n', label);
}

// Dedicated Calendar public-OAuth release refs must never fall through to the
// full private release. This prevents a one-Worker rollout from also mutating
// Pages, Supabase and the shared Telegram scheduler.
expectIncludes(
  privateRelease,
  "- '!release/private-crm-rc*-calendar-public-oauth-rollout-*'",
  'Private production release',
);
if ((privateRelease.match(/release\/private-crm-rc\*-calendar-public-oauth-rollout-/g) ?? []).length < 5) {
  throw new Error('Private production release: Calendar public OAuth release refs are not fail-closed in every admission guard');
}

// The OAuth start/callback paths already have exact path-only Access Bypass.
// A Calendar Worker deploy therefore proves the intended boundary by reaching
// the Worker on those two paths while keeping /health behind host-level Access.
expectIncludes(
  calendarPublicOauthRollout,
  'Verify protected operator boundary and public OAuth paths',
  'Calendar public OAuth rollout',
);
expectIncludes(calendarPublicOauthRollout, 'start_status\" = \'405\'', 'Calendar public OAuth rollout');
expectIncludes(calendarPublicOauthRollout, 'callback_status\" = \'400\'', 'Calendar public OAuth rollout');
expectIncludes(calendarPublicOauthRollout, 'Calendar operator boundary is not Access-gated', 'Calendar public OAuth rollout');
expectExcludes(
  calendarPublicOauthRollout,
  'Verify Access still gates all Calendar paths before Bypass sync',
  'Calendar public OAuth rollout',
);
expectExcludes(
  calendarPublicOauthRollout,
  'calendar-oauth-access-bypass-sync.mjs sync',
  'Calendar public OAuth rollout',
);

expectIncludes(crm, 'working-directory: admin', 'CRM Pages');
expectIncludes(crm, '../node_modules/.bin/wrangler pages deploy dist', 'CRM Pages');
expectIncludes(crm, 'test -f admin/functions/api/whatsapp/embedded-signup/provision.js', 'CRM Pages');
expectExcludes(crm, 'npx wrangler pages deploy admin/dist', 'CRM Pages');
expectIncludes(crm, '--project-name "$CRM_PAGES_PROJECT"', 'CRM Pages');
expectIncludes(crm, "[ \"$CRM_PAGES_PROJECT\" != 'vishar-crm-production' ]", 'CRM Pages exact target');
expectIncludes(crm, 'node scripts/verify-crm-pages-production.mjs', 'CRM Pages target and Access preflight');
expectExcludes(crm, 'vishar-crm-production(-[a-z0-9-]+)?', 'CRM Pages lookalike target');
expectExcludes(crm, 'supabase db push', 'CRM Pages');
expectExcludes(crm, 'wrangler deploy --env', 'CRM Pages');
expectExcludes(crm, 'wrangler.team-admin.toml', 'CRM Pages');
// The production Instagram connector is live. Its browser origin is an exact,
// repository-owned deployment constant so an absent environment variable
// cannot silently ship a successful CRM build with both connection controls
// disabled. The preflight and artifact check must also reject an empty value.
expectIncludes(
  crm,
  'VITE_INSTAGRAM_CONNECTOR_ORIGIN: https://instagram.vishartattoo.com',
  'CRM Pages',
);
expectExcludes(crm, 'vars.CRM_PRODUCTION_INSTAGRAM_CONNECTOR_ORIGIN', 'CRM Pages');
expectIncludes(
  crm,
  'if [ "$VITE_INSTAGRAM_CONNECTOR_ORIGIN" != \'https://instagram.vishartattoo.com\' ]; then',
  'CRM Pages',
);
expectExcludes(crm, 'if [ -n "$VITE_INSTAGRAM_CONNECTOR_ORIGIN" ]', 'CRM Pages');
expectIncludes(crm, 'grep -R -Fq "$VITE_INSTAGRAM_CONNECTOR_ORIGIN" admin/dist', 'CRM Pages');

expectIncludes(database, 'supabase db reset --local --no-seed', 'production database');
expectIncludes(database, 'supabase db push --dry-run', 'production database');
expectIncludes(database, "'DEPLOY_PRIVATE_CRM_DATABASE'", 'production database');
expectIncludes(database, "RETAINED_STAGING_PROJECT_REF='gwaliusblwrzisrwnsvs'", 'production database');
expectExcludes(database, '--include-seed', 'production database');
expectExcludes(database, 'db reset --linked', 'production database');
expectExcludes(database, 'wrangler deploy', 'production database');
expectExcludes(database, 'wrangler pages deploy', 'production database');

expectIncludes(teamConfig, 'workers_dev = false', 'Team admin config');

// The production deployment runs `wrangler deploy --strict`, which compares the
// generated local configuration against the deployed Worker. Every value that
// `--strict` compares must therefore be declared in the production config and
// match the production Worker exactly, otherwise the deployment aborts on a
// permanent conflict and the only "fix" left would be dropping `--strict`.
expectIncludes(teamProductionConfig, 'name = "vishar-team-admin-production"', 'Team admin production config');
expectIncludes(teamProductionConfig, 'main = "workers/team-admin.js"', 'Team admin production config');
expectIncludes(teamProductionConfig, 'workers_dev = false', 'Team admin production config');
expectIncludes(teamProductionConfig, 'preview_urls = false', 'Team admin production config');
expectExcludes(teamProductionConfig, 'workers_dev = true', 'Team admin production config');
expectExcludes(teamProductionConfig, 'preview_urls = true', 'Team admin production config');

// The Worker's production Custom Domain (team.vishartattoo.com) was
// provisioned once, directly against the Cloudflare dashboard, before this
// config existed. `--strict` compares routes too, so declaring none here
// read as "delete the production route" and permanently aborted every
// deploy. The route must be declared and must be exactly the pre-provisioned
// one — narrower or different values are still rejected, since either would
// itself be a silent `--strict` conflict or a widened route.
expectIncludes(teamProductionConfig, 'routes = [', 'Team admin production config');
expectIncludes(teamProductionConfig, 'pattern = "team.vishartattoo.com"', 'Team admin production config');
expectIncludes(teamProductionConfig, 'zone_name = "vishartattoo.com"', 'Team admin production config');
expectIncludes(teamProductionConfig, 'custom_domain = true', 'Team admin production config');
expectIncludes(teamProductionConfig, 'enabled = true', 'Team admin production config');
expectIncludes(teamProductionConfig, 'previews_enabled = false', 'Team admin production config');
expectLineAbsent(teamProductionConfig, 'enabled = false', 'Team admin production config');
expectLineAbsent(teamProductionConfig, 'previews_enabled = true', 'Team admin production config');
expectExcludes(teamProductionConfig, 'pattern = "*', 'Team admin production config');
expectExcludes(teamProductionConfig, 'crm.vishartattoo.com', 'Team admin production config');
expectExcludes(teamProductionConfig, 'vishartattoo.com/*', 'Team admin production config');

expectIncludes(team, 'node scripts/test-team-admin-worker.mjs', 'Team admin');
expectIncludes(team, 'npm run check:team-admin-production-bundle', 'Team admin');
expectIncludes(team, "'DEPLOY_PRIVATE_CRM_TEAM_ADMIN'", 'Team admin');
expectIncludes(team, 'wrangler secret list', 'Team admin');
expectIncludes(team, "names.has('SUPABASE_SECRET_KEY')", 'Team admin');
// Both the secret pre-flight and the deploy must target the production config.
expectIncludes(team, 'secret list --config wrangler.team-admin.production.toml', 'Team admin');
expectIncludes(team, '--config wrangler.team-admin.production.toml', 'Team admin');
expectExcludes(team, '--config wrangler.team-admin.toml', 'Team admin');
expectIncludes(team, '--keep-vars', 'Team admin');
expectIncludes(team, '--strict', 'Team admin');
expectExcludes(team, 'wrangler secret put', 'Team admin');
expectExcludes(team, 'wrangler secret bulk', 'Team admin');
expectExcludes(team, '--domain', 'Team admin');
expectExcludes(team, '--route', 'Team admin');
expectExcludes(team, 'wrangler.toml --env', 'Team admin');
expectExcludes(team, 'wrangler.telegram', 'Team admin');
expectExcludes(team, 'wrangler.calendar', 'Team admin');
expectExcludes(team, 'supabase db push', 'Team admin');

// The summary must describe the declared route accurately: it now exists in
// the production config and must match the pre-provisioned domain, rather
// than claiming no route/custom domain is involved.
expectIncludes(team, 'team.vishartattoo.com', 'Team admin');
expectIncludes(team, 'pre-provisioned', 'Team admin');
expectExcludes(team, 'not performed by this workflow', 'Team admin');

// The Calendar connector is the only production Worker whose deployable
// configuration is generated rather than tracked, because the KV namespace ids
// and the Access audience name objects that do not exist yet. The boundary that
// matters here is that the generation is the *only* difference: it must still
// deploy one Worker, from the tracked entrypoint, with no cron, no drain and no
// reach into any other production surface.
expectIncludes(calendar, "'DEPLOY_PRIVATE_CRM_CALENDAR'", 'Calendar connector');
expectIncludes(calendar, 'CRM_PRODUCTION_CALENDAR_DEPLOY_ENABLED', 'Calendar connector');
expectIncludes(calendar, 'node scripts/generate-calendar-production-deploy-config.mjs', 'Calendar connector');
expectIncludes(calendar, 'node scripts/test-calendar-production-config.mjs', 'Calendar connector');
expectIncludes(calendar, 'npm run validate:calendar-production', 'Calendar connector');
expectIncludes(calendar, 'npm run check:calendar-production-bundle', 'Calendar connector');
expectIncludes(calendar, 'wrangler secret list', 'Calendar connector');
expectIncludes(calendar, '--strict', 'Calendar connector');
expectIncludes(calendar, '--dry-run', 'Calendar connector');
expectExcludes(calendar, 'wrangler pages deploy', 'Calendar connector');
expectExcludes(calendar, 'supabase db push', 'Calendar connector');
expectExcludes(calendar, 'wrangler secret put', 'Calendar connector');
expectExcludes(calendar, 'wrangler secret bulk', 'Calendar connector');
expectExcludes(calendar, 'wrangler.team-admin', 'Calendar connector');
expectExcludes(calendar, 'wrangler.telegram', 'Calendar connector');
expectExcludes(calendar, 'wrangler.calendar.staging.toml', 'Calendar connector');
expectExcludes(calendar, 'rulesets', 'Calendar connector');

// The production Calendar configuration is only safe while it stays inert and
// carries no retained-staging identifier.
const calendarProductionConfig = directivesOf(read('wrangler.calendar.production.toml'));
expectIncludes(calendarProductionConfig, 'name = "vishar-calendar-production"', 'Calendar production config');
expectIncludes(calendarProductionConfig, 'main = "workers/calendar-public-oauth.js"', 'Calendar production config');
expectIncludes(calendarProductionConfig, 'workers_dev = false', 'Calendar production config');
expectIncludes(calendarProductionConfig, 'preview_urls = false', 'Calendar production config');
expectIncludes(calendarProductionConfig, 'CALENDAR_DRAIN_ENABLED = "false"', 'Calendar production config');
expectIncludes(calendarProductionConfig, 'pattern = "calendar.vishartattoo.com"', 'Calendar production config');
expectIncludes(calendarProductionConfig, '[[ratelimits]]', 'Calendar production config');
expectLineAbsent(calendarProductionConfig, '[triggers]', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'crons', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'workers_dev = true', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'preview_urls = true', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'CALENDAR_DRAIN_ENABLED = "true"', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'gwaliusblwrzisrwnsvs', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'calendar-staging', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'pages.dev', 'Calendar production config');
expectExcludes(calendarProductionConfig, 'dd43224461504e898addeba5b7915142', 'Calendar production config');
expectExcludes(calendarProductionConfig, '93302bc4f35242c38358a16fcd4ab9a2', 'Calendar production config');

// Retained staging keeps the controls it already has. A rate limiter binding
// appearing there would be an unrequested change to a live environment.
expectExcludes(read('wrangler.calendar.staging.toml'), '[[ratelimits]]', 'Calendar staging config');

// ---------------------------------------------------------------------------
// Monzo connector: the reusable production gate and its pre-merge operator path
// ---------------------------------------------------------------------------
//
// The gate is reachable by workflow_dispatch and by workflow_call. Both must
// land on the same crm-production approval and the same approval phrases, so
// these assertions describe the gate itself rather than either entry point.

// Both YAML and the embedded shell use `#`, so dropping whole comment lines
// keeps an explanatory note from failing a check about actual behaviour.
const withoutComments = (text) => text
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

const monzo = read('.github/workflows/deploy-private-production-monzo.yml');
const monzoDirectives = withoutComments(monzo);
const monzoOperator = read('.github/workflows/monzo-production-operator.yml');

expectIncludes(monzo, 'environment: crm-production', 'Monzo connector');
expectIncludes(monzo, 'release/private-crm-rc*', 'Monzo connector');
expectIncludes(monzo, 'approved_sha', 'Monzo connector');
expectIncludes(monzo, 'workflow_call:', 'Monzo connector');
expectIncludes(monzo, 'DEPLOY_PRIVATE_CRM_MONZO_ONLY', 'Monzo connector');
expectIncludes(monzo, 'BOOTSTRAP_PRIVATE_CRM_MONZO_INERT', 'Monzo connector');
expectIncludes(monzo, 'CRM_PRODUCTION_MONZO_DEPLOY_ENABLED', 'Monzo connector');
expectIncludes(monzo, 'wrangler.monzo-api.production.toml', 'Monzo connector');
expectIncludes(monzo, '--strict', 'Monzo connector');
expectExcludes(monzo, 'environment: production\n', 'Monzo connector');
expectExcludes(monzoDirectives, '--keep-vars', 'Monzo connector');
expectExcludes(monzoDirectives, 'wrangler pages deploy', 'Monzo connector');
expectExcludes(monzoDirectives, 'supabase db push', 'Monzo connector');

// The deployed entrypoint must stay the rate-limiting gateway. Deploying the
// bare router would expose an unthrottled public webhook path.
expectExcludes(monzoDirectives, 'config wrangler.monzo-api.toml', 'Monzo connector');

// Validation must never sit behind the production approval, and the deploy job
// must never run without it.
{
  const jobs = monzo.split(/^  (?=[a-z][a-z0-9_-]*:$)/m);
  const validateJob = jobs.find((job) => job.startsWith('validate:'));
  const deployJob = jobs.find((job) => job.startsWith('deploy:'));
  if (!validateJob || !deployJob) throw new Error('Monzo connector: expected separate validate and deploy jobs');
  expectExcludes(validateJob, 'environment:', 'Monzo validate job');
  expectExcludes(validateJob, 'CLOUDFLARE_API_TOKEN', 'Monzo validate job');
  expectExcludes(validateJob, 'wrangler deploy --config', 'Monzo validate job');
  expectExcludes(validateJob, 'wrangler secret put', 'Monzo validate job');
  expectIncludes(deployJob, 'environment: crm-production', 'Monzo deploy job');
  expectIncludes(deployJob, 'needs: validate', 'Monzo deploy job');
}

// The operator path exists only because a workflow_dispatch workflow is not
// registered off the default branch. It must remain a trigger, never a second
// implementation of the gate and never a generic command bridge.
expectIncludes(monzoOperator, 'types: [edited]', 'Monzo operator');
expectIncludes(monzoOperator, 'uses: ./.github/workflows/deploy-private-production-monzo.yml', 'Monzo operator');
expectIncludes(monzoOperator, 'RUN_MONZO_PRODUCTION_VALIDATE:{0}', 'Monzo operator');
expectIncludes(monzoOperator, 'RUN_MONZO_PRODUCTION_BOOTSTRAP:{0}', 'Monzo operator');
expectIncludes(monzoOperator, 'RUN_MONZO_PRODUCTION_ROLLOUT:{0}', 'Monzo operator');
expectIncludes(monzoOperator, 'github.event.pull_request.head.sha', 'Monzo operator');
expectIncludes(monzoOperator, 'draft == true', 'Monzo operator');
expectIncludes(monzoOperator, 'merged == false', 'Monzo operator');
expectIncludes(monzoOperator, "state == 'open'", 'Monzo operator');
expectIncludes(monzoOperator, 'head.repo.full_name == github.repository', 'Monzo operator');
expectIncludes(monzoOperator, 'release/private-crm-rc34-monzo-production', 'Monzo operator');

// A marker keyed on the branch name rather than the exact head SHA would stay
// valid across pushes and silently authorise a later tree.
expectExcludes(monzoOperator, 'RUN_MONZO_PRODUCTION_VALIDATE -->', 'Monzo operator');
expectExcludes(monzoOperator, 'RUN_MONZO_PRODUCTION_BOOTSTRAP -->', 'Monzo operator');
expectExcludes(monzoOperator, 'RUN_MONZO_PRODUCTION_ROLLOUT -->', 'Monzo operator');

// The operator must hold no credential and must not be able to mutate anything
// on its own, nor become reachable from an ordinary push or PR open.
expectExcludes(monzoOperator, 'CLOUDFLARE_API_TOKEN', 'Monzo operator');
expectExcludes(monzoOperator, 'SUPABASE_SECRET_KEY', 'Monzo operator');
expectExcludes(withoutComments(monzoOperator), 'wrangler', 'Monzo operator');
expectExcludes(monzoOperator, 'types: [opened', 'Monzo operator');
expectExcludes(monzoOperator, 'types: [synchronize', 'Monzo operator');
expectExcludes(withoutComments(monzoOperator), 'pull_request_target', 'Monzo operator');
expectExcludes(withoutComments(monzoOperator), 'workflow_dispatch', 'Monzo operator');

const monzoProductionConfig = directivesOf(read('wrangler.monzo-api.production.toml'));
expectIncludes(monzoProductionConfig, 'name = "vishar-monzo-api-production"', 'Monzo production config');
expectIncludes(monzoProductionConfig, 'main = "workers/monzo-api-gateway.js"', 'Monzo production config');
expectIncludes(monzoProductionConfig, 'workers_dev = false', 'Monzo production config');
expectIncludes(monzoProductionConfig, 'preview_urls = false', 'Monzo production config');
expectIncludes(monzoProductionConfig, 'pattern = "monzo.vishartattoo.com"', 'Monzo production config');
expectIncludes(monzoProductionConfig, '[[ratelimits]]', 'Monzo production config');
expectIncludes(monzoProductionConfig, 'MONZO_RECONCILIATION_ENABLED = "true"', 'Monzo production config');
expectLineAbsent(monzoProductionConfig, '[triggers]', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'crons', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'workers_dev = true', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'preview_urls = true', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'MONZO_RECONCILIATION_ENABLED = "false"', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'gwaliusblwrzisrwnsvs', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'monzo-staging', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'MONZO_OAUTH_CLIENT_SECRET', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'MONZO_TOKEN_ENCRYPTION_KEY', 'Monzo production config');
expectExcludes(monzoProductionConfig, 'SUPABASE_SECRET_KEY', 'Monzo production config');

console.log('Private production release workflow boundaries: passed');

// The Instagram connector is the only Worker that holds refreshable provider
// user tokens, so its release gate is checked for the properties that keep that
// store isolated: its own Worker, its own KV namespaces, no secret values in
// the workflow, and no reach into any other production surface.
const instagramConfig = directivesOf(read('wrangler.instagram.production.toml'));

expectIncludes(instagram, 'WORKER_NAME: vishar-instagram-production', 'Instagram connector');
expectIncludes(instagram, 'EXPOSE_PRIVATE_CRM_INSTAGRAM', 'Instagram connector');
expectIncludes(instagram, 'CRM_PRODUCTION_INSTAGRAM_DEPLOY_ENABLED', 'Instagram connector');
expectIncludes(instagram, 'generate-instagram-production-deploy-config.mjs', 'Instagram connector');
expectIncludes(instagram, 'npm run scan:secrets', 'Instagram connector');
expectIncludes(instagram, 'secrets.CRM_PRODUCTION_SUPABASE_SECRET_KEY', 'Instagram connector');
expectIncludes(instagram, 'secrets.CRM_PRODUCTION_INSTAGRAM_APP_ID', 'Instagram connector');
expectIncludes(instagram, 'secrets.CRM_PRODUCTION_INSTAGRAM_APP_SECRET', 'Instagram connector');
expectIncludes(instagram, 'CANONICAL_INSTAGRAM_APP_ID', 'Instagram connector');
expectIncludes(instagram, 'SUPABASE_AUTH_CANARY_STATUS', 'Instagram connector');
expectIncludes(instagram, 'SUPABASE_PUBLISHABLE_AUTH_CANARY_STATUS', 'Instagram connector');
expectIncludes(instagram, 'WORKER_AUTH_CANARY_STATUS', 'Instagram connector');
expectIncludes(instagram, 'CANONICAL_SUPABASE_PUBLISHABLE_KEY', 'Instagram connector');
expectIncludes(instagram, '401|403) ;;', 'Instagram connector');
expectExcludes(instagram, 'if [ "$probe_status" != \'401\' ]', 'Instagram connector');
expectIncludes(
  instagram,
  'npx wrangler secret put SUPABASE_SECRET_KEY',
  'Instagram connector',
);
expectIncludes(
  instagram,
  'npx wrangler secret put INSTAGRAM_APP_SECRET',
  'Instagram connector',
);
if ((instagram.match(/wrangler secret put/g) ?? []).length !== 2) {
  throw new Error('Instagram connector: only the production Supabase backend key and Instagram app secret may be reconciled');
}

// A release must never provision or print a provider credential. The two
// narrowly allowed secret mutations reconcile the production Supabase backend
// key and rotated Instagram app secret from the protected environment. The
// connector must never reach another production surface from this gate.
for (const forbidden of [
  'wrangler secret bulk',
  'wrangler kv namespace create',
  'supabase db push',
  'wrangler pages deploy',
  'wrangler.whatsapp',
  'wrangler.gmail',
  'wrangler.calendar',
  'wrangler.monzo',
]) {
  expectExcludes(instagram, forbidden, 'Instagram connector');
}

// The tracked template stays inert. Everything that makes the connector live is
// generated at release time from explicitly supplied, non-secret values.
expectIncludes(instagramConfig, 'name = "vishar-instagram-production"', 'Instagram production config');
expectIncludes(instagramConfig, 'main = "workers/instagram-production-entry.js"', 'Instagram production config');
expectIncludes(instagramConfig, 'workers_dev = false', 'Instagram production config');
expectIncludes(instagramConfig, 'preview_urls = false', 'Instagram production config');
expectIncludes(instagramConfig, 'pattern = "instagram.vishartattoo.com"', 'Instagram production config');
expectIncludes(instagramConfig, 'INSTAGRAM_OAUTH_ENABLED = "false"', 'Instagram production config');
expectIncludes(instagramConfig, 'INSTAGRAM_DRAIN_ENABLED = "false"', 'Instagram production config');
expectExcludes(instagramConfig, '[triggers]', 'Instagram production config');
expectExcludes(instagramConfig, '[[kv_namespaces]]', 'Instagram production config');
expectExcludes(instagramConfig, 'INSTAGRAM_APP_SECRET', 'Instagram production config');
expectExcludes(instagramConfig, 'SUPABASE_SECRET_KEY', 'Instagram production config');
expectLineAbsent(instagramConfig, 'workers_dev = true', 'Instagram production config');

// ---------------------------------------------------------------------------
// The host split moves the CRM from one Access-gated host to two. Its ordering
// constraint is the whole point: the operator environment is never served
// without Access, and the public host keeps its protection until the operator
// host is protected, deployed and answering. These assertions are about that
// ordering being enforced in code rather than by whoever dispatches the run.
// ---------------------------------------------------------------------------

expectIncludes(hostSplit, 'SPLIT_CRM_HOSTS', 'CRM host split');
expectIncludes(hostSplit, 'CRM_PRODUCTION_DEPLOY_ENABLED', 'CRM host split');
expectIncludes(hostSplit, "VITE_CRM_SURFACE: ${{ inputs.stage == 'deploy-internal' && 'internal' || 'public' }}", 'CRM host split');
expectIncludes(hostSplit, 'node scripts/check-private-crm-artifact.mjs admin/dist', 'CRM host split');

// A public build carrying the operator surface would put the installation's
// own administration on the open web, so the gate refuses it by inspecting the
// artifact rather than trusting the input that produced it.
expectIncludes(hostSplit, 'The public build carries the internal surface. Refusing.', 'CRM host split');

// This gate deploys Pages only. It must never reach the database, a Worker or
// the public marketing site.
for (const forbidden of [
  'supabase db push',
  'wrangler deploy',
  'wrangler secret',
  'wrangler kv namespace create',
  'wrangler.whatsapp',
  'wrangler.gmail',
  'wrangler.calendar',
  'wrangler.monzo',
  'wrangler.team-admin',
]) {
  expectExcludes(hostSplit, forbidden, 'CRM host split');
}

// Protection before reachability, in both places it matters.
expectIncludes(
  hostSplitScript,
  'has no Access application yet; run protect-internal first',
  'CRM host split script',
);
expectIncludes(
  hostSplitScript,
  'has no Access application; refusing to deploy the operator build',
  'CRM host split script',
);
expectIncludes(hostSplitScript, 'is serving without Access. Stop.', 'CRM host split script');
expectIncludes(
  hostSplitScript,
  'has no production deployment; refusing to open',
  'CRM host split script',
);
expectIncludes(
  hostSplitScript,
  'lost its Access protection while opening',
  'CRM host split script',
);

// Opening the public host runs the full internal verification first, so the
// precondition cannot rot into a comment.
expectIncludes(hostSplitScript, 'async function beforeOpenPublic', 'CRM host split script');
expectIncludes(hostSplitScript, 'await verifyInternal(zone);', 'CRM host split script');

// An Access aud is the value that would help somebody forge a session. It is
// never printed, and neither is a raw policy body.
expectExcludes(hostSplitScript, 'app.aud', 'CRM host split script');
expectExcludes(hostSplitScript, 'JSON.stringify(policy)', 'CRM host split script');

// #1665 image dry run. Run the real gate script of the database workflow with
// synthetic event values; no network, secrets or Supabase.
{
  const step = database.split('- name: Verify exact release branch and explicit production gate')[1]
    ?.split('- name: Verify production Supabase target')[0];
  const script = step?.split('        run: |\n')[1]?.split('\n').map((line) => line.slice(10)).join('\n');
  if (!script) throw new Error('Database release gate script not found');
  const sha = 'a'.repeat(40);
  const dry = 'release/private-crm-rc1636-backend-auth-image-dry-run';
  const auto = 'release/private-crm-rc1636-backend-auth-today-database-only';
  const base = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: dry, GITHUB_SHA: sha, APPROVED_SHA: sha,
    GITHUB_ACTOR: 'owner', GITHUB_REPOSITORY_OWNER: 'owner', DEPLOY_REQUESTED: 'false',
    DEPLOY_ENABLED: 'true', APPROVAL_PHRASE: '', IMAGE_SNAPSHOT_ONLY: 'true',
    GITHUB_TRIGGERING_ACTOR: 'owner', GITHUB_RUN_ATTEMPT: '1', IMAGE_APPLY_APPROVED_SHA: '',
  };
  // Every answer must hold without errexit too: bash 3.2 does not stop on a failed [[ ]].
  if (!script.includes('set -euo pipefail')) throw new Error('Database release gate must keep strict mode');
  const variants = { errexit: script, 'no errexit': script.replace('set -euo pipefail', 'set -uo pipefail') };
  const admitted = (body, change) => spawnSync('bash', ['-c', body], { env: { PATH: process.env.PATH, ...base, ...change } }).status === 0;
  const phrase = 'DEPLOY_PRIVATE_CRM_DATABASE';
  const cases = [
    ['dry run from the dry-run ref', {}, true],
    ['push of the dry-run ref', { GITHUB_EVENT_NAME: 'push' }, false],
    ['push that claims deploy', { GITHUB_EVENT_NAME: 'push', DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: phrase }, false],
    ['deploy=true', { DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: phrase }, false],
    ['deploy=true without the snapshot', { DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: phrase, IMAGE_SNAPSHOT_ONLY: 'false' }, false],
    ['dry run without the snapshot', { IMAGE_SNAPSHOT_ONLY: 'false' }, false],
    ['empty deploy value', { DEPLOY_REQUESTED: '' }, false],
    ['wrong actor', { GITHUB_ACTOR: 'someone' }, false],
    ['wrong SHA', { APPROVED_SHA: 'b'.repeat(40) }, false],
    ['canonical ref', { GITHUB_REF_NAME: 'agent/platform-telegram-self-service' }, false],
    ['foreign release ref', { GITHUB_REF_NAME: 'release/private-crm-rc1636-inventory-image-dry-run' }, false],
    ['suffixed dry-run ref', { GITHUB_REF_NAME: `${dry}-2` }, false],
    ['other image dry-run ref', { GITHUB_REF_NAME: 'release/private-crm-rc1636-other-image-dry-run' }, false],
    ['suffixed database-only ref', { GITHUB_REF_NAME: `${auto}-2` }, false],
    ['push from a foreign ref', { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'release/private-crm-rc7-x', DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: phrase, IMAGE_SNAPSHOT_ONLY: '' }, false],
  ];
  // The snapshot flag opens nothing on an ordinary ref.
  const ordinary = { GITHUB_REF_NAME: auto, IMAGE_SNAPSHOT_ONLY: 'false' };
  const go = { DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: phrase };
  const push = { ...ordinary, ...go, GITHUB_EVENT_NAME: 'push', IMAGE_SNAPSHOT_ONLY: '' };
  cases.push(
    ['ordinary dry run', ordinary, true],
    ['ordinary deploy', { ...ordinary, ...go }, true],
    ['ordinary automatic push', push, true],
    ['wrong actor on the automatic push', { ...push, GITHUB_ACTOR: 'someone' }, false],
    ['ordinary dispatch dry run', { ...ordinary, GITHUB_REF_NAME: 'release/private-crm-rc7-x' }, true],
    ['ordinary deploy without phrase', { ...ordinary, DEPLOY_REQUESTED: 'true' }, false],
    ['image snapshot dry run on the ordinary ref', { GITHUB_REF_NAME: auto }, false],
    ['image snapshot deploy on the ordinary ref', { GITHUB_REF_NAME: auto, ...go }, false],
    ['image dry run from another release', { GITHUB_REF_NAME: 'release/private-crm-rc7-backend-auth-image-dry-run' }, false],
  );
  // The one image apply: every condition is needed.
  const apply = 'release/private-crm-rc1636-backend-auth-image-apply';
  const applyPhrase = 'APPLY_PRIVATE_IMAGE_20261223084100_ONLY';
  const approved = { GITHUB_REF_NAME: apply, DEPLOY_REQUESTED: 'true', APPROVAL_PHRASE: applyPhrase,
    IMAGE_APPLY_APPROVED_SHA: sha };
  cases.push(['approved image apply', approved, true]);
  for (const [name, change] of Object.entries({
    'no owner variable': { IMAGE_APPLY_APPROVED_SHA: '' },
    'variable names another SHA': { IMAGE_APPLY_APPROVED_SHA: 'b'.repeat(40) },
    'general phrase': { APPROVAL_PHRASE: phrase },
    'releases disabled': { DEPLOY_ENABLED: 'false' },
    'deploy=false': { DEPLOY_REQUESTED: 'false' },
    'no snapshot': { IMAGE_SNAPSHOT_ONLY: 'false' },
    'push event': { GITHUB_EVENT_NAME: 'push' },
    'other actor': { GITHUB_ACTOR: 'someone' },
    're-run by another actor': { GITHUB_TRIGGERING_ACTOR: 'someone' },
    're-run': { GITHUB_RUN_ATTEMPT: '2' },
    'suffixed ref': { GITHUB_REF_NAME: `${apply}-2` },
    'another release': { GITHUB_REF_NAME: 'release/private-crm-rc7-backend-auth-image-apply' },
  })) cases.push([`image apply with ${name}`, { ...approved, ...change }, false]);
  cases.push(['apply phrase on the ordinary ref', { ...ordinary, ...go, APPROVAL_PHRASE: applyPhrase }, false]);
  // The caption refs stay retired, whatever is asked.
  for (const ref of ['release/private-crm-rc1665-backend-auth-caption-apply',
    'release/private-crm-rc1665-backend-auth-caption-dry-run']) {
    for (const IMAGE_SNAPSHOT_ONLY of ['true', 'false']) {
      cases.push(
        [`dry run of ${ref}, snapshot ${IMAGE_SNAPSHOT_ONLY}`, { GITHUB_REF_NAME: ref, IMAGE_SNAPSHOT_ONLY }, false],
        [`deploy of ${ref}, snapshot ${IMAGE_SNAPSHOT_ONLY}`, { GITHUB_REF_NAME: ref, IMAGE_SNAPSHOT_ONLY, ...go }, false],
      );
    }
  }
  // Creating the apply ref starts no release: of every branch-filtered push
  // trigger only this validation workflow matches it.
  const matches = (ref, pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`).test(ref);
  const started = fs.readdirSync(new URL('../.github/workflows', import.meta.url)).filter((file) => {
    const push = read(`.github/workflows/${file}`).split(/^on:.*$/m)[1]?.split(/^[a-z]/m)[0]
      ?.split(/^ {2}push:.*$/m)[1]?.split(/^ {2}[a-z_]+:/m)[0];
    const branches = push?.match(/branches:\s*(\[[^\]]*\]|(?:\n\s*(?:-.*|#.*))+)/)?.[1];
    if (!branches) return false;
    const patterns = branches.startsWith('[') ? branches.slice(1, -1).split(',')
      : branches.split('\n').filter((line) => line.trim().startsWith('-')).map((line) => line.trim().slice(1));
    return patterns.map((item) => item.trim().replace(/^['"]|['"]$/g, '')).reduce((hit, pattern) => (
      pattern.startsWith('!') ? hit && !matches(apply, pattern.slice(1)) : hit || matches(apply, pattern)), false);
  });
  if (started.join() !== 'whatsapp-production-onboarding-validation.yml') {
    throw new Error(`Image apply ref must start no release, matched: ${started.join()}`);
  }
  for (const [name, change, expected] of cases) {
    for (const [mode, body] of Object.entries(variants)) {
      if (admitted(body, change) !== expected) throw new Error(`Database release gate (${mode}): ${name} must be ${expected ? 'admitted' : 'refused'}`);
    }
  }
  // Creating the dry-run ref must not start the database or the full release.
  expectExcludes(database.split('workflow_dispatch:')[0], 'image-dry-run', 'Database push trigger');
  expectIncludes(privateRelease, "'!release/private-crm-rc*-backend-auth-*'", 'Image dry-run ref starts no private release');
  expectIncludes(database, 'if: always() && inputs.image_snapshot_only && inputs.deploy', 'Image readback runs after a failed push');
  for (const step of ['--evidence', '--preflight', '--readback']) {
    expectIncludes(database, `node scripts/private-image-apply-gate.mjs ${step}`, `Image apply ${step}`);
  }
}

// The dry run of 25 December died on a busy local database port. Run the real
// start step with stand-ins: it must reserve the ports, retry from a stopped
// stack and still fail when the stack never starts.
{
  const script = database.split('- name: Start clean local Supabase stack')[1]
    ?.split('- name: Reset local database')[0].split('        run: |\n')[1]
    ?.split('\n').map((line) => line.slice(10)).join('\n');
  if (!script) throw new Error('Local stack start script not found');
  const start = (succeedsOn, { reserved = '', sysctlFails = '' } = {}) => {
    const stubs = `n=0
sysctl() { [ "${sysctlFails}" != read ] || return 1; echo "${reserved}"; }
sudo() { echo "sudo $*"; [ "${sysctlFails}" != write ]; }
sleep() { :; }
ss() { :; }
supabase() { echo "supabase $*"; [ "$1" = start ] || return 0; n=$((n+1)); [ "$n" -ge ${succeedsOn} ]; }
`;
    const run = spawnSync('bash', ['-c', stubs + script], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    return { status: run.status, calls: run.stdout.split('\n').filter((line) => /^(sudo|supabase) /.test(line)).join(';') };
  };
  const reserve = 'sudo sysctl -w net.ipv4.ip_local_reserved_ports=54320-54324';
  const retried = start(2);
  if (retried.status !== 0 || retried.calls !== `${reserve};supabase start;supabase stop --no-backup;supabase start`) {
    throw new Error(`Local stack start must retry after a failure: ${retried.status} ${retried.calls}`);
  }
  const merged = start(1, { reserved: '8080,9000-9001' });
  if (merged.status !== 0 || !merged.calls.startsWith(
    'sudo sysctl -w net.ipv4.ip_local_reserved_ports=8080,9000-9001,54320-54324;supabase start')) {
    throw new Error(`Existing port reservations must be kept: ${merged.calls}`);
  }
  for (const sysctlFails of ['read', 'write']) {
    const refused = start(1, { sysctlFails });
    if (refused.status === 0 || refused.calls.includes('supabase')) {
      throw new Error(`Local stack must not start when the reservation ${sysctlFails} fails`);
    }
  }
  const never = start(9);
  if (never.status === 0 || never.calls.split('supabase start').length !== 4) {
    throw new Error('Local stack start must give up after three attempts');
  }
}

console.log('CRM host split gate boundaries: passed');

// Automated Instagram Worker releases must be as strongly gated as the
// manual production workflow. A code-only ref is never allowed into the
// broad CRM/Supabase/Telegram production release.
for (const needle of [
  "release/private-crm-rc*-instagram-code-only-*",
  "github.actor == github.repository_owner",
  "github.run_attempt == 1",
  "^release/private-crm-rc[0-9]+-instagram-code-only-[a-z0-9-]+$",
  "Canonical CRM branch moved or differs from this release snapshot.",
  "Instagram release ref moved after the workflow started.",
  "Required canonical exact-head workflow is not green",
  "'Static Validation'",
  "'CRM and booking validation'",
  "'WhatsApp production onboarding validation'",
  "'Gmail production validation'",
  "'Booking host validation'",
  "CRM_PRODUCTION_INSTAGRAM_DEPLOY_ENABLED",
  "Verify unchanged live Instagram capability flags before mutation",
  "Unexpected production Instagram secret name set",
  "INSTAGRAM_OAUTH_ENABLED', 'true'",
  "INSTAGRAM_DRAIN_ENABLED', 'true'",
  "Production Instagram capability drift: INSTAGRAM_ENRICHMENT_ENABLED",
  "ENABLE_INSTAGRAM_ENRICHMENT: ${{ github.event_name == 'push' && 'true' || inputs.enable_enrichment }}",
  "EXPOSE_PRIVATE_CRM_INSTAGRAM",
  "AUTO_EXACT_HEAD_RELEASE",
  "npx wrangler deploy",
  "--strict",
]) {
  expectIncludes(instagram, needle, 'Instagram exact-head automatic release');
}
expectIncludes(privateRelease, "'!release/private-crm-rc*-instagram-code-only*'", 'Instagram isolated release');
expectExcludes(instagram, 'supabase db push', 'Instagram isolated release');
expectExcludes(instagram, 'wrangler pages deploy', 'Instagram isolated release');
expectExcludes(instagram, 'wrangler.whatsapp-drain', 'Instagram isolated release');
expectExcludes(instagram, 'wrangler.telegram-drain', 'Instagram isolated release');
