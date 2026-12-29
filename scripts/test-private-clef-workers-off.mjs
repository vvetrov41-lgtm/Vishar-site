// Synthetic only: no network, Cloudflare, Supabase or GitHub call.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { pushBranches, filterMatches } from './check-release-ref-routing.mjs';
import { normalise, moduleRecord } from './clef-context-worker-closure.mjs';
import { APPROVED, CANONICAL, DB_PIN, REF, TARGETS, digest, bindingSet, marker, release, uploadBody,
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

// The database pin ships null and nothing proceeds without it.
assert.throws(() => verifyDbPin(JSON.parse(readFileSync(DB_PIN, 'utf8'))), /database_evidence_not_pinned/);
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
function world({ fail } = {}) {
  const calls = [];
  const workers = new Map();
  const targets = ['one', 'two'].map((name, i) => {
    const prior = Buffer.from('old ' + name);
    const next = Buffer.from('new ' + name);
    const bindings = [{ name: 'SECRET', type: 'secret_text' }, { name: 'FLAG', type: 'plain_text', text: 'true' }];
    const settings = { compatibility_date: '2026-01-01', logpush: false };
    const t = { name, workerId: 'w' + i, file: name + '.js',
      prior: { version: `${i}1111111-1111-4111-8111-111111111111`, deployment: 'd0' + i, bytes: prior.length, sha256: sha(prior) },
      candidate: { bytes: next.length, sha256: sha(next) },
      digests: { bindings: digest(bindingSet(bindings)), settings: digest(settings), cron: digest({ schedules: [] }),
        subdomain: digest({ enabled: false }), domain: digest([]) } };
    const module = (bytes) => [{ name: t.file, content_type: 'application/javascript+module', content_base64: bytes.toString('base64') }];
    workers.set(name, { t, settings, bindings, secrets: { [t.prior.version]: 'value-' + name },
      versions: [{ id: t.prior.version, main_module: t.file, compatibility_date: '2026-01-01', modules: module(prior), bindings }],
      deployments: [{ id: t.prior.deployment, versions: [{ version_id: t.prior.version, percentage: 100 }] }] });
    return { target: t, bytes: next };
  });
  const cf = async (path, method = 'GET', body) => {
    calls.push({ path, method, body });
    const [, kind, key, ...rest] = path.split('?')[0].split('/');
    const w = kind === 'domains' ? null : [...workers.values()].find((x) => x.t.name === key || x.t.workerId === key);
    if (kind === 'domains') return [];
    if (kind === 'workers') {
      if (method === 'POST') {
        const id = `${w.t.workerId.slice(1)}2222222-2222-4222-8222-222222222222`;
        const from = body.bindings[0].version_id;
        assert.ok(body.bindings.every((x) => x.type === 'inherit' && x.version_id === w.t.prior.version && !('text' in x)));
        w.secrets[id] = w.secrets[from];
        w.versions.unshift({ id, main_module: body.main_module, compatibility_date: body.compatibility_date,
          modules: body.modules, bindings: w.bindings, annotations: body.annotations });
        return { id };
      }
      return rest.length === 1 ? w.versions : w.versions.find((v) => v.id === rest[1]);
    }
    if (rest[0] === 'deployments') {
      if (method === 'POST') {
        const id = body.versions[0].version_id;
        if (fail === w.t.name && id !== w.t.prior.version) {
          w.deployments.unshift({ id: 'x', versions: body.versions });
          throw new Error('lost reply');
        }
        w.deployments.unshift({ id: 'd' + calls.length, versions: body.versions });
        return w.deployments[0];
      }
      return { deployments: w.deployments };
    }
    return { settings: { ...w.settings, bindings: w.bindings }, schedules: { schedules: [] }, subdomain: { enabled: false } }[rest[0]];
  };
  const live = (name) => workers.get(name).deployments[0].versions[0].version_id;
  return { cf, targets, workers, calls, live };
}
const gates = { verifyCurrent: async () => {}, verifyDatabase: async () => 'controls', log: () => {} };

const ok = world();
await release(ok.cf, ok.targets, C, gates);
for (const { target } of ok.targets) {
  assert.notEqual(ok.live(target.name), target.prior.version);
  const w = ok.workers.get(target.name);
  assert.equal(w.secrets[ok.live(target.name)], w.secrets[target.prior.version]);
}
const writes = ok.calls.filter((c) => c.method !== 'GET').map((c) => c.method + ' ' + c.path);
assert.deepEqual(writes, ['POST /workers/w0/versions', 'POST /workers/w1/versions',
  'POST /scripts/one/deployments', 'POST /scripts/two/deployments']);

// A lost reply on the second promotion restores both to the exact prior versions.
const partial = world({ fail: 'two' });
await assert.rejects(release(partial.cf, partial.targets, C, gates), /stopped and restored/);
for (const { target } of partial.targets) assert.equal(partial.live(target.name), target.prior.version);

// Any drift stops before the first upload.
for (const drift of [(w) => { w.bindings.push({ name: 'CLEF_REPLY_SHADOW', type: 'plain_text', text: 'pilot' }); },
  (w) => { w.bindings.splice(0, 1); }, (w) => { w.settings.logpush = true; },
  (w) => { w.versions.unshift({ id: 'unexpected' }); }, (w) => { w.versions[0].modules[0].content_base64 = ''; }]) {
  const x = world();
  drift(x.workers.get('one'));
  await assert.rejects(release(x.cf, x.targets, C, gates));
  assert.equal(x.calls.filter((c) => c.method !== 'GET').length, 0);
}
const wrongBytes = world();
assert.throws(() => uploadBody(wrongBytes.targets[0].target, wrongBytes.workers.get('one').versions[0], Buffer.from('other'), C), /candidate_bytes/);
let reads = 0;
const moved = world();
await assert.rejects(release(moved.cf, moved.targets, C, { ...gates, verifyDatabase: async () => 'controls-' + reads++ }),
  /restored: database_controls_changed/);
for (const { target } of moved.targets) assert.equal(moved.live(target.name), target.prior.version);

console.log('Clef Worker operator: raw bytes, inherited bindings, pinned DB/owner/source/marker and exact rollback verified');
