// Synthetic only: no network, Cloudflare, Supabase or GitHub call.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { pushBranches, filterMatches } from './check-release-ref-routing.mjs';
import { normalise, moduleRecord } from './clef-context-worker-closure.mjs';
import { verifyTransposed } from './clef-worker-overlays.mjs';
import { APPROVED, CANONICAL, DB_PIN, GUARD_MS, REF, TARGETS, digest, bindingSet, marker, release, uploadBody,
  verifyDbEvidence, verifyDbPin, verifyOwner, verifySourceCI, verifySourceMarker } from './private-clef-workers-off.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
for (const t of TARGETS) {
  for (const value of [t.prior.sha256, t.candidate.sha256, ...Object.values(t.digests)]) assert.match(value, /^[0-9a-f]{64}$/);
}

// Raw bytes: a binary module differing only in invalid UTF-8 must differ.
const a = moduleRecord('m.wasm', Buffer.from([0, 97, 0xff]), 'root');
const b = moduleRecord('m.wasm', Buffer.from([0, 97, 0xfe]), 'root');
assert.notEqual(a.sha256, b.sha256);
assert.equal(a.bytes, 3);
assert.equal(String(Buffer.from([0xff])), String(Buffer.from([0xfe])), 'UTF-8 reading would have hidden it');
assert.equal(normalise('a.js', Buffer.from('// ../../x/tree/workers/a.js\nconst p = "../../x/tree/";\n'), '../../x/tree').toString(),
  '// <root>/workers/a.js\nconst p = "../../x/tree/";\n');
assert.deepEqual(normalise('a.wasm', Buffer.from('// tree/a.js\n'), 'tree'), Buffer.from('// tree/a.js\n'));

// A transposed hunk may rebind a call but not add anything.
verifyTransposed('+    const receipt = await f(x);\n', '+      : await f(x);\n');
assert.throws(() => verifyTransposed('+  await f(x);\n+  extra();\n', '+  await f(x);\n'), /does not/);
assert.deepEqual(TARGETS.map((t) => [t.name, t.shadow]).filter(([, shadow]) => shadow), [['tattooai', 'pilot']]);

// Pinned to the one successful protected apply; an empty pin still stops.
assert.deepEqual(JSON.parse(readFileSync(DB_PIN, 'utf8')),
  { run: '52549951202', source: '6d93353a45c7d5a06def5f6fba400b120459023a' });
assert.throws(() => verifyDbPin({ run: null, source: null }), /database_evidence_not_pinned/);
const db = { run: '12', source: 'b'.repeat(40) };
const run = { id: 12, head_sha: db.source, head_branch: 'release/private-crm-rc1787-backend-auth-clef-context-apply',
  path: '.github/workflows/deploy-private-production-database.yml', event: 'workflow_dispatch', status: 'completed',
  conclusion: 'success', run_attempt: 1, actor: { login: 'owner' }, triggering_actor: { login: 'owner' } };
const jobs = { jobs: [{ name: 'Private CRM production database gate', conclusion: 'success',
  steps: ['Verify production state before the CLEF_CONTEXT apply', 'Apply production migrations without seed',
    'Read back the CLEF_CONTEXT apply'].map((name) => ({ name, conclusion: 'success' })) }] };
verifyDbEvidence(db, run, jobs, 'owner');
for (const stale of [{ head_sha: 'c'.repeat(40) }, { run_attempt: 2 }, { conclusion: 'failure' },
  { head_branch: 'release/private-crm-rc1787-backend-auth-clef-context-dry-run' }, { actor: { login: 'other' } }]) {
  assert.throws(() => verifyDbEvidence(db, { ...run, ...stale }, jobs, 'owner'), /database_run_drift/);
}
assert.throws(() => verifyDbEvidence(db, run, { jobs: [{ ...jobs.jobs[0], steps: jobs.jobs[0].steps.slice(0, 2) }] }, 'owner'));

const C = 'c'.repeat(40);
const e = { GITHUB_REPOSITORY: 'vvetrov41-lgtm/Vishar-site', GITHUB_REF_NAME: REF, GITHUB_EVENT_NAME: 'push',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_ACTOR: 'owner', GITHUB_TRIGGERING_ACTOR: 'owner', GITHUB_REPOSITORY_OWNER: 'owner',
  EVENT_CREATED: 'false', EVENT_FORCED: 'false', EVENT_BEFORE: C, PROJECT_REF: 'vfjexhfdbrjmuxfdvbdx', GITHUB_SHA: 'd'.repeat(40) };
verifyOwner(e);
for (const bad of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_ACTOR: 'other' }, { GITHUB_TRIGGERING_ACTOR: 'other' },
  { EVENT_CREATED: 'true' }, { EVENT_FORCED: 'true' }, { GITHUB_REF_NAME: CANONICAL }]) {
  assert.throws(() => verifyOwner({ ...e, ...bad }), /owner_gate/);
}
const source = { canonical: C, release: e.GITHUB_SHA, parent: { sha: C, tree: { sha: 't' } },
  commit: { sha: e.GITHUB_SHA, parents: [{ sha: C }], tree: { sha: 't' }, message: marker(C, db) + '\n' } };
assert.ok(marker(C, db).includes(APPROVED));
verifySourceMarker(e, db, source);
for (const bad of [{ release: C }, { canonical: 'a'.repeat(40) },
  { commit: { ...source.commit, tree: { sha: 'changed' } } },
  { commit: { ...source.commit, parents: [{ sha: C }, { sha: C }] } },
  { commit: { ...source.commit, message: marker(C, { ...db, run: '13' }) } }]) {
  assert.throws(() => verifySourceMarker(e, db, { ...source, ...bad }));
}
const ci = ['Static Validation', 'CRM and booking validation', 'Vishar skills integrity']
  .map((name) => ({ name, head_sha: C, head_branch: CANONICAL, event: 'push', status: 'completed', conclusion: 'success' }));
verifySourceCI(ci, C);
assert.throws(() => verifySourceCI(ci.slice(1), C), /canonical_ci/);
assert.throws(() => verifySourceCI([...ci, { ...ci[0], conclusion: 'failure' }], C), /canonical_ci/);

// Only this operator and a read-only validation start on its ref.
const started = readdirSync('.github/workflows').filter((f) =>
  filterMatches(pushBranches(readFileSync('.github/workflows/' + f, 'utf8')), REF)).sort();
assert.deepEqual(started, ['private-clef-workers-off.yml', 'whatsapp-production-onboarding-validation.yml']);

// An in-memory Cloudflare with two Workers. Secret values exist only server side.
// `hook(event, worker, world)` injects a change at an exact point.
const UUIDS = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
function world({ hook = () => {} } = {}) {
  const calls = [];
  const workers = new Map();
  let serial = 100;
  const targets = ['one', 'two'].map((name, i) => {
    const prior = Buffer.from('old ' + name);
    const next = Buffer.from('new ' + name);
    const bindings = [{ name: 'SECRET', type: 'secret_text' }, { name: 'FLAG', type: 'plain_text', text: 'true' },
      ...(i ? [{ name: 'CLEF_REPLY_SHADOW', type: 'plain_text', text: 'pilot' }] : [])];
    const settings = { compatibility_date: '2026-01-01', logpush: false };
    const t = { name, workerId: 'w' + i, file: name + '.js', shadow: i ? 'pilot' : null,
      prior: { version: UUIDS(i + 1), deployment: UUIDS(i + 11), bytes: prior.length, sha256: sha(prior) },
      candidate: { bytes: next.length, sha256: sha(next) },
      digests: { bindings: digest(bindingSet(bindings)), settings: digest(settings), cron: digest({ schedules: [] }),
        subdomain: digest({ enabled: false }), domain: digest([]) } };
    const module = (bytes) => [{ name: t.file, content_type: 'application/javascript+module', content_base64: bytes.toString('base64') }];
    workers.set(name, { t, settings, bindings, secrets: { [t.prior.version]: 'value-' + name },
      versions: [{ id: t.prior.version, main_module: t.file, compatibility_date: '2026-01-01', modules: module(prior),
        bindings: structuredClone(bindings) }],
      deployments: [{ id: t.prior.deployment, versions: [{ version_id: t.prior.version, percentage: 100 }], strategy: 'percentage' }] });
    return { target: t, bytes: next };
  });
  const api = { targets, workers, calls };
  api.cf = async (path, method = 'GET', body) => {
    calls.push({ path, method, body });
    const [route, search] = path.split('?');
    const [, kind, key, ...rest] = route.split('/');
    if (kind === 'domains') return [];
    const w = [...workers.values()].find((x) => x.t.name === key || x.t.workerId === key);
    if (kind === 'workers') {
      if (method === 'POST') {
        assert.equal(search, 'deploy=false');
        const id = UUIDS(serial++);
        assert.ok(body.bindings.every((x) => x.type === 'inherit' && x.version_id === w.t.prior.version && !('text' in x)));
        w.secrets[id] = w.secrets[w.t.prior.version];
        w.versions.unshift({ id, main_module: body.main_module, compatibility_date: body.compatibility_date,
          modules: body.modules, bindings: structuredClone(w.bindings), annotations: body.annotations });
        hook('uploaded', w.t.name, api);
        return { id };
      }
      return rest.length === 1 ? w.versions : w.versions.find((v) => v.id === rest[1]);
    }
    if (rest[0] === 'deployments') {
      if (rest[1]) return w.deployments.find((d) => d.id === rest[1]);
      if (method === 'POST') {
        assert.equal(search, 'force=false');
        const up = body.versions[0].version_id !== w.t.prior.version;
        w.deployments.unshift({ id: UUIDS(serial++), ...body });
        const reply = w.deployments[0];
        if (up) hook('promoted', w.t.name, api);
        return reply;
      }
      return { deployments: w.deployments };
    }
    return { settings: { ...w.settings, bindings: w.bindings }, schedules: { schedules: [] }, subdomain: { enabled: false } }[rest[0]];
  };
  api.live = (name) => workers.get(name).deployments[0].versions[0].version_id;
  api.posts = (suffix) => calls.filter((c) => c.method === 'POST' && c.path.split('?')[0].endsWith(suffix));
  return api;
}
const gates = { verifyCurrent: async () => {}, verifyDatabase: async () => 'controls', log: () => {} };
const run2 = (x, g = gates) => release(x.cf, x.targets, C, g);

const ok = world();
await run2(ok);
for (const { target } of ok.targets) {
  assert.notEqual(ok.live(target.name), target.prior.version);
  const w = ok.workers.get(target.name);
  assert.equal(w.secrets[ok.live(target.name)], w.secrets[target.prior.version]);
}
assert.deepEqual(ok.calls.filter((c) => c.method !== 'GET').map((c) => c.method + ' ' + c.path), [
  'POST /workers/w0/versions?deploy=false', 'POST /workers/w1/versions?deploy=false',
  'POST /scripts/one/deployments?force=false', 'POST /scripts/two/deployments?force=false']);

// Any drift stops before the first upload.
for (const drift of [(w) => { w.bindings.push({ name: 'CLEF_REPLY_SHADOW', type: 'plain_text', text: 'pilot' }); },
  (w) => { w.bindings.splice(0, 1); }, (w) => { w.settings.logpush = true; },
  (w) => { w.versions.unshift({ id: 'unexpected' }); }, (w) => { w.versions[0].modules[0].content_base64 = ''; },
  (w) => { w.versions[0].bindings.pop(); }]) {
  const x = world();
  drift(x.workers.get('one'));
  await assert.rejects(run2(x));
  assert.equal(x.calls.filter((c) => c.method !== 'GET').length, 0);
}
const wrongBytes = world();
assert.throws(() => uploadBody(wrongBytes.targets[0].target, wrongBytes.workers.get('one').versions[0], Buffer.from('other'), C), /candidate_bytes/);

// A change between upload and promotion blocks every promotion.
for (const drift of [(w) => { w.bindings[1] = { ...w.bindings[1], text: 'false' }; },
  (w) => { w.settings.logpush = true; }, (w) => { w.versions[0].modules[0].content_base64 = ''; },
  (w) => { w.deployments.unshift({ id: UUIDS(999), versions: w.deployments[0].versions }); }]) {
  const x = world({ hook: (event, name, api) => { if (event === 'uploaded' && name === 'two') drift(api.workers.get('one')); } });
  await assert.rejects(run2(x), /stopped and restored/);
  assert.equal(x.posts('/deployments').length, 0);
}
let reads = 0;
const flipped = world();
await assert.rejects(run2(flipped, { ...gates, verifyDatabase: async () => (++reads < 4 ? 'controls' : 'on') }), /database_controls_changed/);
assert.equal(flipped.posts('/deployments').length, 0);

// A lost promotion reply is unknown: that Worker is left alone, the other restored.
const lost = world({ hook: (event, name) => { if (event === 'promoted' && name === 'two') throw new Error('lost reply'); } });
await assert.rejects(run2(lost), /UNKNOWN state for two,/);
assert.equal(lost.live('one'), lost.targets[0].target.prior.version);
assert.notEqual(lost.live('two'), lost.targets[1].target.prior.version);
assert.equal(lost.posts('/scripts/two/deployments').length, 1);

// Someone else's deployment over a promoted Worker is never overwritten.
const external = world({ hook: (event, name, api) => {
  if (event === 'promoted' && name === 'two') {
    api.workers.get('one').deployments.unshift({ id: UUIDS(998), strategy: 'percentage', versions: [{ version_id: UUIDS(997), percentage: 100 }] });
  }
} });
await assert.rejects(run2(external), /UNKNOWN state for one,/);
assert.equal(external.live('one'), UUIDS(997));
assert.equal(external.posts('/scripts/one/deployments').length, 1);
assert.equal(external.live('two'), external.targets[1].target.prior.version);

// The database flips after the already promoted Worker was rechecked: the second
// promotion is never sent and the first is rolled back.
let controls = 'controls';
const late = world();
const lateCf = async (path, method, body) => {
  const reply = await late.cf(path, method, body);
  if (late.posts('/deployments').length === 1 && path.startsWith('/workers/w0/versions/' + late.live('one'))) controls = 'on';
  return reply;
};
await assert.rejects(release(lateCf, late.targets, C, { ...gates, verifyDatabase: async () => controls }),
  /stopped and restored: database_controls_changed/);
assert.equal(late.posts('/scripts/two/deployments').length, 0);
assert.equal(late.live('one'), late.targets[0].target.prior.version);

// A guard older than its bound sends nothing.
let clock = 0;
const slow = world();
await assert.rejects(run2(slow, { ...gates, now: () => (clock += GUARD_MS + 1) }), /guard_stale/);
assert.equal(slow.posts('/deployments').length, 0);

// Someone else puts the prior version back: reported, not counted as our rollback,
// and not written to.
const prior = (api, id) => api.workers.get('one').deployments.unshift(
  { id: UUIDS(id), strategy: 'percentage', versions: [{ version_id: api.targets[0].target.prior.version, percentage: 100 }] });
const samePrior = world({ hook: (event, name, api) => { if (event === 'promoted' && name === 'two') prior(api, 996); } });
await assert.rejects(run2(samePrior), /FOREIGN deployment of the prior version on one, not changed/);
assert.equal(samePrior.posts('/scripts/one/deployments').length, 1);
assert.equal(samePrior.workers.get('one').deployments[0].id, UUIDS(996));
assert.equal(samePrior.live('two'), samePrior.targets[1].target.prior.version);

// A competing prior-version deployment right after our rollback POST, or a reply
// without an id, leaves that Worker UNKNOWN and writes nothing more.
for (const damage of [(api) => prior(api, 995), (api, reply) => { delete reply.id; }]) {
  const x = world({ hook: (event, name, api) => { if (event === 'promoted' && name === 'two') api.workers.get('two').settings.logpush = true; } });
  const cf = async (path, method, body) => {
    const reply = await x.cf(path, method, body);
    if (method === 'POST' && path === '/scripts/one/deployments?force=false' && body.versions[0].version_id === x.targets[0].target.prior.version) {
      const copy = { ...reply };
      damage(x, copy);
      return copy;
    }
    return reply;
  };
  await assert.rejects(release(cf, x.targets, C, gates), /UNKNOWN state for two one, not overwritten/);
  assert.equal(x.posts('/scripts/one/deployments').length, 2);
}

// A live deployment without real ids or the percentage strategy is not a baseline.
for (const damage of [(d) => { d.id = 'x'; }, (d) => { d.versions[0].version_id = 'x'; }, (d) => { d.strategy = 'other'; }]) {
  const x = world();
  damage(x.workers.get('one').deployments[0]);
  await assert.rejects(run2(x), /traffic_shape/);
  assert.equal(x.calls.filter((c) => c.method !== 'GET').length, 0);
}
// The candidate must carry our message, not only our source tag.
const relabelled = world({ hook: (event, name, api) => {
  if (event === 'uploaded') api.workers.get(name).versions[0].annotations = { 'workers/tag': C, 'workers/message': 'other' };
} });
await assert.rejects(run2(relabelled), /candidate_tag/);
assert.equal(relabelled.posts('/deployments').length, 0);

// A promotion reply that does not prove our own write is never owned: no
// rollback is sent for that Worker, even though it now serves the candidate.
for (const forge of [(reply) => ({ ...reply, id: 'not-a-uuid' }), () => ({}),
  (reply, x) => ({ id: x.targets[0].target.prior.deployment }), () => ({ id: UUIDS(994) }),
  (reply) => ({ ...reply, strategy: 'other' })]) {
  const x = world();
  const cf = async (path, method, body) => {
    const reply = await x.cf(path, method, body);
    return method === 'POST' && path.startsWith('/scripts/one/') ? forge(reply, x) : reply;
  };
  await assert.rejects(release(cf, x.targets, C, gates), /UNKNOWN state for one, not overwritten/);
  assert.equal(x.posts('/scripts/one/deployments').length, 1);
  assert.equal(x.posts('/scripts/two/deployments').length, 0);
}
// The same when the record read back by that id names another version.
const falseRecord = world();
await assert.rejects(release(async (path, method, body) => {
  const reply = await falseRecord.cf(path, method, body);
  return /^\/scripts\/one\/deployments\/[0-9]/.test(path)
    ? { ...reply, versions: [{ version_id: UUIDS(993), percentage: 100 }] } : reply;
}, falseRecord.targets, C, gates), /UNKNOWN state for one, not overwritten/);
assert.equal(falseRecord.posts('/scripts/one/deployments').length, 1);

console.log('Clef Worker operator: overlay projection, inherited bindings, pre-promotion drift and unknown-state rollback verified');
