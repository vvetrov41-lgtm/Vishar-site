// Guarded deploy for the reusable MCP catalogue rollout route
// (.github/workflows/mcp-production-catalogue-rollout.yml). It reuses the
// reviewed first-reply control flow: deploy only from the exact reviewed
// predecessor, accept only the exact candidate identity and catalogue, and on
// failed acceptance restore only that predecessor, never with force.
// The predecessor comes from the reviewed manifest in the approved tree, not
// from workflow input. No network or command execution on import.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  guardedRelease, runCandidateChecker, verifyCatalogueConvergence, requireMutationBudget,
  remainingTimeout, RECOVERY_RESERVE_MS, CONVERGENCE_MS, IDENTITY_RESERVE_MS, CHILD_MAX_MS, WORKER,
} from './guard-first-reply-mcp-release.mjs';
import { assertOwnerScopeStage } from './verify-mcp-photo-canary-owner-scope-bundle.mjs';
import { DELTAS, readManifest } from './mcp-catalogue-delta.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MESSAGE_PREFIX = 'MCP catalogue rollout ';

export function releaseIdentity(env, manifest) {
  assert.equal(env.WORKER_NAME, WORKER);
  assert.equal(manifest.worker, WORKER);
  assert.equal(env.BEFORE_VERSION, manifest.previous_version, 'BEFORE_VERSION must equal the reviewed manifest');
  assert.equal(env.REVIEWED_RUNTIME, manifest.previous_source, 'REVIEWED_RUNTIME must equal the reviewed manifest');
  assert.match(env.APPROVED_SHA ?? '', /^[0-9a-f]{40}$/);
  assert.notEqual(env.APPROVED_SHA, manifest.previous_source);
  assert.match(env.GITHUB_RUN_ID ?? '', /^\d+$/);
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^\d+$/);
  assert.equal(env.MCP_RELEASE_MESSAGE, MESSAGE_PREFIX + env.APPROVED_SHA + ' run ' + env.GITHUB_RUN_ID + '/' + env.GITHUB_RUN_ATTEMPT);
  return { previousVersion: manifest.previous_version, previousSource: manifest.previous_source };
}

async function main() {
  const e = process.env;
  assert.match(e.MCP_RELEASE_DEADLINE_MS ?? '', /^\d+$/);
  const deadline = Number(e.MCP_RELEASE_DEADLINE_MS);
  assert.ok(Number.isSafeInteger(deadline) && deadline > Date.now() && deadline - Date.now() <= 1440000, 'invalid release deadline');
  requireMutationBudget(deadline);
  let phaseDeadline = deadline - RECOVERY_RESERVE_MS;
  const timeout = cap => remainingTimeout(phaseDeadline, Date.now, cap);
  const root = process.cwd();
  const manifest = readManifest(root);
  const { previousVersion, previousSource } = releaseIdentity(e, manifest);
  assert.match(e.CLOUDFLARE_ACCOUNT_ID ?? '', /^[0-9a-f]{32}$/i);
  assert.ok(e.CLOUDFLARE_API_TOKEN && e.RUNNER_TEMP);
  const previousRoot = resolve(e.RUNNER_TEMP, 'mcp-previous');
  assert.equal(execFileSync('git', ['-C', previousRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), previousSource);
  assert.equal(process.argv[2], '--');
  const [command, ...args] = process.argv.slice(3);
  assert.equal(command, 'npx');
  assert.deepEqual(args.slice(0, 2), ['wrangler', 'deploy']);
  const ownerScope=manifest.delta==='photo-canary-owner-scope-dormant';
  const deployRoot=ownerScope?resolve(e.RUNNER_TEMP,'mcp-owner-scope-stage'):root;
  function verifyDeployRoot(){
    if(!ownerScope)return;
    assertOwnerScopeStage(deployRoot,root,previousRoot);
    const proof=JSON.parse(readFileSync(deployRoot+'.proof.json','utf8'));
    assert.equal(proof.canonical,e.APPROVED_SHA);
    assert.equal(proof.stage,previousSource);
    assert.match(proof.compiled,/^[0-9a-f]{64}$/);
    assert.equal(proof.generated,execFileSync('git',['-C',deployRoot,'hash-object','--no-filters','workers/lib/generated/mcp-plugin-tools.js'],{encoding:'utf8'}).trim());
    assert.equal(args[args.indexOf('--config')+1],'wrangler.mcp.production.toml');
  }
  verifyDeployRoot();
  const temporary = mkdtempSync(join(e.RUNNER_TEMP, 'mcp-catalogue-receipt-'));
  const receipt = join(temporary, 'deploy.ndjson');
  const prefix = 'https://api.cloudflare.com/client/v4/accounts/' + e.CLOUDFLARE_ACCOUNT_ID + '/workers/scripts/' + WORKER;
  async function request(path, body) {
    const response = await fetch(prefix + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + e.CLOUDFLARE_API_TOKEN, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout(15000)),
    });
    if (!response.ok) throw new Error('Cloudflare deployment API HTTP ' + response.status);
    const value = await response.json();
    if (value.success !== true) throw new Error('Cloudflare deployment API refused');
    return value.result;
  }
  const run = (script, scriptArgs = [], cwd = root, limit = timeout(CHILD_MAX_MS), image = false) => execFileSync(process.execPath, [script, ...scriptArgs], {
    cwd, stdio: 'inherit', timeout: limit,
    env: { ...e, MCP_EXPECT_MARKETING_TOOLS: 'true', MCP_EXPECT_TIMING_TOOL: 'true', MCP_EXPECT_PRIVATE_IMAGE_TOOLS: image ? 'true' : 'false' },
  });
  let rollbackDeployment;
  try {
    await guardedRelease({
      previousVersion, previousSource,
      source: e.APPROVED_SHA, message: e.MCP_RELEASE_MESSAGE,
      beforeMutation: () => {
        requireMutationBudget(deadline);
        if(ownerScope){
          verifyDeployRoot();
          // Outside the deployment/receipt try-block: any conflict aborts
          // with zero CLI invocation. Last authenticated check before upload.
          run(join(e.RUNNER_TEMP,'check-worker.mjs'),['predeploy']);
          requireMutationBudget(deadline);
        }
      },
      beginRecovery: () => { phaseDeadline = deadline; },
      deploy: () => {
        if(!ownerScope)verifyDeployRoot();
        execFileSync(command, args, { cwd:deployRoot, stdio: 'inherit', timeout: timeout(240000), env: { ...e, WRANGLER_OUTPUT_FILE_PATH: receipt } });
        return readFileSync(receipt, 'utf8');
      },
      readActive: async () => {
        const result = await request('/deployments');
        return (result.deployments ?? result)[0];
      },
      readVersion: id => { assert.ok(UUID.test(id)); return request('/versions/' + id); },
      // Force stays disabled: changed secrets or other platform protections
      // must block recovery. No other resource is written.
      restore: async id => {
        assert.equal(id, previousVersion);
        const result=await request('/deployments?force=false', { strategy:'percentage', versions:[{version_id:id,percentage:100}] });
        if(ownerScope){
          assert.ok(UUID.test(result?.id??''),'rollback deployment receipt missing');
          rollbackDeployment=result.id;
        }
        return result;
      },
      verifyCandidate: (id, deploymentId) => verifyCatalogueConvergence({
        deadline: Math.min(phaseDeadline - IDENTITY_RESERVE_MS, Date.now() + CONVERGENCE_MS),
        checkIdentity: limit => runCandidateChecker(join(e.RUNNER_TEMP, 'check-worker.mjs'), id, deploymentId, {
          cwd: root, stdio: 'inherit', timeout: limit, env: e,
        }),
        probe: limit => run(
          'scripts/probe-mcp-plugin-production.mjs',
          DELTAS.get(manifest.delta).preserveCatalogue ? [] : ['--classify-predecessor', previousRoot],
          root,
          limit,
          manifest.delta === 'private-image-read' || DELTAS.get(manifest.delta).preserveCatalogue === true,
        ),
      }),
      verifyPrevious: () => {
        run(join(e.RUNNER_TEMP, 'check-worker.mjs'), ownerScope?['rollback',rollbackDeployment]:['before']);
        run('scripts/probe-mcp-plugin-production.mjs', [], previousRoot, undefined, DELTAS.get(manifest.delta).preserveCatalogue === true);
      },
      report: message => console.error(message),
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
