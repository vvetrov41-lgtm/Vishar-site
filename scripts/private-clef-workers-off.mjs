// Code-only release of the Clef context change to four Workers. Each candidate is
// that Worker's own live source plus the approved overlay (clef-overlays), with
// every binding inherited from the frozen active version, verified while it holds
// no traffic, then promoted. No wrangler deploy, secret write, variable, cron,
// route or setting change, and no request to a Worker or provider.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { management, LOGICAL_LEDGER_QUERY, LOGICAL_BACKUP } from './private-image-apply-gate.mjs';
import { MANIFEST } from './clef-worker-overlays.mjs';
import { AFTER, REFS, WORKFLOW as DB_WORKFLOW, STATE_SQL, verifyContextState } from './private-clef-context-release.mjs';

export const REPO = 'vvetrov41-lgtm/Vishar-site';
export const REF = 'release/private-crm-rc1787-backend-auth-clef-workers-off';
export const CANONICAL = 'agent/platform-telegram-self-service';
export const APPROVED = '46589f036f9aaf0272ba81e923d79c9522fa3dc2';
export const DB_PIN = 'scripts/private-clef-workers-off-db.json';
export const SOURCE_CI = Object.freeze(['Static Validation', 'CRM and booking validation', 'Vishar skills integrity']);
const SHADOW = 'CLEF_REPLY_SHADOW';
export const MESSAGE = 'Clef context overlay, pilot admission OFF';

// The live versions read on 2026-12-29: worker, version, deployment, the shadow
// variable it carries, and SHA-256 of the non-secret metadata. Source commits and
// module pins are in the overlay manifest; secret values are never returned.
export const TARGETS = Object.freeze([
  ['vishar-whatsapp-webhook-production', 'b527072bae9e431e869042efaa88dfc9',
    '73778d11-30b1-4e9c-bd05-224f8f25c41f', '0a5048d0-d9f0-45b7-bd65-21a234a77061', null, {
      bindings: 'd185de85ba95065e503ff459701b334e53d0c83f71407785b90893f593255174',
      settings: '4d59fd1d35892efe8792575984bf2421c1aaa89dbdd87034b004f439bef4241c',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: 'de568688c844aae42f8818f3847845ea1428cc123549d4b47e357636c11f1c1c' }],
  ['vishar-whatsapp-drain-production', '7560812ffce04fe19e9b06e6c0649a13',
    '7cf130c1-9a48-446d-ba12-8da3b1adad6e', '3cdd5c85-7028-4daa-a380-eb62627b1c97', null, {
      bindings: '4edc324a284eeb41e35173d5ef2aeffecdd1115c25c3119cb8f0d7bce560b8a4',
      settings: '4d59fd1d35892efe8792575984bf2421c1aaa89dbdd87034b004f439bef4241c',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945' }],
  ['vishar-instagram-production', '9788ac56f8ed4cb3b655cf7d5c507fb4',
    '145d58a8-83f0-450d-8bbc-eba141f31e5b', '35188036-427a-48e2-87b3-01abe83c0e34', null, {
      bindings: '4abd181fdf0d9e330c6b004bc4a517eb913a8bfa2b8f79e1e441c38e529645e0',
      settings: '7eda34ff58e3dd80e0cb565123b7a4913f3e5950fd87d3c4e0b475b65555a713',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: '30e312825bb06c36721a0f40088937653e78764ef3e27582bc25848ef0cd5d3c',
      domain: 'aa7ccac028d7f748131ffc6b41e707d9adc6e6d5b7cc0d2a8a075bdac21c0348' }],
  ['tattooai', 'b23cbb9b6fdf4cb0901e3b8752891d6a',
    '4f7ea057-0797-4ea7-bc75-2e57cf17372e', '4f2daa74-891c-44ac-bd51-04c7f666592a', 'pilot', {
      bindings: '5c4fec804c60e73bc89effbfcd56d28167c730c67c8e4b32477fda1725524a88',
      settings: '4af9b87929fd7fa24cf1d01e1c133ff078f423442c8afc2062883b905b267115',
      cron: '6daa9ec137a94fc5962f6d05ab16df8dba70096ae34571ccd552ac130cd733c5',
      subdomain: 'c49aada11f8b7ae2265faf2ba257bd94d33cd2a864ef91b6654bb7974adfec57',
      domain: '34eaef06b909b02cab9ee4d9c1731a5b8311712cc2187ec517da037cebc2c471' }],
].map(([name, workerId, version, deployment, shadow, digests]) => {
  const { source, config, file, prior, candidate } = MANIFEST.targets[name];
  return Object.freeze({ name, workerId, config, file, shadow, digests, priorSource: source,
    prior: { version, deployment, ...prior }, candidate });
}));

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
    annotations: { 'workers/tag': source, 'workers/message': MESSAGE },
  };
  for (const key of ['compatibility_date', 'compatibility_flags', 'usage_model', 'limits', 'placement']) {
    if (prior[key] !== undefined) body[key] = prior[key];
  }
  return body;
}

export function liveVersion(result) {
  const list = Array.isArray(result) ? result : result?.deployments;
  need(list?.[0]?.versions?.length === 1 && list[0].versions[0].percentage === 100, 'traffic_not_single');
  need(uuid(list[0].id) && uuid(list[0].versions[0].version_id) && list[0].strategy === 'percentage', 'traffic_shape');
  return { deployment: list[0].id, version: list[0].versions[0].version_id };
}

export function verifySettings(target, snapshot) {
  const { bindings, annotations, ...settings } = snapshot.settings;
  const set = bindingSet(bindings);
  need(digest(set) === target.digests.bindings, 'binding_drift');
  // Carried exactly as live: TattooAI keeps 'pilot', which the disabled database
  // admission keeps inert; the others have no such variable.
  need((set.find((b) => b.name === SHADOW)?.text ?? null) === target.shadow, 'shadow_drift');
  need(digest(settings) === target.digests.settings, 'settings_drift');
  for (const key of ['cron', 'subdomain', 'domain']) need(digest(snapshot[key]) === target.digests[key], key + '_drift');
}

export function verifyCandidate(target, version, prior, id, source) {
  verifyModule(version, id, target.file, target.candidate);
  need(equals(bindingSet(version.bindings), bindingSet(prior.bindings)), 'candidate_binding_drift');
  need(equals(versionMeta(version), versionMeta(prior)), 'candidate_meta_drift');
  need(version.annotations?.['workers/tag'] === source && version.annotations?.['workers/message'] === MESSAGE,
    'candidate_tag');
}

export const marker = (canonical, db) =>
  `CLEF WORKERS OFF canonical=${canonical} approved=${APPROVED} database=${db.source} run=${db.run} overlays=${digest(MANIFEST)}`;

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
const only = (versions, id) => versions?.length === 1 && versions[0].version_id === id && versions[0].percentage === 100;
// force=false keeps the API's own safety checks. Only the id our POST returned,
// read back by that id as exactly this version at 100%, names our own write; an
// id seen in current traffic never does.
async function deploy(cf, target, id) {
  const path = `/scripts/${target.name}/deployments`;
  const reply = await cf(path + '?force=false', 'POST', { strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }] });
  need(uuid(reply?.id) && reply.id !== target.prior.deployment, 'deployment_receipt_missing');
  need((reply.strategy === undefined || reply.strategy === 'percentage')
    && (reply.versions === undefined || only(reply.versions, id)), 'deployment_receipt_conflict');
  const record = await cf(path + '/' + reply.id);
  need(record?.id === reply.id && record.strategy === 'percentage' && only(record.versions, id), 'deployment_readback_conflict');
  return reply.id;
}

async function priorVersion(cf, target) {
  const prior = await version(cf, target, target.prior.version);
  verifyModule(prior, target.prior.version, target.file, target.prior);
  need(digest(bindingSet(prior.bindings)) === target.digests.bindings, 'prior_binding_drift');
  return prior;
}

// The Worker still serves the frozen deployment, unchanged, and `newest` is the
// latest upload, so nobody else is mid-change.
async function untouched(cf, target, newest) {
  const now = await snapshot(cf, target);
  verifySettings(target, now);
  need(now.traffic.version === target.prior.version && now.traffic.deployment === target.prior.deployment, 'prior_traffic_drift');
  need(now.versions[0] === newest[0] && (newest.length < 2 || now.versions[1] === newest[1]), 'unexpected_version');
}

async function baseline(cf, target) {
  const prior = await priorVersion(cf, target);
  await untouched(cf, target, [target.prior.version]);
  return prior;
}

async function upload(cf, plan, source) {
  const { target, prior, bytes } = plan;
  await untouched(cf, target, [target.prior.version]);
  const created = await cf(`/workers/${target.workerId}/versions?deploy=false`, 'POST', uploadBody(target, prior, bytes, source));
  need(uuid(created?.id) && created.id !== target.prior.version, 'upload_reply');
  verifyCandidate(target, await version(cf, target, created.id), prior, created.id, source);
  await untouched(cf, target, [created.id, target.prior.version]);
  return created.id;
}

async function verifyPromoted(cf, plan, source) {
  const now = await snapshot(cf, plan.target);
  verifySettings(plan.target, now);
  need(now.traffic.version === plan.candidate && now.traffic.deployment === plan.deployment
    && now.versions[0] === plan.candidate, 'promoted_traffic_drift');
  verifyCandidate(plan.target, await version(cf, plan.target, plan.candidate), plan.prior, plan.candidate, source);
}

// Undoes only a promotion this run confirmed and still finds as it left it.
// 'restored': the live deployment is the one our rollback POST returned.
// 'foreign': someone else already serves the prior version; nothing was changed.
// Anything else throws and the Worker is left as it is.
async function restore(cf, plan, source) {
  const { target } = plan;
  const live = async () => liveVersion(await cf(`/scripts/${target.name}/deployments`));
  need(plan.deployment, 'promotion_reply_unknown');
  await priorVersion(cf, target);
  let own = null;
  if ((await live()).version !== target.prior.version) {
    await verifyPromoted(cf, plan, source);
    // Read again right before the write: the checks above take a while.
    const last = await live();
    need(last.deployment === plan.deployment && last.version === plan.candidate, 'promoted_traffic_drift');
    own = await deploy(cf, target, target.prior.version);
    need(own !== plan.deployment, 'rollback_receipt_unknown');
  }
  await priorVersion(cf, target);
  const now = await snapshot(cf, target);
  verifySettings(target, now);
  need(now.traffic.version === target.prior.version && (!own || now.traffic.deployment === own), 'rollback_readback');
  return own ? 'restored' : 'foreign';
}

// The source, CI and database proof and the target's own deployment and settings
// read must together be this fresh when the promotion is sent.
export const GUARD_MS = 30_000;

// Uploads all four first, then promotes one at a time. The slow checks come first;
// source, database and the target are then re-read right before each promotion.
// A failure restores the confirmed promotions only. The database is never touched.
export async function release(cf, plans, source, { verifyCurrent, verifyDatabase, log = console.log, now = Date.now }) {
  for (const plan of plans) plan.prior = await baseline(cf, plan.target);
  const controls = await verifyDatabase();
  const gate = async () => {
    await verifyCurrent();
    need((await verifyDatabase()) === controls, 'database_controls_changed');
  };
  for (const plan of plans) {
    await gate();
    plan.candidate = await upload(cf, plan, source);
  }
  log('candidates uploaded without traffic and verified');
  const attempted = [];
  try {
    for (const plan of plans) {
      for (const done of attempted) await verifyPromoted(cf, done, source);
      await priorVersion(cf, plan.target);
      verifyCandidate(plan.target, await version(cf, plan.target, plan.candidate), plan.prior, plan.candidate, source);
      // Nothing slow from here to the POST.
      const started = now();
      await gate();
      await untouched(cf, plan.target, [plan.candidate, plan.target.prior.version]);
      need(now() - started <= GUARD_MS, 'guard_stale');
      attempted.push(plan);
      plan.deployment = await deploy(cf, plan.target, plan.candidate);
      await verifyPromoted(cf, plan, source);
      log(plan.target.name + ' promoted');
    }
    await gate();
    for (const plan of plans) await verifyPromoted(cf, plan, source);
  } catch (error) {
    const cause = error instanceof GateError ? error.message : 'unexpected_failure';
    const unknown = [];
    const foreign = [];
    for (const plan of attempted.reverse()) {
      try {
        if (await restore(cf, plan, source) === 'foreign') foreign.push(plan.target.name);
        else log(plan.target.name + ' rolled back to the exact prior version at 100%');
      } catch { unknown.push(plan.target.name); }
    }
    const report = [unknown.length && `UNKNOWN state for ${unknown.join(' ')}, not overwritten`,
      foreign.length && `FOREIGN deployment of the prior version on ${foreign.join(' ')}, not changed by this run`].filter(Boolean);
    throw new GateError(report.length ? `${report.join('; ')}, after ${cause}` : `stopped and restored: ${cause}`);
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
      { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 }));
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
    // The marker commit is immutable, so unmoved refs keep its proof; CI can change.
    verifyCurrent: async () => {
      need(head(CANONICAL) === canonical && head(REF) === e.GITHUB_SHA, 'source_moved');
      verifySourceCI(github(`actions/runs?head_sha=${canonical}&event=push&per_page=100`).workflow_runs, canonical);
    },
    verifyDatabase: async () => {
      const ledger = await query(LOGICAL_LEDGER_QUERY);
      need(ledger?.length === 1 && Object.keys(AFTER).every((k) => ledger[0][k] === AFTER[k]), 'database_ledger_drift');
      const rows = await query(readFileSync(STATE_SQL, 'utf8'));
      const state = JSON.parse(rows[0].state);
      verifyContextState(state, 1);
      return state.controls_sha256;
    },
  });
  console.log('Four Workers on the exact new versions at 100%; settings unchanged, pilot admission OFF');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    console.error('Clef Worker operator stopped: ' + (error instanceof GateError ? error.message : 'unexpected_failure'));
    process.exitCode = 1;
  }
}
