// Proof for the `photo-canary-owner-scope-dormant` rollout: the candidate MCP Worker
// deployment worktree is the live predecessor with only the pinned files
// laid over it, not the advanced canonical runtime. Compiled bytes are proved
// against a second independently materialized overlay, and it behaves like the predecessor while the canary switch is
// absent. Wrangler runs are dry runs: no Cloudflare API, secrets or deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DELTAS, loadCatalogue, verifyCatalogueDelta } from './mcp-catalogue-delta.mjs';
import { runWranglerDryRun } from './verify-mcp-auth-only-bundle.mjs';
import { assertReviewedOverlay } from './verify-mcp-photo-dormant-bundle.mjs';

const DELTA = DELTAS.get('photo-canary-owner-scope-dormant');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const PACKAGE_BEFORE='1cb21b4277e7028124b2a6cb167de46379cbcab7';
const PACKAGE_AFTER='2f3d6def43cdcaa7b3df4d5547ea3a1c0cb53b29';
const LOCK='a01ee58e4fa1e998786938988dccff78d8db3fc7';
const git=(root,args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
const blob=(root,file)=>git(root,['hash-object','--no-filters',file]);
export function assertExactScriptOnlyPackage(prev,candidate){
  assert.equal(blob(prev,'package.json'),PACKAGE_BEFORE);
  assert.equal(blob(prev,'package-lock.json'),LOCK);
  const packageSha=blob(candidate,'package.json'),lockSha=blob(candidate,'package-lock.json');
  let historicalAfter;
  if(packageSha===PACKAGE_AFTER&&lockSha===LOCK){
    historicalAfter=readFileSync(join(candidate,'package.json'),'utf8');
  }else{
    // The canonical branch subsequently synced and patched a disclosed ws
    // advisory. Its exact reviewed package/lock are NOT deployed by this
    // historical overlay, which still pins the predecessor package and lock.
    // Prove the original exact script-only package at the live catalogue SHA.
    assert.equal(packageSha,'7d5e06de88f3b06de5c83b03390fdef2b3a9c641');
    assert.equal(lockSha,'3da11ad46e36735dbcfae865d2b593e8c43c7579');
    const historical='7408c9c01a64cd23b7b6c8675f9ff853dd093e8a';
    assert.equal(git(candidate,['rev-parse',historical+':package.json']),PACKAGE_AFTER);
    assert.equal(git(candidate,['rev-parse',historical+':package-lock.json']),LOCK);
    historicalAfter=execFileSync('git',['-C',candidate,'show',historical+':package.json'],{encoding:'utf8'});
  }
  const before=JSON.parse(readFileSync(join(prev,'package.json'),'utf8'));
  const after=JSON.parse(historicalAfter);
  assert.notEqual(before.scripts['test:worker'],after.scripts['test:worker']);
  delete before.scripts['test:worker'];delete after.scripts['test:worker'];
  assert.deepEqual(after,before,'only exact reviewed test:worker change is permitted');
}
export function assertOwnerScopeStage(stage,canonical,previous){
  assert.equal(realpathSync(stage),stage,'stage must be an exact real path');
  assert.ok(lstatSync(stage).isDirectory());
  assert.equal(git(stage,['rev-parse','HEAD']),DELTA.previousRuntime);
  assert.equal(git(previous,['rev-parse','HEAD']),DELTA.previousRuntime);
  assert.equal(git(stage,['rev-parse','--show-toplevel']),stage);
  assertReviewedOverlay(canonical,DELTA.overlay);
  assertReviewedOverlay(stage,DELTA.overlay);
  assertExactScriptOnlyPackage(previous,canonical);
  assert.equal(blob(stage,'package.json'),PACKAGE_BEFORE);
  assert.equal(blob(stage,'package-lock.json'),LOCK);
  const paths=new Set(DELTA.overlay.map(x=>x[0]));
  const diff=git(stage,['diff','--name-only','HEAD']).split('\n').filter(Boolean);
  const untracked=git(stage,['ls-files','--others','--exclude-standard']).split('\n').filter(Boolean);
  assert.ok([...diff,...untracked].every(x=>paths.has(x)),'stage contains changes outside exact overlay');
  assert.deepEqual(readFileSync(join(stage,'wrangler.mcp.production.toml')),readFileSync(join(previous,'wrangler.mcp.production.toml')));
}
const moduleName = (name) => name.replace(/^[0-9a-f]{40}-/, '');

// Synthetic requests against one tree's handler with no canary switch set.
async function offBehaviour(root) {
  const load = (path) => import(pathToFileURL(resolve(root, path)).href);
  const { handlePluginMcpRequest, PRIVATE_IMAGE_TOOL } = await load('workers/lib/mcp-plugin-server.js');
  const { MCP_PROTOCOL_VERSION } = await load('workers/lib/mcp-server.js');
  const id = (n) => `${n}0000000-0000-4000-8000-000000000000`;
  const supabase = 'https://exampleproject.supabase.co';
  const host = 'mcp.example.test';
  const client = 'plugin-client-1234567890';
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const token = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: `${supabase}/auth/v1`, aud: 'authenticated',
    exp: 4102444800, sub: id(1), client_id: client })}.synthetic-signature`;
  const env = { MCP_ENABLED: 'true', MCP_PLUGIN_TOOLS_ENABLED: 'true', MCP_PUBLIC_HOST: host,
    MCP_PLUGIN_OAUTH_CLIENT_ID: client, SUPABASE_URL: supabase,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_value_1234567890',
    MCP_PRIVATE_IMAGE_READ_ENABLED: 'true', MCP_PRIVATE_IMAGE_MAX_BYTES: '1048576',
    MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'false',
    GPT_ACTIONS_SERVICE: { fetch: () => { throw new Error('unexpected text bridge'); } } };
  const imagePreviewer = () => assert.fail('preview ran while switched off');
  const results = [];
  const run = async (method, params, size = 70) => {
    const fetched = [];
    const fetcher = async (url) => {
      fetched.push(url.slice(supabase.length));
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: id(1) });
      if (url.endsWith('/rest/v1/rpc/gpt_resolve_private_image')) {
        return Response.json({ bucket: 'communication-media', path: `artists/${id(4)}/messages/${id(3)}.jpg`,
          mime_type: 'image/jpeg', byte_size: size, object_id: id(5), updated_at: '2026-12-12T10:00:00Z', version: '1' });
      }
      assert.ok(!url.includes('gpt_consume'), 'consume ran while switched off');
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'content-type': 'image/jpeg' } });
    };
    const headers = new Headers({ 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      'mcp-method': method, authorization: `Bearer ${token}` });
    if (method === 'tools/call') headers.set('mcp-name', params.name);
    const body = { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: {
      'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } };
    const request = new Request(`https://${host}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) });
    const response = await handlePluginMcpRequest(request, env, fetcher, { imagePreviewer });
    results.push({ method, status: response.status, headers: [...response.headers], body: await response.text(), fetched });
  };
  const call = { name: PRIVATE_IMAGE_TOOL.name, arguments: { source: 'message', parent_id: id(2), image_id: id(3) } };
  await run('tools/list', {});
  await run('server/discover', {});
  await run('tools/call', call, 4);
  await run('tools/call', call, 2 * 1048576);
  await run('tools/call', { ...call, arguments: { ...call.arguments, representation: 'original' } });
  return results;
}

async function main() {
  const [prevArg, candArg, stageArg] = process.argv.slice(2);
  assert.ok(prevArg && candArg && stageArg, 'usage: <previous-root> <canonical-root> <create-only-stage>');
  const prevRoot = resolve(prevArg);
  const candRoot = resolve(candArg);
  assert.equal(execFileSync('git', ['-C', prevRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    DELTA.previousRuntime, 'previous-root must be the live predecessor');
  assertReviewedOverlay(candRoot, DELTA.overlay);
  for (const version of DELTA.requiredMigrations) {
    assert.ok(execFileSync('git', ['-C', candRoot, 'ls-files', `supabase/migrations/${version}_*.sql`], { encoding: 'utf8' }).trim(),
      `required migration ${version} is not in the candidate`);
  }
  const config = readFileSync(join(candRoot, 'wrangler.mcp.production.toml'), 'utf8');
  assert.equal(config, readFileSync(join(prevRoot, 'wrangler.mcp.production.toml'), 'utf8'), 'Worker configuration changed');
  assert.match(config, /^MCP_PRIVATE_IMAGE_PREVIEW_ENABLED = "false"$/m);
  assert.ok(!config.includes('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED') && !config.includes('MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE'), 'the canary switch and owner scope must be absent');
  assertExactScriptOnlyPackage(prevRoot,candRoot);
  // The canonical branch also advanced unrelated shared Worker modules. It is
  // not the deploy root. Materialize the exact live predecessor and only the
  // four approved photo blobs, as an isolated worktree held for the guard.
  const stage=resolve(stageArg);
  execFileSync('git',['-C',candRoot,'worktree','add','--detach',stage,DELTA.previousRuntime],{stdio:'inherit'});
  for(const [path,mode,hash] of DELTA.overlay){
    mkdirSync(dirname(join(stage,path)),{recursive:true});
    writeFileSync(join(stage,path),execFileSync('git',['-C',candRoot,'cat-file','blob',hash]));
    chmodSync(join(stage,path),mode==='100755'?0o755:0o644);
  }
  assertOwnerScopeStage(stage,candRoot,prevRoot);
  execFileSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:stage,stdio:'inherit'});

  const work = mkdtempSync(join(tmpdir(), 'mcp-canary-bundle-proof-'));
  try {
    // Predecessor plus the pinned files only, with its own clean install.
    const expectedRoot = join(work, 'expected');
    cpSync(prevRoot, expectedRoot, {
      recursive: true,
      filter: (src) => !/^(node_modules|\.wrangler|\.git)(\/|$)/.test(relative(prevRoot, src)),
    });
    for (const [path, mode, blob] of DELTA.overlay) {
      mkdirSync(dirname(join(expectedRoot, path)), { recursive: true });
      writeFileSync(join(expectedRoot, path), execFileSync('git', ['-C', candRoot, 'cat-file', 'blob', blob]));
      chmodSync(join(expectedRoot, path), mode === '100755' ? 0o755 : 0o644);
    }
    execFileSync('git', ['-C', expectedRoot, 'init', '-q']);
    assertReviewedOverlay(expectedRoot, DELTA.overlay);
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: expectedRoot, stdio: 'inherit' });

    const previous = runWranglerDryRun(prevRoot, join(work, 'out-previous'), 'previous');
    const expected = runWranglerDryRun(expectedRoot, join(work, 'out-expected'), 'expected');
    const candidate = runWranglerDryRun(stage, join(work, 'out-candidate'), 'candidate');
    assert.deepEqual(Object.keys(candidate), Object.keys(expected), 'compiled module list differs from the pinned files');
    for (const [name, bytes] of Object.entries(candidate)) {
      assert.equal(bytes, expected[name], `compiled module ${name} drifted outside the pinned files`);
    }
    const names = (modules) => Object.keys(modules).map(moduleName).sort();
    assert.deepEqual(names(candidate), DELTA.modules, 'module inventory differs');
    assert.deepEqual(names(candidate), names(previous), 'a module was added or removed');
    assert.deepEqual(Object.keys(previous), Object.keys(candidate), 'compiled module path inventory differs');
    for (const name of Object.keys(candidate).filter(n=>n.endsWith('.wasm'))) {
      assert.equal(candidate[name],previous[name], 'raw WASM drifted: '+name);
    }
    assert.notEqual(candidate['vishar-mcp.js'],previous['vishar-mcp.js'],'owner-scope JS change absent');

    const before = await loadCatalogue(prevRoot, { privateImage: true });
    const after = await loadCatalogue(stage, { privateImage: true });
    verifyCatalogueDelta('photo-canary-owner-scope-dormant', before, after);
    const live = await offBehaviour(prevRoot);
    assert.deepEqual(await offBehaviour(stage), live, 'behaviour differs with the canary switch absent');

    assertOwnerScopeStage(stage,candRoot,prevRoot);
    const generated='workers/lib/generated/mcp-plugin-tools.js';
    assert.equal(blob(stage,generated),blob(expectedRoot,generated),'generated tool bytes differ');
    writeFileSync(stage+'.proof.json',JSON.stringify({canonical:git(candRoot,['rev-parse','HEAD']),stage:DELTA.previousRuntime,generated:blob(stage,generated),compiled:sha256(JSON.stringify(candidate))})+'\n',{flag:'wx',mode:0o600});
    console.log(`PASS dormant photo canary bundle equivalence: ${DELTA.modules.length} module(s), candidate=${sha256(JSON.stringify(candidate))}, `
      + `${after.length} tools preserved, ${live.length} switch-off requests identical`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
