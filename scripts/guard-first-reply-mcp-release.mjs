// Narrow recovery for the first reply MCP release only. No network or
// command execution on import. The protected release job is the sole caller.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WORKER = 'vishar-mcp-production';
export const PREVIOUS_VERSION = '23de5824-3b89-4b60-8d0b-a9523a0e26c4';
export const PREVIOUS_SOURCE = '59dc1254aa495422a2ce002155f266f26ba87dcb';

export function candidateFromReceipt(ndjson, previous = PREVIOUS_VERSION) {
  const records = ndjson.trim().split('\n').map(line => JSON.parse(line));
  const deployments = records.filter(record => record.type === 'deploy');
  assert.equal(deployments.length, 1, 'Expected exactly one Wrangler deploy receipt');
  const record = deployments[0];
  assert.equal(record.worker_name, WORKER, 'Unexpected deploy receipt worker');
  assert.ok(UUID.test(record.version_id) && record.version_id !== previous, 'Missing or invalid candidate version ID');
  return record.version_id;
}

class DeploymentConflict extends Error {}

// Only the actual Worker identity checker uses this reserved exit status.
// Do not infer a conflict from stderr or from the unrelated catalogue probe.
export function runCandidateChecker(script, candidate, deploymentId, options = {}) {
  try {
    execFileSync(process.execPath, [script, 'after', candidate, deploymentId], options);
  } catch (failure) {
    if (failure?.status === 42) throw new DeploymentConflict('child_deployment_identity_conflict');
    // A killed or otherwise incomplete child may have observed a conflict.
    // Only its normal failure exit is eligible for ordinary recovery.
    if (failure?.status !== 1 || failure.signal) throw new DeploymentConflict('child_identity_check_unconfirmed');
    throw failure;
  }
}

// A new deployment can be visible to the control plane before the public
// catalogue converges. Only the dedicated probe's exact predecessor exit
// status is eligible; no retry on arbitrary mismatch, auth or transport error.
// Recheck the same deployment before/after EVERY observation. A conflict
// always stays terminal, including a return to the pinned previous version.
export const RECOVERY_RESERVE_MS = 300000;
export const CONVERGENCE_MS = 180000;
export const IDENTITY_RESERVE_MS = 15000;
export const CHILD_MAX_MS = 60000;
export function remainingTimeout(deadline, now = Date.now, cap = CHILD_MAX_MS, reserve = 0) {
  const remaining = Math.floor(deadline - now() - reserve);
  if (remaining <= 0) throw new Error('release_deadline_exhausted');
  return Math.min(cap, remaining);
}
export function requireMutationBudget(deadline, now = Date.now) {
  // 240s deploy + 180s convergence + 30s final/readback allowance + 300s recovery.
  if (deadline - now() < 750000) throw new Error('insufficient_release_recovery_budget');
}
export async function verifyCatalogueConvergence({ checkIdentity, probe, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, deadline = now() + CONVERGENCE_MS }) {
  const identity = async () => {
    const timeout = remainingTimeout(deadline, now);
    // Only a completed identity check authorizes continuing.
    await checkIdentity(timeout);
    if (now() >= deadline) throw new Error('release_deadline_exhausted');
  };
  for (let attempt = 1; attempt <= 6; attempt++) {
    await identity();
    try {
      await probe(remainingTimeout(deadline, now, CHILD_MAX_MS, IDENTITY_RESERVE_MS));
    } catch (error) {
      if (error?.status !== 43 || error.signal) throw error;
      await identity();
      if (attempt === 6) throw new Error('previous_catalogue_did_not_converge');
      if (deadline - now() <= 5000 + IDENTITY_RESERVE_MS) throw new Error('release_deadline_exhausted');
      await wait(5000);
      continue;
    }
    await identity();
    return;
  }
}

function soleDeployment(deployment, expected) {
  if (!deployment || !UUID.test(deployment.id) || deployment.versions?.length !== 1
      || deployment.versions[0]?.version_id !== expected || deployment.versions[0]?.percentage !== 100) {
    throw new DeploymentConflict('deployment_conflict: expected sole active version at 100%; no recovery mutation');
  }
  return deployment.id;
}
function requireAnnotation(version, id, tag, message) {
  if (version?.id !== id || version.annotations?.['workers/tag'] !== tag
      || (message !== undefined && version.annotations?.['workers/message'] !== message)) {
    throw new DeploymentConflict('version_identity_conflict: no recovery mutation');
  }
}

// Dependencies are injected so tests exercise exactly the production control
// flow without credentials, network, CLI or a live deployment.
// previousVersion/previousSource default to this route's pins; the reusable
// catalogue route passes its reviewed manifest values instead.
export async function guardedRelease({ deploy, readActive, readVersion, restore, verifyCandidate, verifyPrevious, source, message, report = () => {}, beforeMutation = () => {}, beginRecovery = () => {}, previousVersion = PREVIOUS_VERSION, previousSource = PREVIOUS_SOURCE }) {
  if (!UUID.test(previousVersion) || !/^[0-9a-f]{40}$/.test(previousSource)) throw new Error('invalid_previous_identity');
  // Recheck the pinned rollback target immediately before initiating deployment.
  const previousDeployment = soleDeployment(await readActive(), previousVersion);
  requireAnnotation(await readVersion(previousVersion), previousVersion, previousSource);
  if (soleDeployment(await readActive(), previousVersion) !== previousDeployment) throw new DeploymentConflict('deployment_conflict: pre-deploy state changed');
  await beforeMutation();
  let candidate;
  try {
    candidate = candidateFromReceipt(await deploy(), previousVersion);
  } catch {
    // The provider may have applied a deployment before a failing CLI returned.
    // Without a trustworthy receipt never guess its identity or roll back.
    report('deployment outcome/receipt unconfirmed; automatic rollback refused; inspect the active deployment');
    throw new Error('deployment_or_receipt_unconfirmed');
  }

  let observed;
  try {
    observed = soleDeployment(await readActive(), candidate);
    requireAnnotation(await readVersion(candidate), candidate, source, message);
    await verifyCandidate(candidate, observed);
    if (soleDeployment(await readActive(), candidate) !== observed) throw new DeploymentConflict('candidate_deployment_changed');
    return { candidate };
  } catch (failure) {
    if (failure instanceof DeploymentConflict) {
      report('deployment conflict observed during acceptance; automatic rollback refused');
      throw new Error('candidate_acceptance_failed_rollback_unconfirmed');
    }
    report('candidate acceptance failed; evaluating guarded rollback');
    try {
      await beginRecovery();
      const current = soleDeployment(await readActive(), candidate);
      if (observed !== undefined && current !== observed) throw new DeploymentConflict('deployment_conflict: candidate deployment changed');
      requireAnnotation(await readVersion(candidate), candidate, source, message);
      requireAnnotation(await readVersion(previousVersion), previousVersion, previousSource);
      // Final read immediately before the only mutation. The Cloudflare
      // deployments API has no documented atomic compare-and-swap condition.
      // All cooperating releases are serialized by the existing workflow group.
      if (soleDeployment(await readActive(), candidate) !== current) throw new DeploymentConflict('deployment_conflict: state changed before rollback');
      const restored = await restore(previousVersion);
      // Cloudflare POST /deployments returns a receipt with only an ID.
      // The receipt does not establish the active version. Read the complete
      // active deployment independently and require the exact receipt ID.
      if (!restored || !UUID.test(restored.id)) throw new Error('rollback_receipt_unconfirmed');
      const restoredId = restored.id;
      if (Object.hasOwn(restored, 'versions')) soleDeployment(restored, previousVersion);
      if (soleDeployment(await readActive(), previousVersion) !== restoredId) throw new Error('rollback_readback_conflict');
      await verifyPrevious();
      if (soleDeployment(await readActive(), previousVersion) !== restoredId) throw new Error('rollback_acceptance_conflict');
      report('previous version and previous catalogue verified after rollback');
    } catch (failure) {
      report(failure instanceof DeploymentConflict ? 'deployment conflict; automatic recovery stopped' : 'rollback refused or unconfirmed; inspect deployment readback; no retry or force');
      throw new Error('candidate_acceptance_failed_rollback_unconfirmed');
    }
    // Restoration does not turn a failed release into success.
    throw new Error('candidate_acceptance_failed_previous_version_restored');
  }
}

async function main() {
  const e = process.env;
  assert.match(e.MCP_RELEASE_DEADLINE_MS ?? '', /^\d+$/);
  const deadline = Number(e.MCP_RELEASE_DEADLINE_MS);
  assert.ok(Number.isSafeInteger(deadline) && deadline > Date.now() && deadline - Date.now() <= 1440000, 'invalid release deadline');
  requireMutationBudget(deadline);
  let phaseDeadline = deadline - RECOVERY_RESERVE_MS;
  const timeout = cap => remainingTimeout(phaseDeadline, Date.now, cap);
  assert.equal(e.WORKER_NAME, WORKER);
  assert.equal(e.BEFORE_VERSION, PREVIOUS_VERSION);
  assert.equal(e.REVIEWED_RUNTIME, PREVIOUS_SOURCE);
  assert.match(e.APPROVED_SHA ?? '', /^[0-9a-f]{40}$/);
  assert.match(e.GITHUB_RUN_ID ?? '', /^\d+$/);
  assert.match(e.GITHUB_RUN_ATTEMPT ?? '', /^\d+$/);
  assert.equal(e.MCP_RELEASE_MESSAGE, 'MCP first reply ' + e.APPROVED_SHA + ' run ' + e.GITHUB_RUN_ID + '/' + e.GITHUB_RUN_ATTEMPT);
  assert.match(e.CLOUDFLARE_ACCOUNT_ID ?? '', /^[0-9a-f]{32}$/i);
  assert.ok(e.CLOUDFLARE_API_TOKEN && e.RUNNER_TEMP);
  assert.equal(process.argv[2], '--');
  const [command, ...args] = process.argv.slice(3);
  assert.equal(command, 'npx');
  assert.deepEqual(args.slice(0, 2), ['wrangler', 'deploy']);
  const root = process.cwd();
  const temporary = mkdtempSync(join(e.RUNNER_TEMP, 'mcp-release-receipt-'));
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
  const run = (script, scriptArgs = [], cwd = root, limit = timeout(CHILD_MAX_MS)) => execFileSync(process.execPath, [script, ...scriptArgs], {
    cwd, stdio: 'inherit', timeout: limit,
    env: { ...e, MCP_EXPECT_MARKETING_TOOLS: 'true', MCP_EXPECT_TIMING_TOOL: 'true' },
  });
  try {
    await guardedRelease({
      source: e.APPROVED_SHA, message: e.MCP_RELEASE_MESSAGE,
      beforeMutation: () => requireMutationBudget(deadline),
      beginRecovery: () => { phaseDeadline = deadline; },
      deploy: () => {
        execFileSync(command, args, { stdio: 'inherit', timeout: timeout(240000), env: { ...e, WRANGLER_OUTPUT_FILE_PATH: receipt } });
        return readFileSync(receipt, 'utf8');
      },
      readActive: async () => {
        const result = await request('/deployments');
        return (result.deployments ?? result)[0];
      },
      readVersion: id => { assert.ok(UUID.test(id)); return request('/versions/' + id); },
      // Force is deliberately disabled: changed/incompatible secrets or other
      // platform protections must block recovery. No other resource is written.
      restore: id => {
        assert.equal(id, PREVIOUS_VERSION);
        return request('/deployments?force=false', { strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }] });
      },
      verifyCandidate: (id, deploymentId) => verifyCatalogueConvergence({
        deadline: Math.min(phaseDeadline - IDENTITY_RESERVE_MS, Date.now() + CONVERGENCE_MS),
        checkIdentity: limit => runCandidateChecker(join(e.RUNNER_TEMP, 'check-worker.mjs'), id, deploymentId, {
          cwd: root, stdio: 'inherit', timeout: limit, env: e,
        }),
        probe: limit => run('scripts/probe-mcp-plugin-production.mjs', ['--classify-first-reply-predecessor'], root, limit),
      }),
      verifyPrevious: () => {
        run(join(e.RUNNER_TEMP, 'check-worker.mjs'), ['before']);
        run('scripts/probe-mcp-plugin-production.mjs', [], resolve(e.RUNNER_TEMP, 'mcp-previous'));
      },
      report: message => {
        console.error(message);
        if (e.GITHUB_STEP_SUMMARY) {
          // Summary is also written by the enclosing workflow on success.
          // No sensitive response bodies or credentials are printed.
          execFileSync('printf', ['%s\n', message], { stdio: ['ignore', 'inherit', 'inherit'] });
        }
      },
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
