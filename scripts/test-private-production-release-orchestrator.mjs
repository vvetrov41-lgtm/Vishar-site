import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/private-production-release.yml');
const observer = read('.github/workflows/private-production-release-observer.yml');
const crmOnly = read('.github/workflows/deploy-private-production-crm.yml');
const telegramRollback = read('.github/workflows/deploy-private-production-telegram.yml');

const expectIncludes = (text, needle, label) => {
  if (!text.includes(needle)) throw new Error(`${label}: missing ${needle}`);
};
const expectExcludes = (text, needle, label) => {
  if (text.includes(needle)) throw new Error(`${label}: forbidden ${needle}`);
};
const count = (text, needle) => text.split(needle).length - 1;
const expectOrder = (text, first, second, label) => {
  const a = text.indexOf(first);
  const b = text.indexOf(second);
  if (a < 0 || b < 0 || a >= b) {
    throw new Error(`${label}: expected ${first} before ${second}`);
  }
};

expectIncludes(workflow, "- 'release/private-crm-rc*'", 'release trigger');
expectIncludes(workflow, "- '!release/private-crm-rc*-inventory-*'", 'read-only inventory trigger exclusion');
expectIncludes(workflow, "- '!release/private-crm-rc*-backend-auth-*'", 'isolated backend-auth trigger exclusion');
expectIncludes(workflow, "- '!release/private-crm-rc*-whatsapp-webhook-only'", 'isolated WhatsApp webhook trigger exclusion');
expectIncludes(workflow, 'release/private-crm-rc*-inventory-*)', 'read-only inventory runtime exclusion');
expectIncludes(workflow, 'release/private-crm-rc*-backend-auth*)', 'isolated backend-auth runtime exclusion');
expectIncludes(workflow, 'release/private-crm-rc*-whatsapp-webhook-only)', 'isolated WhatsApp webhook runtime exclusion');
expectIncludes(workflow, 'workflow_dispatch:', 'release trigger');
expectExcludes(workflow, 'approved_sha:', 'zero-input release');
expectExcludes(workflow, 'approval_phrase:', 'zero-input release');
expectExcludes(workflow, 'linking_approval_phrase:', 'zero-input release');
expectExcludes(workflow, 'linking_rollback_phrase:', 'zero-input release');

if (count(workflow, 'environment: crm-production') !== 1) {
  throw new Error('release gate: exactly one crm-production environment gate is required');
}

const deployMarker = '\n  deploy:\n';
const deployIndex = workflow.indexOf(deployMarker);
if (deployIndex < 0) throw new Error('release workflow: deploy job missing');
const validationSection = workflow.slice(0, deployIndex);
const deploySection = workflow.slice(deployIndex);

expectExcludes(validationSection, 'secrets.', 'validation jobs');
expectExcludes(validationSection, 'environment: crm-production', 'validation jobs');
expectIncludes(deploySection, 'needs:', 'deploy job');
expectIncludes(deploySection, '- validate-release', 'deploy job');
expectIncludes(deploySection, '- validate-crm', 'deploy job');
expectIncludes(deploySection, '- validate-database', 'deploy job');
expectIncludes(deploySection, 'environment: crm-production', 'deploy job');
expectIncludes(deploySection, 'if: github.actor == github.repository_owner', 'release authorization');
expectIncludes(deploySection, '[ "$GITHUB_ACTOR" = "$GITHUB_REPOSITORY_OWNER" ]', 'release authorization');

expectIncludes(workflow, 'REQUIRED_RELEASE_FOUNDATION_SHA: cbcb5fa1e5e8559fadd98c9681c6de7ea8549687', 'release lineage');
expectIncludes(workflow, 'git merge-base --is-ancestor "$REQUIRED_RELEASE_FOUNDATION_SHA" "$GITHUB_SHA"', 'release lineage');
expectIncludes(workflow, 'git ls-remote origin', 'release immutability');
expectIncludes(workflow, 'refs/heads/${GITHUB_REF_NAME}', 'release immutability');
expectIncludes(workflow, '[ "$remote_sha" = "$GITHUB_SHA" ]', 'release immutability');
expectIncludes(workflow, 'CRM_PRODUCTION_DB_DEPLOY_ENABLED', 'database kill switch');
expectIncludes(workflow, 'CRM_PRODUCTION_DEPLOY_ENABLED', 'CRM kill switch');

expectIncludes(deploySection, "RETAINED_STAGING_PROJECT_REF='gwaliusblwrzisrwnsvs'", 'production target');
expectIncludes(deploySection, '[ "$PROJECT_URL" = "https://${PROJECT_REF}.supabase.co" ]', 'production target');
expectExcludes(deploySection, 'db reset --linked', 'production database');
expectExcludes(deploySection, '--include-seed', 'production database');
expectOrder(workflow, '- name: Dry-run production migrations', '- name: Apply production migrations', 'database rollout');
expectOrder(workflow, '- name: Preflight Cloudflare Pages target before mutation', '- name: Apply production migrations', 'pre-mutation Pages control-plane check');
expectOrder(workflow, '- name: Verify exact Telegram production Worker secret names before mutation', '- name: Apply production migrations', 'pre-mutation Telegram secret inventory');
expectOrder(workflow, '- name: Telegram production preflight before mutation', '- name: Apply production migrations', 'pre-mutation Telegram control-plane check');
expectOrder(workflow, '- name: Apply production migrations', '- name: Verify no production migrations remain', 'database readback');
expectIncludes(deploySection, 'supabase db push --dry-run', 'database rollout');
// Run the workflow's actual apply body and ledger checker with offline fixtures.
expectIncludes(deploySection, "GITHUB_REF_TYPE\" = 'branch'", 'deploy requires branch ref');
expectIncludes(deploySection, '      - name: Dry-run production migrations\n        run: supabase db push --dry-run\n', 'native dry run');
expectOrder(deploySection, 'production-migrations.txt" --generic-release', '- name: Dry-run production migrations', 'early migration policy');
const applyStep = deploySection.split('      - name: Apply production migrations\n')[1]
  .split('\n      - name: ')[0];
const applyBody = applyStep.split('        run: ')[1].replace(/^\|\n/, '').replace(/^ {10}/gm, '');
const fixture = fs.mkdtempSync(join(tmpdir(), 'private-release-ledger-'));
try {
  const migrations = join(fixture, 'supabase/migrations');
  fs.mkdirSync(migrations, { recursive: true });
  const versions = ['0001', '20261209215959', '20261209220000', '20261209220001'];
  const sha = 'a'.repeat(40);
  for (const version of versions) fs.writeFileSync(join(migrations, version + '_fixture.sql'), '');
  for (const [label, applied, checkout, dirty, status, diagnostic, remote = sha, reissued = false] of [
    ['protected migration in middle of pending list', 1, sha, '', 1, /20261209220000.*Worker-first/],
    ['protected migration first pending', 2, sha, '', 1, /20261209220000.*Worker-first/],
    ['reissued intake requires Worker first', 3, sha, '', 1, /20261209220001.*Worker-first/, sha, true],
    ['reissued intake already live', 4, sha, '', 0, undefined, sha, true],
    ['unrelated pending', 3, sha, '', 0],
    ['no pending', 4, sha, '', 0],
    ['wrong checkout', 4, 'b'.repeat(40), '', 1],
    ['moved remote branch', 4, sha, '', 1, /Release branch moved/, 'b'.repeat(40)],
    ['dirty source', 4, sha, '?? supabase/migrations/extra.sql', 1],
    ['unreadable source status', 4, sha, null, 99],
    ['unknown ledger', 0, sha, '', 1, /Empty production/],
  ]) {
    const original = join(migrations, versions[3] + '_fixture.sql');
    const moved = join(migrations, versions[3] + '_optional_email_operator_intake.sql');
    if (reissued) fs.renameSync(original, moved);
    const result = spawnSync('bash', ['-e', '-c', `
      git() {
        case "$*" in
          'rev-parse HEAD') printf '%s\n' "$CHECKOUT_SHA" ;;
          'ls-remote --exit-code origin refs/heads/release/private-crm-rc9')
            printf '%s\trefs/heads/release/private-crm-rc9\n' "$REMOTE_SHA" ;;
          'status --short') [ "$STATUS_READABLE" = true ] || return 99; printf '%s\n' "$DIRTY_SOURCE" ;;
          *) return 99 ;;
        esac
      }
      supabase() {
        case "$*" in
          'migration list') printf '%s\n' "$LEDGER" ;;
          'db push') echo PUSH_REACHED ;;
          *) return 99 ;;
        esac
      }
      node() { command node "$LEDGER_CHECKER" "\${@:2}"; }
    ` + applyBody], {
      cwd: fixture,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: fixture, GITHUB_SHA: sha,
        GITHUB_REF_NAME: 'release/private-crm-rc9', REMOTE_SHA: remote,
        CHECKOUT_SHA: checkout, DIRTY_SOURCE: dirty ?? '', STATUS_READABLE: String(dirty !== null),
        LEDGER_CHECKER: fileURLToPath(new URL('./check-production-migration-ledger.mjs', import.meta.url)),
        LEDGER: versions.map((version, i) => `${version} | ${i < applied ? version : ''} | t`).join('\n'),
      },
    });
    if (reissued) fs.renameSync(moved, original);
    assert.equal(result.status, status, label + ': ' + result.stderr);
    assert.equal(result.stdout.includes('PUSH_REACHED'), status === 0, label);
    if (diagnostic) assert.match(result.stderr, diagnostic, label);
  }
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}

expectIncludes(deploySection, "[ \"$CRM_PAGES_PROJECT\" = 'vishar-crm-production' ]", 'exact Pages target');
expectIncludes(deploySection, 'node scripts/verify-crm-pages-production.mjs', 'Pages target and Access preflight');
expectExcludes(deploySection, 'vishar-crm-production(-[a-z0-9-]+)?', 'Pages lookalike target');

expectIncludes(deploySection, "[ \"$CRM_ORIGIN\" = 'https://crm.vishartattoo.com' ]", 'CRM target');
expectIncludes(deploySection, 'wrangler pages deploy dist', 'CRM deploy');
expectIncludes(deploySection, '--commit-hash "$GITHUB_SHA"', 'CRM deploy');
expectIncludes(deploySection, '/pages/projects/${CRM_PAGES_PROJECT}/deployments', 'CRM readback');
expectIncludes(deploySection, 'deployment_trigger?.metadata?.commit_hash === process.env.GITHUB_SHA', 'CRM readback');
expectIncludes(deploySection, 'Exact production Pages commit was not found', 'CRM readback');

expectIncludes(deploySection, 'generate-telegram-production-deploy-config.mjs "$preflight_config" --enable-linking', 'Telegram linking preservation');
expectIncludes(deploySection, 'TELEGRAM_LINKING_ENABLED = "true"', 'Telegram linking preservation');
expectIncludes(deploySection, 'GMAIL_SHARED_DRAIN_ENABLED = "true"', 'Gmail shared drain preservation');
expectIncludes(deploySection, 'service = "vishar-gmail-production"', 'Gmail service binding preservation');
expectOrder(workflow, '- name: Telegram production preflight', '- name: Dry-run Telegram shared scheduler', 'Telegram rollout');
expectOrder(workflow, '- name: Dry-run Telegram shared scheduler', '- name: Deploy Telegram shared scheduler', 'Telegram rollout');
if (count(deploySection, 'node scripts/preflight-telegram-production.mjs') < 4) {
  throw new Error('Telegram rollout: preflight must run before the first production mutation, before deploy and after deploy');
}
expectIncludes(deploySection, 'WRANGLER_OUTPUT_FILE_PATH', 'Telegram version evidence');
expectIncludes(deploySection, 'wrangler versions list', 'Telegram version readback');
expectIncludes(deploySection, 'Verify live Telegram HTTP boundary', 'Telegram live readback');

expectIncludes(observer, "- 'release/private-crm-rc*'", 'release observer trigger');
expectIncludes(observer, "- '!release/private-crm-rc*-inventory-*'", 'release observer inventory exclusion');
expectIncludes(observer, "- '!release/private-crm-rc*-backend-auth-*'", 'release observer backend-auth exclusion');
expectIncludes(observer, "- '!release/private-crm-rc*-whatsapp-webhook-only'", 'release observer WhatsApp webhook exclusion');
expectIncludes(observer, 'release/private-crm-rc*-inventory-*)', 'release observer runtime inventory exclusion');
expectIncludes(observer, 'release/private-crm-rc*-backend-auth*)', 'release observer runtime backend-auth exclusion');
expectIncludes(observer, 'release/private-crm-rc*-whatsapp-webhook-only*)', 'release observer runtime WhatsApp webhook exclusion');
expectIncludes(observer, 'actions: read', 'release observer permissions');
expectIncludes(observer, 'statuses: write', 'release observer permissions');
expectIncludes(observer, 'if: github.actor == github.repository_owner', 'release observer authorization');
expectIncludes(observer, "context='vishar/private-production-release'", 'release observer status context');
expectIncludes(observer, 'statuses/${GITHUB_SHA}', 'release observer exact-SHA status');
expectIncludes(observer, 'actions/workflows/private-production-release.yml/runs?event=push&per_page=30', 'release observer exact workflow');
expectIncludes(observer, 'run?.head_sha === process.env.TARGET_SHA', 'release observer exact-SHA discovery');
expectIncludes(observer, 'run.head_sha !== process.env.TARGET_SHA', 'release observer exact-SHA readback');
expectIncludes(observer, 'runs_file="$RUNNER_TEMP/private-production-release-runs.json"', 'release observer bounded JSON handling');
expectIncludes(observer, 'run_file="$RUNNER_TEMP/private-production-release-run.json"', 'release observer bounded JSON handling');
expectIncludes(observer, "fs.readFileSync(process.argv[2], 'utf8')", 'release observer bounded JSON handling');
expectExcludes(observer, 'RUNS="$runs"', 'release observer ARG_MAX boundary');
expectExcludes(observer, 'RUN="$run"', 'release observer ARG_MAX boundary');
expectExcludes(observer, 'environment: crm-production', 'release observer isolation');
expectExcludes(observer, 'secrets.', 'release observer isolation');
for (const forbidden of [
  'supabase db push',
  'wrangler deploy',
  'wrangler pages deploy',
  'wrangler secret',
  'activate-telegram-webhook.mjs',
]) {
  expectExcludes(observer, forbidden, 'release observer mutation boundary');
}

// The automatic CRM-only path deliberately reuses the already-isolated
// backend-auth namespace. The full release and its observer exclude that whole
// namespace, while the dedicated CRM workflow accepts only one exact subtype.
expectIncludes(crmOnly, "- 'release/private-crm-rc*-backend-auth-crm-only'", 'CRM-only automatic trigger');
expectIncludes(crmOnly, 'workflow_dispatch:', 'CRM-only emergency/manual path');
expectIncludes(crmOnly, 'actions: read', 'CRM-only exact-head CI permission');
expectIncludes(crmOnly, 'PRODUCT_BRANCH: agent/platform-telegram-self-service', 'CRM-only canonical source');
expectIncludes(crmOnly, "VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED: ${{ vars.CRM_PRODUCTION_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED || 'false' }}", 'CRM-only persistent creative history read setting');
expectIncludes(crmOnly, 'node scripts/check-creative-observation-artifact.mjs admin/dist "$VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED"', 'CRM-only creative history artifact gate');
expectIncludes(crmOnly, '^release/private-crm-rc[0-9]+-backend-auth-crm-only$', 'CRM-only anchored release ref');
expectIncludes(crmOnly, '[ "$GITHUB_ACTOR" = "$GITHUB_REPOSITORY_OWNER" ]', 'CRM-only owner authorization');
expectIncludes(crmOnly, 'canonical_sha="$(git ls-remote origin "refs/heads/$PRODUCT_BRANCH"', 'CRM-only canonical readback');
expectIncludes(crmOnly, 'operator_sha="$(git ls-remote origin "refs/heads/$GITHUB_REF_NAME"', 'CRM-only immutable ref readback');
for (const required of [
  'Static Validation',
  'CRM and booking validation',
  'Gmail production validation',
  'Booking host validation',
  'WhatsApp production onboarding validation',
]) {
  expectIncludes(crmOnly, `'${required}'`, 'CRM-only required exact-head CI');
}
expectIncludes(crmOnly, 'CRM_PRODUCTION_DEPLOY_ENABLED', 'CRM-only kill switch');
expectIncludes(crmOnly, "'DEPLOY_PRIVATE_CRM_ONLY'", 'CRM-only explicit dispatch compatibility');
expectIncludes(crmOnly, "[ \"$CRM_PAGES_PROJECT\" != 'vishar-crm-production' ]", 'CRM-only exact Pages target');
expectIncludes(crmOnly, "[ \"$CRM_ORIGIN\" != 'https://crm.vishartattoo.com' ]", 'CRM-only exact origin');
expectIncludes(crmOnly, 'node scripts/verify-crm-pages-production.mjs', 'CRM-only Pages and Access preflight');
expectIncludes(crmOnly, 'Deploy CRM Pages project with its Functions', 'CRM-only mutation');
expectIncludes(crmOnly, 'Read back exact CRM Pages deployment', 'CRM-only exact deployment readback');
expectIncludes(crmOnly, 'deployment_trigger?.metadata?.commit_hash === process.env.GITHUB_SHA', 'CRM-only exact SHA readback');
expectIncludes(crmOnly, 'Re-verify production Pages target and Access boundary', 'CRM-only post-deploy control-plane readback');
// crm.vishartattoo.com is the public CRM now, so its HTTP acceptance changed
// direction: the host must serve rather than redirect. The operator assertion
// beside it is what keeps that from being a licence for everything to open -
// a deploy of the public CRM has no business changing app.vishartattoo.com,
// so this gate refuses to finish if it has.
expectIncludes(crmOnly, 'Verify the public CRM serves and the operator host does not follow it', 'CRM-only HTTP acceptance');
expectIncludes(crmOnly, 'Public CRM origin answered $status, expected 200.', 'CRM-only public reachability');
expectIncludes(crmOnly, 'https://app.vishartattoo.com/', 'CRM-only operator host assertion');
expectIncludes(crmOnly, 'expected an Access redirect.', 'CRM-only operator host assertion');

// The public build must never carry the operator surface. This is the artifact
// check, not the input that produced it.
expectIncludes(crmOnly, 'VITE_CRM_SURFACE: public', 'CRM-only public surface');
expectIncludes(crmOnly, 'The public CRM build carries the internal surface. Refusing.', 'CRM-only surface refusal');
expectOrder(crmOnly, '- name: Preflight exact production Pages target and Access boundary', '- name: Verify production Supabase Auth URLs (read only)', 'CRM-only pre-mutation control-plane check');
expectOrder(crmOnly, '- name: Recheck automatic CRM-only source immediately before mutation', '- name: Verify production Supabase Auth URLs (read only)', 'CRM-only immutable source recheck');
expectOrder(crmOnly, '- name: Deploy CRM Pages project with its Functions', '- name: Read back exact CRM Pages deployment', 'CRM-only Pages readback');
expectExcludes(crmOnly, 'supabase db push', 'CRM-only database mutation boundary');

// Both hosts ship from one SHA, operator first, and the release changes no
// Auth or Access setting. One-host stages stay manual, so a push cannot drift
// the two CRMs apart again.
expectIncludes(crmOnly, 'node scripts/build-crm-pair.mjs', 'CRM paired build');
expectOrder(crmOnly, 'wrangler pages deploy dist-internal', '- name: Deploy CRM Pages project with its Functions', 'CRM paired deploy order');
expectIncludes(crmOnly, 'node scripts/crm-host-split.mjs deploy-internal-readback', 'CRM paired operator readback');
expectExcludes(crmOnly, '-X PATCH', 'CRM release Auth mutation boundary');
for (const stage of ['deploy-internal', 'open-public']) {
  expectExcludes(read('.github/workflows/crm-host-split-operator.yml'), `- 'release/private-crm-rc*-inventory-host-split-${stage}-*'`, 'One-host CRM push release');
}
expectExcludes(crmOnly, 'wrangler deploy --config', 'CRM-only Worker mutation boundary');
expectExcludes(crmOnly, 'wrangler secret put', 'CRM-only secret mutation boundary');
expectExcludes(crmOnly, 'wrangler secret bulk', 'CRM-only secret mutation boundary');

for (const forbidden of [
  'activate-telegram-webhook.mjs',
  'wrangler secret put',
  'wrangler secret bulk',
  'supabase db reset --linked',
  'wrangler pages deploy ../',
  'wrangler.toml --env production',
]) {
  expectExcludes(workflow, forbidden, 'release mutation boundary');
}

// The automatic happy path must not remove the explicit emergency rollback path.
expectIncludes(telegramRollback, 'disable_linking:', 'Telegram rollback');
expectIncludes(telegramRollback, 'DISABLE_TELEGRAM_LINKING', 'Telegram rollback');
expectIncludes(telegramRollback, 'legacy_artist_fallback_retained: true', 'Telegram rollback');

// Every full release redeploys the shared scheduler. Generating its config
// without --enable-meta-ads silently set META_ADS_DRAIN_ENABLED=false on
// 2026-10-15 and left Meta CAPI conversions pending. Both release paths must
// keep the Meta drain on and pass the matching preflight gate.
const backendAuthScheduler = read('.github/workflows/backend-auth-scheduler-release.yml');
for (const [label, text] of [['full release', workflow], ['backend-auth scheduler release', backendAuthScheduler]]) {
  for (const line of text.split('\n')) {
    if (line.includes('generate-telegram-production-deploy-config.mjs "$')) {
      expectIncludes(line, '--enable-meta-ads', `${label} Telegram config generation`);
    }
    if (line.includes('preflight-telegram-production.mjs "$')) {
      expectIncludes(line, '--allow-meta-ads', `${label} Telegram preflight`);
    }
  }
  expectIncludes(text, `grep -Fq 'META_ADS_DRAIN_ENABLED = "true"' "$deploy_config"`, `${label} Meta drain readback`);
}
expectIncludes(telegramRollback, 'disable_meta_ads:', 'Telegram Meta CAPI rollback');
expectIncludes(telegramRollback, 'DISABLE_META_ADS_CAPI', 'Telegram Meta CAPI rollback');

console.log('Private production release orchestrator boundaries: passed');
