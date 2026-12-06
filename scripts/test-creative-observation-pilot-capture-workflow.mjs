// Static regression guards complement the actual synthetic observer session tests.
// No token, network, GitHub dispatch, production read or write.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../.github/workflows/creative-observation-pilot-capture.yml',import.meta.url),'utf8');
const [offline,live]=src.split('\n  capture:\n');
assert.ok(offline && live);
assert.match(offline,/workflow_dispatch:/);
assert.match(offline,/pull_request:/);
assert.doesNotMatch(offline,/secrets\.|environment:|schedule:|pull_request_target:/);
assert.match(live,/github.event_name == 'workflow_dispatch'/);
for(const check of [
 "github.repository == 'vvetrov41-lgtm/Vishar-site'",
 'github.actor == github.repository_owner',
 'github.triggering_actor == github.repository_owner',
 "github.ref == 'refs/heads/agent/platform-telegram-self-service'",
 'github.sha == inputs.approved_sha','github.run_attempt == 1','inputs.scope_verified == true',
 'environment: creative-observation-readonly','needs: offline','cancel-in-progress: false',
 'persist-credentials: false','npm ci --ignore-scripts','git merge-base --is-ancestor',
 'verify-worker-import-closure.mjs "$DEPLOYED_SOURCE_SHA" "$APPROVED_SHA" workers/telegram-production-scheduler.js','test "$registered" = "$(git rev-parse "HEAD:$path")"',
 'test "$current" = "$APPROVED_SHA"','ln -s /dev/null','creativePilotCaptureWindow(plan.slot, Date.now())',
 'verifyContext(process.env)','await verifyAuthorization','await runCreativePilotSession',
 "evidence.outcome !== 'accepted'",'path: ${{ runner.temp }}/creative-pilot-evidence.json'
])assert.ok(live.includes(check),check);
assert.equal((src.match(/secrets\./g)||[]).length,1);
assert.equal((src.match(/secrets\.CREATIVE_OBSERVATION_READ_TOKEN/g)||[]).length,1);
assert.doesNotMatch(src,/CRM_PRODUCTION_CLOUDFLARE_API_TOKEN|environment: crm-production|wrangler deploy|workflow_call:|schedule:/);
for(const line of src.split('\n').filter(s=>s.includes('uses:')))assert.match(line,/@[a-f0-9]{40}$/);
assert.ok(src.indexOf('npm ci --ignore-scripts') < src.indexOf('secrets.CREATIVE_OBSERVATION_READ_TOKEN'));
assert.ok(src.indexOf('await verifyAuthorization') < src.indexOf('await runCreativePilotSession'));
assert.equal((src.match(/\n\s+CREATIVE_OBSERVATION_READ_TOKEN:/g)||[]).length,1);
console.log('Protected capture workflow: dispatch, exact source, isolated credential, fixed sanitized evidence boundaries verified.');
