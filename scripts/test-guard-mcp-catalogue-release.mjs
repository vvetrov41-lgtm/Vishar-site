// Offline tests for the reusable MCP catalogue rollout route. No credentials,
// Cloudflare API or production network: fetch is replaced in every child.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, chmodSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { guardedRelease, PREVIOUS_VERSION as FIRST_REPLY_VERSION, WORKER } from './guard-first-reply-mcp-release.mjs';
import { releaseIdentity, MESSAGE_PREFIX } from './guard-mcp-catalogue-release.mjs';
import { readManifest, readinessSql, DELTAS, verifyCatalogueDelta, CANARY_FUNCTION_PINS } from './mcp-catalogue-delta.mjs';
import { assertAuthOnlyCompiledEquivalence, collectCompiledModules, FORBIDDEN_COMPILED_DRIFT } from './verify-mcp-auth-only-bundle.mjs';
import { assertReviewedOverlay, withoutReviewedGuidance, REVIEWED_GUIDANCE_ADDITION } from './verify-mcp-photo-dormant-bundle.mjs';

const manifest = readManifest(fileURLToPath(new URL('..', import.meta.url)));
const previous = manifest.previous_version;
const candidate = '22222222-2222-4222-8222-222222222222';
const foreign = '33333333-3333-4333-8333-333333333333';
const oldDeployment = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const newDeployment = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const rollbackDeployment = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const otherDeployment = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const source = '1'.repeat(40);
const message = MESSAGE_PREFIX + source + ' run 123/1';
const state = (id, version) => ({ id, versions: [{ version_id: version, percentage: 100 }] });

function fixture({ fail, foreignDuring = false, staleTag = false } = {}) {
  let active = state(oldDeployment, previous);
  let deployed = false;
  const restored = [];
  const hooks = {
    source, message, previousVersion: previous, previousSource: manifest.previous_source,
    readActive: async () => structuredClone(active),
    readVersion: async id => ({ id, annotations: {
      'workers/tag': id === previous ? (staleTag ? '0'.repeat(40) : manifest.previous_source) : source,
      'workers/message': id === candidate ? message : 'previous',
    } }),
    deploy: async () => { deployed = true; active = state(newDeployment, candidate); return JSON.stringify({ type: 'deploy', worker_name: WORKER, version_id: candidate }) + '\n'; },
    verifyCandidate: async () => {
      if (foreignDuring) active = state(otherDeployment, foreign);
      if (fail || foreignDuring) throw Error('catalogue probe failed');
    },
    restore: async id => { restored.push(id); active = state(rollbackDeployment, id); return { id: rollbackDeployment }; },
    verifyPrevious: async () => {},
  };
  return { hooks, status: () => ({ active, restored, deployed }) };
}

test('manifest predecessor is the live MCP v42 source, not a first-reply pin', () => {
  assert.equal(manifest.worker, WORKER);
  assert.notEqual(previous, FIRST_REPLY_VERSION);
  assert.equal(manifest.delta, 'photo-canary-owner-scope-dormant');
  assert.equal(manifest.previous_version, '54fd6efb-03bd-44ff-8966-d8f9b937e44a');
  assert.equal(manifest.previous_source, 'afa7e7b1466ccd47fc58b17834932939bae68045');
  assert.equal(DELTAS.get('photo-canary-dormant').previousMcpVersion, '8a3dfde7-7157-4762-a9e2-10b981197775');
  assert.equal(DELTAS.get('photo-canary-dormant').previousRuntime, '8f579c2f86fdaf38025d110c0c132d0759e601eb');
  // The released dormant predecessor pins stay as they were.
  assert.equal(DELTAS.get('photo-preview-dormant').previousMcpVersion, '4a8698e7-b691-426c-9ee4-48046823da19');
  assert.equal(DELTAS.get('photo-preview-dormant').previousRuntime, 'f2f12b328dd4c13f2b9c464d9302c103ceb86fbd');
  assert.equal(DELTAS.get(manifest.delta).imageMaxBytes, 1048576);
  assert.equal(DELTAS.get(manifest.delta).previousActionVersion, '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8');
  // The historical auth-only predecessor stays pinned for when it is selected.
  assert.equal(DELTAS.get('auth-lookup-status').previousMcpVersion, 'd5b9e1c2-0b0f-446c-81fe-ea4b8496cd4a');
});
test('success with manifest predecessor', async () => {
  const f = fixture();
  assert.deepEqual(await guardedRelease(f.hooks), { candidate });
  assert.deepEqual(f.status().restored, []);
});
test('failed acceptance restores only the manifest predecessor', async () => {
  const f = fixture({ fail: true });
  await assert.rejects(guardedRelease(f.hooks), /previous_version_restored/);
  assert.deepEqual(f.status().restored, [previous]);
});
test('conflict during acceptance never restores', async () => {
  const f = fixture({ foreignDuring: true });
  await assert.rejects(guardedRelease(f.hooks), /rollback_unconfirmed/);
  assert.deepEqual(f.status().restored, []);
});
test('predecessor with a different source tag refuses to deploy', async () => {
  const f = fixture({ staleTag: true });
  await assert.rejects(guardedRelease(f.hooks), /version_identity_conflict/);
  assert.equal(f.status().deployed, false);
});
test('active version other than the manifest predecessor refuses to deploy', async () => {
  const f = fixture();
  f.hooks.previousVersion = FIRST_REPLY_VERSION;
  await assert.rejects(guardedRelease(f.hooks), /deployment_conflict/);
  assert.equal(f.status().deployed, false);
});
test('malformed injected predecessor is refused before any read', async () => {
  for (const override of [{ previousVersion: 'x' }, { previousSource: 'abc' }]) {
    const f = fixture();
    f.hooks.readActive = () => assert.fail('must not read');
    await assert.rejects(guardedRelease({ ...f.hooks, ...override }), /invalid_previous_identity/);
  }
});

test('release identity must equal the reviewed manifest and message', () => {
  const env = { WORKER_NAME: WORKER, BEFORE_VERSION: previous, REVIEWED_RUNTIME: manifest.previous_source,
    APPROVED_SHA: source, GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '1', MCP_RELEASE_MESSAGE: MESSAGE_PREFIX + source + ' run 9/1' };
  assert.deepEqual(releaseIdentity(env, manifest), { previousVersion: previous, previousSource: manifest.previous_source });
  for (const change of [{ BEFORE_VERSION: FIRST_REPLY_VERSION }, { REVIEWED_RUNTIME: '2'.repeat(40) }, { WORKER_NAME: 'other' },
    { APPROVED_SHA: manifest.previous_source }, { MCP_RELEASE_MESSAGE: 'MCP first reply ' + source + ' run 9/1' }, { GITHUB_RUN_ID: 'x' }]) {
    assert.throws(() => releaseIdentity({ ...env, ...change }, manifest));
  }
});

function extractChecker(file) {
  const workflow = readFileSync(new URL('../.github/workflows/' + file, import.meta.url), 'utf8');
  const matches = [...workflow.matchAll(/^          cat > "\$RUNNER_TEMP\/check-worker\.mjs" <<'JS'\n([\s\S]*?)^          JS$/gm)];
  assert.equal(matches.length, 1);
  return matches[0][1];
}
test('legacy identity checker remains byte-identical, with exact image-only and auth-only additions', () => {
  const current = extractChecker('mcp-production-catalogue-rollout.yml');
  assert.match(current,/if \(\(after && process\.env\.CATALOGUE_DELTA==='private-image-read'\) \|\| process\.env\.CATALOGUE_DELTA==='auth-lookup-status' \|\| process\.env\.CATALOGUE_DELTA==='photo-preview-dormant'\) \{/);
  assert.match(current,/if \(after && process\.env\.CATALOGUE_DELTA==='photo-preview-dormant'\) vars\.MCP_PRIVATE_IMAGE_PREVIEW_ENABLED='false';/);
  assert.match(current,/if \(process\.env\.CATALOGUE_DELTA==='photo-canary-dormant'\) \{\n            assert\.equal\(process\.env\.IMAGE_MAX_BYTES,'1048576'\);\n            vars\.MCP_PRIVATE_IMAGE_READ_ENABLED='true';\n            vars\.MCP_PRIVATE_IMAGE_MAX_BYTES=process\.env\.IMAGE_MAX_BYTES;\n            vars\.MCP_PRIVATE_IMAGE_PREVIEW_ENABLED='false';\n          \}\n/);
  assert.match(current,/assert.equal\(active.versions\[0\].version_id,process.env.IMAGE_ACTION_VERSION\)/);
  assert.match(current,/assert.equal\(actionVersion.annotations\?\.\['workers\/message'\],'Vishar GPT Worker rollout '\+process.env.REVIEWED_RUNTIME\)/);
  const old = current.replace(/          \/\/ The image delta alone adds these two bindings;[\s\S]*?          \}\n/, '')
    // The canary delta's binding block is its own, exact addition.
    .replace(/          \/\/ photo-canary-dormant:[\s\S]*?          \}\n/, '')
    .replace(/          \/\/ photo-canary-owner-scope-dormant:[\s\S]*?          \}\n/, '')
    .replace(/          \/\/ Owner-scope dormant:[\s\S]*?(?=          console.log\('Verified)/, '')
    .replace(/          if \(process.env.CATALOGUE_DELTA==='private-image-read'\) \{[\s\S]*?          \} else \{\n            (assert.equal\(actionVersion.annotations[^\n]+\);)\n          \}/, '          $1');
  assert.equal(old, extractChecker('mcp-production-first-reply.yml'));
});
test('workflow takes predecessor only from the manifest helper', () => {
  const workflow = readFileSync(new URL('../.github/workflows/mcp-production-catalogue-rollout.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /BEFORE_VERSION:|REVIEWED_RUNTIME:/);
  assert.match(workflow, /node scripts\/mcp-catalogue-delta\.mjs --manifest-env/);
  assert.match(workflow, /group: mcp-plugin-production-activation/);
  assert.match(workflow, /environment: crm-production/);
  assert.doesNotMatch(workflow, /force=true|--force/);
});

test('readiness query requires every delta migration (review F1)', () => {
  for (const [id, delta] of DELTAS) {
    const sql = readinessSql(id);
    const versions = [...new Set(delta.requiredMigrations)];
    assert.match(sql, new RegExp('^select count\\(distinct version\\) = ' + versions.length + (id === 'private-image-read' || id === 'photo-canary-dormant' || id === 'photo-canary-owner-scope-dormant' ? ' and ' : ' as available ')));
    if (id === 'private-image-read') {
      assert.match(sql,/p.proacl::text =/);
      assert.match(sql,/not has_function_privilege\('service_role'/);
    }
    for (const v of versions) assert.ok(sql.includes("'" + v + "'"));
  }
  const workflow = readFileSync(new URL('../.github/workflows/mcp-production-catalogue-rollout.yml', import.meta.url), 'utf8');
  assert.match(workflow, /sql="\$\(node scripts\/mcp-catalogue-delta\.mjs --readiness-sql\)"/);
  assert.doesNotMatch(workflow, /wc -l\)"$/m);
});

// Run the actual production probe offline with a synthetic predecessor root.
test('probe classifies only the exact manifest predecessor catalogue as stale', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-catalogue-probe-'));
  const root = new URL('..', import.meta.url);
  const tools = new URL('workers/lib/generated/mcp-plugin-tools.js', root).href;
  const marketing = new URL('workers/lib/mcp-marketing.js', root).href;
  const server = new URL('workers/lib/mcp-plugin-server.js', root).href;
  try {
    // Synthetic previous root: candidate catalogue with one changed description.
    const prev = join(dir, 'prev');
    for (const sub of ['workers/lib/generated']) execFileSync('mkdir', ['-p', join(prev, sub)]);
    writeFileSync(join(prev, 'workers/lib/generated/mcp-plugin-tools.js'),
      `import {PLUGIN_MCP_TOOLS as T} from ${JSON.stringify(tools)};\nexport const PLUGIN_MCP_TOOLS=T.map((t,i)=>i===0?{...t,definition:{...t.definition,description:'previous'}}:t);\n`);
    writeFileSync(join(prev, 'workers/lib/mcp-marketing.js'), `export {marketingMcpTools} from ${JSON.stringify(marketing)};\n`);
    writeFileSync(join(prev, 'workers/lib/mcp-plugin-server.js'), `export {READ_TIMING_TOOL} from ${JSON.stringify(server)};\n`);
    const preload = join(dir, 'mock.mjs');
    writeFileSync(preload, `
      import assert from 'node:assert/strict';
      import {PLUGIN_MCP_TOOLS} from ${JSON.stringify(tools)};
      import {marketingMcpTools} from ${JSON.stringify(marketing)};
      import {READ_TIMING_TOOL} from ${JSON.stringify(server)};
      const mode=process.env.FIXTURE_MODE;
      const origin='https://mcp.vishartattoo.com';
      const issuer='https://vfjexhfdbrjmuxfdvbdx.supabase.co/auth/v1';
      const expected=[...PLUGIN_MCP_TOOLS.map(t=>t.definition),...marketingMcpTools({MCP_MARKETING_READS_ENABLED:'true'}).map(t=>t.definition),READ_TIMING_TOOL];
      const old=expected.map((t,i)=>i===0?{...t,description:'previous'}:t);
      globalThis.fetch=async(url,opts)=>{
        if(url===origin+'/.well-known/oauth-protected-resource')return Response.json({resource:origin+'/mcp',authorization_servers:[issuer],scopes_supported:['email']});
        if(url==='https://vfjexhfdbrjmuxfdvbdx.supabase.co/.well-known/oauth-authorization-server/auth/v1')return Response.json({issuer,code_challenge_methods_supported:['S256'],grant_types_supported:['refresh_token']});
        assert.equal(url,origin+'/mcp');
        const req=JSON.parse(opts.body);
        if(req.method==='server/discover')return Response.json({result:{supportedVersions:['2026-07-28']}});
        if(req.method==='tools/list'){
          const other=structuredClone(old); other[1].description='other';
          return Response.json({result:{tools:mode==='old'?old:mode==='other'?other:mode==='missing'?old.slice(1):expected}});
        }
        if(req.method==='tools/call')return Response.json({result:{isError:true,content:[{text:JSON.stringify({error:'authentication_required'})}],_meta:{'mcp/www_authenticate':['Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource"']}}});
        throw Error('Unexpected offline request');
      };
    `);
    const probe = fileURLToPath(new URL('probe-mcp-plugin-production.mjs', import.meta.url));
    const status = (mode, args) => {
      try {
        execFileSync(process.execPath, [probe, ...args], { timeout: 10000, stdio: 'pipe', env: { ...process.env,
          NODE_OPTIONS: '--import=' + pathToFileURL(preload).href, FIXTURE_MODE: mode,
          MCP_EXPECT_MARKETING_TOOLS: 'true', MCP_EXPECT_TIMING_TOOL: 'true' } });
        return 0;
      } catch (error) { return error.status; }
    };
    assert.equal(status('exact', ['--classify-predecessor', prev]), 0);
    assert.equal(status('old', ['--classify-predecessor', prev]), 43);
    assert.equal(status('old', []), 1);
    for (const mode of ['other', 'missing']) assert.equal(status(mode, ['--classify-predecessor', prev]), 1, mode);
    // A predecessor identical to the candidate must never be classified.
    assert.equal(status('exact', ['--classify-predecessor', fileURLToPath(root)]), 1);
    assert.equal(status('exact', ['--classify-predecessor']), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('auth-lookup-status guard preserves full catalogue and fails closed on compiled drift', () => {
  const b64 = s => Buffer.from(s, 'utf8').toString('base64');
  const oldMods = { 'index.js': b64('export const auth = () => null;') };
  const expectedMods = { 'index.js': b64('export const auth = () => { throw new Error("unavailable"); };') };
  const proof = assertAuthOnlyCompiledEquivalence(oldMods, expectedMods, { ...expectedMods });
  assert.equal(proof.expectedSha256, proof.candidateSha256);
  assert.notEqual(proof.oldSha256, proof.candidateSha256);
  assert.throws(
    () => assertAuthOnlyCompiledEquivalence(oldMods, expectedMods, { 'index.js': b64('export const auth = () => "/tmp/cand-root/secret";') }),
    /drifted outside auth-only delta/,
  );
  const rootLiteralMod = { 'index.js': b64('export const p = "/tmp/cand-root/workers/lib/mcp-plugin-server.js";') };
  assert.throws(
    () => assertAuthOnlyCompiledEquivalence(oldMods, rootLiteralMod, { ...rootLiteralMod }, { forbiddenRootLiterals: ['/tmp/cand-root'] }),
    /contains absolute root literal/,
  );
  assert.throws(
    () => assertAuthOnlyCompiledEquivalence(oldMods, expectedMods, { ...expectedMods, 'extra.js': b64('export const x = 1;') }),
    /compiled module file list differs/,
  );
  const leaky = b64(`export const r = "${FORBIDDEN_COMPILED_DRIFT[0]}";`);
  assert.throws(
    () => assertAuthOnlyCompiledEquivalence(oldMods, { 'index.js': leaky }, { 'index.js': leaky }),
    /retained unrelated drift symbol/,
  );
  const out = mkdtempSync(join(tmpdir(), 'mcp-outdir-inv-'));
  try {
    writeFileSync(join(out, 'index.js'), 'export default {};');
    writeFileSync(join(out, 'index.js.map'), '{"version":3}');
    assert.throws(() => collectCompiledModules(out), /missing expected wrangler outdir README\.md/);
    writeFileSync(join(out, 'README.md'), 'This folder contains the built output assets for the worker "vishar-mcp-production" generated at 2026-12-28T19:51:00.000Z.');
    assert.deepEqual(Object.keys(collectCompiledModules(out)), ['index.js']);
    writeFileSync(join(out, 'README.md'), 'This folder contains the built output assets for the worker "other-worker" generated at 2026-12-28T19:51:00.000Z.');
    assert.throws(() => collectCompiledModules(out), /unexpected or tampered wrangler outdir README\.md/);
    writeFileSync(join(out, 'README.md'), 'This folder contains the built output assets for the worker "vishar-mcp-production" generated at 2026-12-28T19:51:00.000Z.');
    writeFileSync(join(out, 'orphan.js.map'), '{"version":3}');
    assert.throws(() => collectCompiledModules(out), /orphan source map sidecar/);
    rmSync(join(out, 'orphan.js.map'));
    symlinkSync(join(out, 'index.js'), join(out, 'linked.js'));
    assert.throws(() => collectCompiledModules(out), /non-regular file or symlink/);
    rmSync(join(out, 'linked.js'));
    writeFileSync(join(out, 'unexpected.json'), '{}');
    assert.throws(() => collectCompiledModules(out), /unexpected output artifact/);
  } finally { rmSync(out, { recursive: true, force: true }); }
  assert.throws(() => verifyCatalogueDelta('auth-lookup-status', [{ name: 'only_one' }], [{ name: 'only_one' }]), /broad Plugin surface/);
});

test('photo-canary-dormant keeps the switch off and refuses admission without the closed gate', () => {
  const workflow = readFileSync(new URL('../.github/workflows/mcp-production-catalogue-rollout.yml', import.meta.url), 'utf8');
  assert.ok(!workflow.includes('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED'));
  assert.ok(!readFileSync(new URL('../wrangler.mcp.production.toml', import.meta.url), 'utf8').includes('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED'));
  const sql = readinessSql('photo-canary-dormant');
  assert.equal(readinessSql('photo-canary-owner-scope-dormant'),sql);
  assert.ok(!readFileSync(new URL('../wrangler.mcp.production.toml', import.meta.url), 'utf8').includes('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE'));
  const validation = readFileSync(new URL('../.github/workflows/mcp-catalogue-rollout-validation.yml', import.meta.url), 'utf8');
  assert.ok(validation.includes('verify-mcp-photo-canary-bundle.mjs "$RUNNER_TEMP/mcp-canary-previous" "$RUNNER_TEMP/mcp-previous"'));
  assert.ok(validation.includes('verify-mcp-photo-dormant-bundle.mjs "$RUNNER_TEMP/mcp-dormant-previous" "$RUNNER_TEMP/mcp-canary-previous"'));
  for (const needle of ["'20261228230000'", "state = 'CLOSED' and active_slot is null",
    'not exists (select 1 from crm_private.mcp_image_preview_canary_permit)',
    'not exists (select 1 from crm_private.mcp_image_preview_canary_event)', 'has_table_privilege']) {
    assert.ok(sql.includes(needle), needle);
  }
  const fixture = readFileSync(new URL('../supabase/tests/426_mcp_image_preview_canary_readiness.sql', import.meta.url), 'utf8');
  assert.equal(fixture.split('$predicate$')[1], '\n' + sql + '\n', 'the SQL fixture must run the actual admission query');
  const committed = readFileSync(new URL('../supabase/function-manifest.tsv', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.includes('image_preview_canary') || line.includes('image_preview_permit'))
    .map((line) => [line.slice(0, line.indexOf('(')), line.split('\t')[1]]);
  assert.equal(committed.length, 6);
  assert.deepEqual([...CANARY_FUNCTION_PINS].sort(), committed.sort());
});

test('photo-preview-dormant refuses runtime, flag, dependency and mode drift', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-photo-overlay-'));
  const overlay = DELTAS.get('photo-preview-dormant').overlay;
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    for (const [path] of overlay) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), 'reviewed ' + path);
    }
    const pins = overlay.map(([path, mode]) => [path, mode, git('hash-object', '-w', path)]);
    assertReviewedOverlay(root, pins);
    for (const path of ['workers/lib/mcp-plugin-server.js', 'wrangler.mcp.production.toml', 'package-lock.json']) {
      writeFileSync(join(root, path), 'drifted');
      assert.throws(() => assertReviewedOverlay(root, pins), /differs from the reviewed blob/);
      writeFileSync(join(root, path), 'reviewed ' + path);
    }
    chmodSync(join(root, 'workers/vishar-mcp.js'), 0o755);
    assert.throws(() => assertReviewedOverlay(root, pins), /mode differs/);
    rmSync(join(root, 'workers/vishar-mcp.js'));
    symlinkSync(join(root, 'package.json'), join(root, 'workers/vishar-mcp.js'));
    assert.throws(() => assertReviewedOverlay(root, pins), /not a regular file/);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const discover = (body) => [{ method: 'server/discover', body }];
  assert.deepEqual(withoutReviewedGuidance(discover('base' + REVIEWED_GUIDANCE_ADDITION), discover('base')), discover('base'));
  assert.throws(() => withoutReviewedGuidance(discover('base changed'), discover('base')), /exactly once/);
  assert.notDeepEqual(withoutReviewedGuidance(discover('base more' + REVIEWED_GUIDANCE_ADDITION), discover('base')), discover('base'));
  assert.match(readFileSync(new URL('../wrangler.mcp.production.toml', import.meta.url), 'utf8'),
    /^MCP_PRIVATE_IMAGE_PREVIEW_ENABLED = "false"$/m);
});
