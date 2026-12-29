import fs from 'node:fs';

const workflow = fs.readFileSync(new URL('../.github/workflows/tattooai-production-release.yml', import.meta.url), 'utf8');
const privateProductionWorkflow = fs.readFileSync(new URL('../.github/workflows/private-production-release.yml', import.meta.url), 'utf8');
const tattooConfig = fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').replace(/^\s*#.*$/gm, '');
const probeKristinaContract = fs.readFileSync(new URL('./probe-kristina-live-booking-contract.mjs', import.meta.url), 'utf8');

// Canonical release is the sole guarded deploy lane, not an additional legacy main dispatch.
const obsoleteMainDeployWorkflow = new URL('../.github/workflows/deploy-tattooai.yml', import.meta.url);
const sharedWriterGate = /^concurrency:\n  group: vishar-crm-production-schema-worker-write\n  cancel-in-progress: false$/m;
if (!sharedWriterGate.test(workflow) || fs.existsSync(obsoleteMainDeployWorkflow)) {
  throw new Error('TattooAI must retain the shared non-cancelling writer gate and no duplicate main deploy route');
}

const expectIncludes = (needle, label) => {
  if (!workflow.includes(needle)) throw new Error(`${label}: missing ${needle}`);
};
const expectExcludes = (needle, label) => {
  if (workflow.includes(needle)) throw new Error(`${label}: forbidden ${needle}`);
};

expectIncludes("- 'release/private-crm-rc*-tattooai-worker'", 'release branch boundary');
expectIncludes('case "$GITHUB_REF_NAME" in release/private-crm-rc*-tattooai-worker)', 'runtime release branch gate');
expectIncludes("for workflow in 'Static Validation' 'CRM and booking validation'", 'exact-head CI boundary');
expectIncludes('refs/heads/agent/platform-telegram-self-service', 'canonical branch boundary');
expectIncludes('environment: crm-production', 'production credential environment');
expectIncludes('secrets.CRM_PRODUCTION_CLOUDFLARE_API_TOKEN', 'Worker credential');
expectIncludes('secrets.CRM_PRODUCTION_CLOUDFLARE_ACCOUNT_ID', 'Worker account');
expectExcludes('secrets.CLOUDFLARE_API_TOKEN', 'legacy low-privilege credential');
expectExcludes('secrets.CLOUDFLARE_ACCOUNT_ID', 'legacy low-privilege account');
expectIncludes("grep -Fxq 'name = \"tattooai\"' wrangler.toml", 'exact Worker target gate');
expectIncludes('main = "workers/tattooai-entry.js"', 'exact Worker entrypoint');
if (!/^preview_urls = false$/m.test(tattooConfig) || !/service = "vishar-gmail-production"\nenvironment = "production"/.test(tattooConfig)) throw new Error('tracked production preview and Gmail service environment must match the audited config');
expectIncludes("! grep -Eq '^\\s*\\[triggers\\]\\s*$|^\\s*crons\\s*=' wrangler.toml", 'no standalone cron release gate');
expectIncludes('command: deploy --config wrangler.toml --env="" --strict --tag ${{ github.sha }}', 'defensive tagged deploy');
expectExcludes(' --strict --keep-vars --tag', 'forbidden untracked Worker variables');
// The dashboard-provenance exception is pinned to one audited version pair.
expectIncludes("$d.versions[0].version_id == \"7e0d07af-30d9-42a5-85b3-918126989718\"", 'audited dashboard version only');
expectIncludes('versions/410d123c-bccf-40bc-a7ae-920f7048bea8', 'audited prior Wrangler version');
expectIncludes('"workers/message"] == "Add secret: CRM_MARKETING_SPEND_KEYS"', 'audited dashboard change message');
expectExcludes('npx --no-install wrangler versions deploy', 'no provenance re-promotion');
expectIncludes('wranglerVersion: "4.153.0"', 'use locked modern Wrangler with strict config normalization');
expectIncludes('"enabled":true,"previews_enabled":false', 'only reconcile tracked preview policy');
expectIncludes('.result.enabled == true and .result.previews_enabled == false', 'preview policy readback');
expectIncludes('{"name":"CRM_MARKETING_SPEND_KEYS","type":"secret_text"}', 'preserve the audited additional secret binding');
expectIncludes('.id == "e375346e-2498-4936-9365-e545a792706c"', 'exact live deployment recheck before mutation');
if ((workflow.match(/ --strict --tag/g) || []).length !== 1) throw new Error('the code deploy must stay the single --strict deploy');
if (workflow.indexOf('Verify audited dashboard secret transition') > workflow.indexOf('Deploy exact code snapshot')
  || workflow.indexOf('Snapshot live state') > workflow.indexOf('Verify audited dashboard secret transition')) {
  throw new Error('audited transition check must run after variable reconciliation and before the strict deploy');
}
expectIncludes('node scripts/verify-tattooai-variable-reconciliation.mjs --self-test', 'CI variable reconciliation test');
expectIncludes('node scripts/verify-tattooai-variable-reconciliation.mjs --prepare-history "$RUNNER_TEMP/tattooai-settings-before.json"', 'pre-release drift and explicit history intent gate');
expectIncludes('Recheck unchanged live state before strict deployment', 'pre-mutation live binding and deployment recheck');

const inventoryBaseline = 'node scripts/verify-tattooai-variable-reconciliation.mjs --verify-deployments "$RUNNER_TEMP/tattooai-deployments-before.json"';
const inventoryRecheck = inventoryBaseline + ' "$RUNNER_TEMP/tattooai-deployments-fresh.json"';
expectIncludes(inventoryBaseline + '\n', 'validate initial active deployment inventory');
expectIncludes(inventoryRecheck, 'compare two independently valid deployment snapshots');

const soleServingReadback = 'version="$(node scripts/verify-tattooai-variable-reconciliation.mjs --sole-serving-version "$RUNNER_TEMP/tattooai-after.json")"';
expectIncludes(soleServingReadback, '100 percent single-version production readback');
const readbackStart = workflow.indexOf('Read back exact production state');
const readbackEnd = workflow.indexOf('Read back live HTTP boundary without persistence');
const readback = workflow.slice(readbackStart, readbackEnd);
if (readbackStart < 0 || readbackEnd <= readbackStart ||
    readback.indexOf(soleServingReadback) < 0 ||
    readback.indexOf(soleServingReadback) >= readback.indexOf('$api/versions/$version') ||
    !readback.includes('.result.annotations["workers/tag"] == $sha')) {
  throw new Error('production readback must verify sole serving version before checking its exact tag');
}

if (!(workflow.indexOf('Snapshot live state') < workflow.indexOf(inventoryBaseline + '\n') &&
  workflow.indexOf(inventoryBaseline + '\n') < workflow.indexOf('Verify audited dashboard secret transition') &&
  workflow.indexOf('Recheck unchanged live state before strict deployment') < workflow.indexOf(inventoryRecheck) &&
  workflow.indexOf(inventoryRecheck) < workflow.indexOf('Deploy exact code snapshot'))) {
  throw new Error('deployment inventory must be validated before mutation and rechecked before code deploy');
}

expectIncludes('CRM_PRODUCTION_DEPLOY_ENABLED: ${{ vars.CRM_PRODUCTION_DEPLOY_ENABLED }}', 'protected deliberate history transition gate');
if(workflow.indexOf('--prepare-history')>workflow.indexOf('Deploy exact code snapshot')||workflow.indexOf('Recheck unchanged live state before strict deployment')>workflow.indexOf('Deploy exact code snapshot'))throw Error('History preparation must precede deploy');
if(/^MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED\s*=/m.test(tattooConfig))throw Error('History receiver must not be statically enabled by routine code release');
expectIncludes('node scripts/verify-tattooai-variable-reconciliation.mjs --check "$RUNNER_TEMP/tattooai-settings-after.json" --compare-before "$RUNNER_TEMP/tattooai-settings-before.json"', 'post-release binding preservation and orphan removal');
expectIncludes('-X PUT "$api"', 'direct Cloudflare schedule reconciliation');
expectIncludes("--data '[]'", 'zero-schedule payload');
expectIncludes('$api/schedules', 'schedule readback');
expectIncludes('length == 0', 'zero-schedule readback gate');
expectIncludes('.name == "AI" and .type == "ai"', 'Workers AI binding readback');
expectIncludes('.name == "CRM_AI_IMAGES_ENABLED" and .text == "false"', 'images remain disabled');
expectIncludes("endpoint='https://tattooai.vvetrov41.workers.dev/'", 'live Worker boundary');
expectIncludes('zz-audit?preflight=1', 'live preflight route-bypass regression probe');
expectIncludes("test \"$bypass_status\" = '404'", 'unknown multipart path rejection readback');
expectIncludes("-F 'preflight=1'", 'minimal non-persistent route-bypass probe body');
expectIncludes("host='https://api.vishartattoo.com/'", 'first-party API host readback');
expectIncludes('node scripts/probe-kristina-live-booking-contract.mjs', 'Kristina live booking release guard');
expectIncludes('node scripts/test-tattooai-production-release.mjs', 'release guard self-test in CI');
expectIncludes(
  'Verify Kristina public booking contract before deployment\n'
    + '        # Previous production TattooAI',
  'pre-deploy known privacy gap is explicitly scoped',
);
expectIncludes(
  'run: node scripts/probe-kristina-live-booking-contract.mjs --predeploy-known-privacy-bridge',
  'pre-deploy exception only for known privacy-version mismatch',
);
expectIncludes(
  'Verify Kristina public booking contract after deployment\n'
    + '        run: node scripts/probe-kristina-live-booking-contract.mjs\n',
  'strict post-deployment acceptance without exception',
);
if (!probeKristinaContract.includes("KRISTINA_PRIVACY_NOTICE_VERSION !== '2026-11-03'")
  || !probeKristinaContract.includes("body?.code === 'privacy_notice_not_acknowledged'")
  || !probeKristinaContract.includes("body?.code === 'invalid_file_extension'")
  || !probeKristinaContract.includes('!refusedInvalidFile && !transitionalPrivacyMismatch')) {
  throw new Error('Kristina pre-deploy exception must be tightly scoped with strict post-deploy contract');
}

const kristinaProbeRuns = workflow.match(/node scripts\/probe-kristina-live-booking-contract\.mjs/g) || [];
if (kristinaProbeRuns.length !== 2) {
  throw new Error(`Kristina live booking guard must run before and after TattooAI deployment; found ${kristinaProbeRuns.length}`);
}
for (const [needle, label] of [
  ["https://www.kristinavishar.com/booking/", 'Kristina booking page'],
  ["https://www.kristinavishar.com/site.js", 'Kristina public JavaScript'],
  ["https://www.kristinavishar.com/api/booking", 'Kristina same-origin adapter'],
  ["route-probe@example.invalid", 'non-customer probe identity'],
  ["not-an-image.txt", 'pre-persistence invalid file guard'],
  ["invalid_file_extension", 'expected pre-persistence rejection'],
]) {
  if (!probeKristinaContract.includes(needle)) {
    throw new Error(`Kristina production contract probe is missing ${label}: ${needle}`);
  }
}

if (/^\s*\[triggers\]\s*$/m.test(tattooConfig) || /^\s*crons\s*=/m.test(tattooConfig)) {
  throw new Error('tracked TattooAI production config must own zero Cron Triggers');
}

if (!privateProductionWorkflow.includes("- '!release/private-crm-rc*-tattooai-worker'")) {
  throw new Error('private production release must exclude the bounded TattooAI release namespace');
}
// Console-only Workers Logs: the public intake Worker must leave a trace when
// it fails, without recording request URLs or headers.
if (!/\[observability\]\nenabled = true\nhead_sampling_rate = 1\n\n\[observability\.logs\]\nenabled = true\ninvocation_logs = false\n/.test(tattooConfig)) {
  throw new Error('wrangler.toml must enable console-only Workers Logs');
}
if (/invocation_logs = true/.test(tattooConfig)) throw new Error('invocation logs must stay off');
const privateTattooAiGuards = privateProductionWorkflow.match(/TattooAI release refs are handled by the bounded TattooAI Worker rollout only\./g) || [];
if (privateTattooAiGuards.length !== 4) {
  throw new Error(`private production release must fail closed for TattooAI refs in all four gates; found ${privateTattooAiGuards.length}`);
}

console.log('TattooAI production release boundaries: exact canonical deploy, zero standalone schedules, Workers AI intact, images disabled.');

await import('./test-creative-observation-binding-provisioning.mjs');
