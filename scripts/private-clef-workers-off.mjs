// Code-only release of the Clef context account capture to three Workers, shadow
// OFF. Each gets a new version whose every binding is inherited from the exact
// active one, verified while it holds no traffic, then promoted. No wrangler
// deploy, secret write, variable, cron, route or setting change, and no request
// to a Worker or provider. TattooAI is deliberately not a target.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { management, LOGICAL_LEDGER_QUERY, LOGICAL_BACKUP } from './private-image-apply-gate.mjs';
import { AFTER, REFS, WORKFLOW as DB_WORKFLOW, STATE_SQL, verifyContextState } from './private-clef-context-release.mjs';

export const REPO = 'vvetrov41-lgtm/Vishar-site';
export const REF = 'release/private-crm-rc1787-backend-auth-clef-workers-off';
export const CANONICAL = 'agent/platform-telegram-self-service';
export const APPROVED = '46589f036f9aaf0272ba81e923d79c9522fa3dc2';
export const DB_PIN = 'scripts/private-clef-workers-off-db.json';
export const SOURCE_CI = Object.freeze(['Static Validation', 'CRM and booking validation', 'Vishar skills integrity']);
const SHADOW = 'CLEF_REPLY_SHADOW';

// prior: the live version read on 2026-12-29, with the commit whose dry-run
// build reproduces its module byte for byte. candidate: the dry-run build of the
// approved source with Wrangler 4.153.0. The other fields are SHA-256 of the
// live non-secret metadata; secret values are never returned by the API.
export const TARGETS = Object.freeze([
  {
    name: 'vishar-whatsapp-webhook-production', workerId: 'b527072bae9e431e869042efaa88dfc9',
    config: 'wrangler.whatsapp-webhook.production.toml', file: 'whatsapp-webhook-worker.js',
    priorSource: '284ea5f34616459c9db4da15552ef37f54299778',
    prior: { version: '73778d11-30b1-4e9c-bd05-224f8f25c41f', deployment: '0a5048d0-d9f0-45b7-bd65-21a234a77061',
      bytes: 44817, sha256: '84ab54e753b4fc51784cdb48efa4f4f8f9605c9ee11eb145a6f6aab43cce7048' },
    candidate: { bytes: 55616, sha256: 'f7cf15a1976b701f77aea6a632a8c27bbb94b1b3c8fd2c7da0fbb902c5b37f08' },
    digests: { bindings: 'd185de85ba95065e503ff459701b334e53d0c83f71407785b90893f593255174',
      settings: '4d59fd1d35892efe8792575984bf2421c1aaa89dbdd87034b004f439bef4241c',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: 'de568688c844aae42f8818f3847845ea1428cc123549d4b47e357636c11f1c1c' },
  },
  {
    name: 'vishar-whatsapp-drain-production', workerId: '7560812ffce04fe19e9b06e6c0649a13',
    config: 'wrangler.whatsapp-drain.production.toml', file: 'whatsapp-drain-worker.js',
    priorSource: 'f5ec5b364c4be53abb7d825b578ec68c0b147ae4',
    prior: { version: '7cf130c1-9a48-446d-ba12-8da3b1adad6e', deployment: '3cdd5c85-7028-4daa-a380-eb62627b1c97',
      bytes: 133359, sha256: 'a919adfee0d295979a4702552a508320662f1a446f96684a142ccc15dbfd5c46' },
    candidate: { bytes: 137204, sha256: '751099372c435276a26955027ae361c608678e5a003b44516ce8734d66c88bd5' },
    digests: { bindings: '4edc324a284eeb41e35173d5ef2aeffecdd1115c25c3119cb8f0d7bce560b8a4',
      settings: '4d59fd1d35892efe8792575984bf2421c1aaa89dbdd87034b004f439bef4241c',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945' },
  },
  {
    name: 'vishar-instagram-production', workerId: '9788ac56f8ed4cb3b655cf7d5c507fb4',
    config: 'wrangler.instagram.production.toml', file: 'instagram-production-entry.js',
    priorSource: 'afa7e7b1466ccd47fc58b17834932939bae68045',
    prior: { version: '145d58a8-83f0-450d-8bbc-eba141f31e5b', deployment: '35188036-427a-48e2-87b3-01abe83c0e34',
      bytes: 90103, sha256: 'c0576c1da1b6806b70fb9411af0693e8228191d0a999cc66bbf48f46f98a0fe9' },
    candidate: { bytes: 92002, sha256: '5e51aa960510fce06bea06de8b1a32512766164f9682171a19535d8d348e9269' },
    digests: { bindings: '4abd181fdf0d9e330c6b004bc4a517eb913a8bfa2b8f79e1e441c38e529645e0',
      settings: '7eda34ff58e3dd80e0cb565123b7a4913f3e5950fd87d3c4e0b475b65555a713',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: 'aa7ccac028d7f748131ffc6b41e707d9adc6e6d5b7cc0d2a8a075bdac21c0348' },
  },
].map(Object.freeze));

export class GateError extends Error {}
const need = (ok, code) => { if (!ok) throw new GateError(code); };
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const stable = (x) => Array.isArray(x) ? x.map(stable)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, stable(x[k])])) : x;
export const digest = (x) => sha(JSON.stringify(stable(x)));
const equals = (a, b) => digest(a) === digest(b);
const hex40 = (x) => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
const uuid = (x) => typeof x === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);

// Names, types and non-secret values. A secret is its name and type only.
export function bindingSet(list) {
  need(Array.isArray(list) && list.every((b) => typeof b?.name === 'string' && typeof b.type === 'string')
    && new Set(list.map((b) => b.name)).size === list.length, 'binding_shape');
  return list.map((b) => (b.type === 'secret_text' ? { name: b.name, type: b.type } : b))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function verifyModule(version, id, file, expected) {
  need(version?.id === id && version.main_module === file && version.modules?.length === 1
    && version.modules[0].name === file && version.modules[0].content_type === 'application/javascript+module',
    'module_shape');
  const bytes = Buffer.from(version.modules[0].content_base64 ?? '', 'base64');
  need(bytes.length === expected.bytes && sha(bytes) === expected.sha256, 'module_bytes');
}

const VERSION_ONLY = ['id', 'number', 'created_on', 'modules', 'annotations', 'source', 'author_id',
  'author_email', 'urls', 'startup_time_ms', 'bindings'];
export const versionMeta = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => !VERSION_ONLY.includes(k)));

// Every binding by reference to the frozen version, so no value is read or sent.
export function uploadBody(target, prior, bytes, source) {
  need(bytes.length === target.candidate.bytes && sha(bytes) === target.candidate.sha256, 'candidate_bytes');
  const body = {
    main_module: target.file,
    modules: [{ name: target.file, content_type: 'application/javascript+module', content_base64: bytes.toString('base64') }],
    bindings: bindingSet(prior.bindings).map((b) => ({ type: 'inherit', name: b.name, version_id: target.prior.version })),
    annotations: { 'workers/tag': source, 'workers/message': 'Clef context account capture, shadow OFF' },
  };
  for (const key of ['compatibility_date', 'compatibility_flags', 'usage_model', 'limits', 'placement']) {
    if (prior[key] !== undefined) body[key] = prior[key];
  }
  return body;
}

export function liveVersion(result) {
  const list = Array.isArray(result) ? result : result?.deployments;
  need(list?.[0]?.versions?.length === 1 && list[0].versions[0].percentage === 100, 'traffic_not_single');
  return { deployment: list[0].id, version: list[0].versions[0].version_id };
}

export function verifySettings(target, snapshot) {
  const { bindings, annotations, ...settings } = snapshot.settings;
  const set = bindingSet(bindings);
  need(digest(set) === target.digests.bindings, 'binding_drift');
  need(!set.some((b) => b.name === SHADOW), 'shadow_present');
  need(digest(settings) === target.digests.settings, 'settings_drift');
  for (const key of ['cron', 'subdomain', 'domain']) need(digest(snapshot[key]) === target.digests[key], key + '_drift');
}

export function verifyCandidate(target, version, prior, id, source) {
  verifyModule(version, id, target.file, target.candidate);
  need(equals(bindingSet(version.bindings), bindingSet(prior.bindings)), 'candidate_binding_drift');
  need(equals(versionMeta(version), versionMeta(prior)), 'candidate_meta_drift');
  need(version.annotations?.['workers/tag'] === source, 'candidate_tag');
}

export const marker = (canonical, db) =>
  `CLEF WORKERS OFF canonical=${canonical} approved=${APPROVED} database=${db.source} run=${db.run} webhook-prior=${TARGETS[0].priorSource}`;

export function verifyOwner(e) {
  need(e.GITHUB_REPOSITORY === REPO && e.GITHUB_REF_NAME === REF && e.GITHUB_EVENT_NAME === 'push'
    && e.GITHUB_RUN_ATTEMPT === '1' && e.GITHUB_ACTOR === e.GITHUB_REPOSITORY_OWNER
    && e.GITHUB_TRIGGERING_ACTOR === e.GITHUB_REPOSITORY_OWNER && e.EVENT_CREATED === 'false' && e.EVENT_FORCED === 'false'
    && e.PROJECT_REF === LOGICAL_BACKUP.project && hex40(e.GITHUB_SHA) && hex40(e.EVENT_BEFORE), 'owner_gate');
}

// The release ref is created at canonical head C (that push runs nothing), then
// gets one commit: parent C, the same tree, the approval as its whole message.
export function verifySourceMarker(e, db, { canonical, release, commit, parent }) {
  need(hex40(canonical) && release === e.GITHUB_SHA && e.EVENT_BEFORE === canonical, 'release_ref_moved');
  need(commit?.sha === e.GITHUB_SHA && commit.parents?.length === 1 && commit.parents[0].sha === canonical
    && parent?.sha === canonical && commit.tree?.sha === parent.tree?.sha, 'marker_parent_or_tree');
  need(commit.message?.trim() === marker(canonical, db), 'marker_message');
}

export function verifySourceCI(runs, canonical) {
  for (const name of SOURCE_CI) {
    const found = (runs ?? []).filter((r) => r.name === name && r.head_sha === canonical
      && r.head_branch === CANONICAL && r.event === 'push');
    need(found.length > 0 && found.every((r) => r.status === 'completed' && r.conclusion === 'success'), 'canonical_ci');
  }
}

// Null until the protected apply has succeeded and a reviewed change pins it.
export function verifyDbPin(pin) {
  need(/^[1-9][0-9]{0,19}$/.test(pin?.run ?? '') && hex40(pin?.source), 'database_evidence_not_pinned');
}

export function verifyDbEvidence(pin, run, jobs, owner) {
  verifyDbPin(pin);
  need(String(run?.id) === pin.run && run.head_sha === pin.source && run.head_branch === REFS.apply && run.path === DB_WORKFLOW
    && run.event === 'workflow_dispatch' && run.status === 'completed' && run.conclusion === 'success' && run.run_attempt === 1
    && run.actor?.login === owner && run.triggering_actor?.login === owner, 'database_run_drift');
  const job = jobs?.jobs?.filter((x) => x.name === 'Private CRM production database gate' && x.conclusion === 'success');
  need(job?.length === 1 && ['Verify production state before the CLEF_CONTEXT apply', 'Apply production migrations without seed',
    'Read back the CLEF_CONTEXT apply'].every((n) => job[0].steps?.filter((s) => s.name === n && s.conclusion === 'success').length === 1),
    'database_job_drift');
}

async function snapshot(cf, target) {
  const script = '/scripts/' + target.name;
  const versions = await cf('/workers/' + target.workerId + '/versions');
  return {
    traffic: liveVersion(await cf(script + '/deployments')),
    versions: (versions?.items ?? versions).map((v) => v.id),
    settings: await cf(script + '/settings'),
    cron: await cf(script + '/schedules'),
    subdomain: await cf(script + '/subdomain'),
    domain: await cf('/domains?service=' + target.name),
  };
}
const version = (cf, target, id) => cf(`/workers/${target.workerId}/versions/${id}?include=modules`);
const deploy = (cf, target, id) => cf(`/scripts/${target.name}/deployments`, 'POST',
  { strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }] });

async function baseline(cf, target) {
  const now = await snapshot(cf, target);
  verifySettings(target, now);
  need(now.traffic.version === target.prior.version && now.traffic.deployment === target.prior.deployment, 'prior_traffic_drift');
  // A newer unpromoted upload means someone else is mid-change.
  need(now.versions[0] === target.prior.version, 'prior_not_latest');
  const prior = await version(cf, target, target.prior.version);
  verifyModule(prior, target.prior.version, target.file, target.prior);
  return prior;
}

async function upload(cf, plan, source) {
  const { target, prior, bytes } = plan;
  await baseline(cf, target);
  const created = await cf(`/workers/${target.workerId}/versions`, 'POST', uploadBody(target, prior, bytes, source));
  need(uuid(created?.id) && created.id !== target.prior.version, 'upload_reply');
  verifyCandidate(target, await version(cf, target, created.id), prior, created.id, source);
  const now = await snapshot(cf, target);
  verifySettings(target, now);
  need(now.traffic.version === target.prior.version && now.traffic.deployment === target.prior.deployment, 'upload_moved_traffic');
  need(now.versions[0] === created.id && now.versions[1] === target.prior.version, 'unexpected_version');
  return created.id;
}

async function verifyPromoted(cf, plan, source) {
  const now = await snapshot(cf, plan.target);
  verifySettings(plan.target, now);
  need(now.traffic.version === plan.candidate, 'promoted_traffic_drift');
  verifyCandidate(plan.target, await version(cf, plan.target, plan.candidate), plan.prior, plan.candidate, source);
}

async function restore(cf, plan) {
  const { target, candidate } = plan;
  const live = liveVersion(await cf(`/scripts/${target.name}/deployments`)).version;
  need(live === candidate || live === target.prior.version, 'rollback_uncertain');
  if (live === candidate) await deploy(cf, target, target.prior.version);
  const now = await snapshot(cf, target);
  verifySettings(target, now);
  need(now.traffic.version === target.prior.version, 'rollback_readback');
  verifyModule(await version(cf, target, target.prior.version), target.prior.version, target.file, target.prior);
}

// Uploads all three first, then promotes one at a time. Any failure after the
// first promotion restores exactly the Workers already promoted. The database is
// never touched.
export async function release(cf, plans, source, { verifyCurrent, verifyDatabase, log = console.log }) {
  for (const plan of plans) plan.prior = await baseline(cf, plan.target);
  const controls = await verifyDatabase();
  await verifyCurrent();
  for (const plan of plans) plan.candidate = await upload(cf, plan, source);
  log('three candidates uploaded without traffic and verified');
  const promoted = [];
  try {
    for (const plan of plans) {
      await verifyCurrent();
      const now = await snapshot(cf, plan.target);
      need(now.traffic.version === plan.target.prior.version && now.versions[0] === plan.candidate, 'moved_before_promote');
      promoted.push(plan);
      await deploy(cf, plan.target, plan.candidate);
      await verifyPromoted(cf, plan, source);
      log(plan.target.name + ' promoted');
    }
    for (const plan of plans) await verifyPromoted(cf, plan, source);
    need((await verifyDatabase()) === controls, 'database_controls_changed');
  } catch (error) {
    const cause = error instanceof GateError ? error.message : 'unexpected_failure';
    const failed = [];
    for (const plan of promoted.reverse()) {
      try { await restore(cf, plan); log(plan.target.name + ' restored to exact prior version at 100%'); }
      catch { failed.push(plan.target.name); }
    }
    throw new GateError(failed.length ? `ROLLBACK UNPROVEN for ${failed.join(' ')} after ${cause}` : `stopped and restored: ${cause}`);
  }
}

export function cfFactory(e, fetchImpl = fetch) {
  need(/^[0-9a-f]{32}$/.test(e.CLOUDFLARE_ACCOUNT_ID ?? '')
    && sha(e.CLOUDFLARE_ACCOUNT_ID) === '1d4cd1b25f7f387e085b8be8e9b2ae951e072c02f03dfcfad28c14eb61c4721c'
    && e.CLOUDFLARE_API_TOKEN, 'cloudflare_auth');
  const base = `https://api.cloudflare.com/client/v4/accounts/${e.CLOUDFLARE_ACCOUNT_ID}/workers`;
  return async (path, method = 'GET', body) => {
    let response;
    try {
      response = await fetchImpl(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + e.CLOUDFLARE_API_TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    } catch { throw new GateError('cloudflare_transport'); }
    need(response.ok, 'cloudflare_http_' + response.status);
    const reply = await response.json().catch(() => null);
    need(reply?.success === true, 'cloudflare_refusal');
    return reply.result;
  };
}

function github(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', `repos/${REPO}/${path}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 }));
  } catch { throw new GateError('github_readback'); }
}
const head = (branch) => github('git/ref/heads/' + branch).object?.sha;
const query = (text) => management('query', { method: 'POST', body: JSON.stringify({ query: text, read_only: true }) });

async function main() {
  const e = process.env;
  verifyOwner(e);
  const db = JSON.parse(readFileSync(DB_PIN, 'utf8'));
  verifyDbPin(db);
  verifyDbEvidence(db, github('actions/runs/' + db.run), github(`actions/runs/${db.run}/jobs?per_page=100`), e.GITHUB_REPOSITORY_OWNER);
  const canonical = head(CANONICAL);
  verifySourceMarker(e, db, { canonical, release: head(REF),
    commit: github('git/commits/' + e.GITHUB_SHA), parent: github('git/commits/' + canonical) });
  for (const source of [APPROVED, db.source]) {
    need(['ahead', 'identical'].includes(github(`compare/${source}...${canonical}`).status), 'source_not_in_canonical');
  }
  verifySourceCI(github(`actions/runs?head_sha=${canonical}&event=push&per_page=100`).workflow_runs, canonical);
  const plans = TARGETS.map((target) => ({ target, bytes: readFileSync(`${e.CLEF_BUNDLES}/${target.name}/${target.file}`) }));
  await release(cfFactory(e), plans, canonical, {
    verifyCurrent: async () => need(head(CANONICAL) === canonical && head(REF) === e.GITHUB_SHA, 'source_moved'),
    verifyDatabase: async () => {
      const ledger = await query(LOGICAL_LEDGER_QUERY);
      need(ledger?.length === 1 && Object.keys(AFTER).every((k) => ledger[0][k] === AFTER[k]), 'database_ledger_drift');
      const rows = await query(readFileSync(STATE_SQL, 'utf8'));
      const state = JSON.parse(rows[0].state);
      verifyContextState(state, 1);
      return state.controls_sha256;
    },
  });
  console.log('Three Workers on the exact new versions at 100%; settings unchanged, pilot OFF, TattooAI untouched');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    console.error('Clef Worker operator stopped: ' + (error instanceof GateError ? error.message : 'unexpected_failure'));
    process.exitCode = 1;
  }
}
