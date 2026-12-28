// Proof for the `photo-preview-dormant` rollout: the candidate MCP Worker
// compiles to the same bytes as the live predecessor with only the reviewed
// #1776 files laid over it, and behaves like the predecessor while the preview
// flag is off. Dependencies are installed from the pinned lockfile; the Wrangler
// runs are dry runs. No Cloudflare API, secrets or deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DELTAS, loadCatalogue, verifyCatalogueDelta } from './mcp-catalogue-delta.mjs';
import { runWranglerDryRun } from './verify-mcp-auth-only-bundle.mjs';

const DELTA = DELTAS.get('photo-preview-dormant');

// The one behaviour change that the preview flag does not control, reviewed with
// #1776: server guidance allows one image metadata follow-up while image
// reading is on. It is pinned word for word; anything else must be identical.
export const REVIEWED_GUIDANCE_ADDITION = ' During a general review or summary of an enquiry, project or conversation, you may make one image metadata follow-up for the record already in view, even if the user did not ask about photos: crm_list_enquiry_files or crm_list_project_files for that record, or crm_list_conversation_images for that conversation. This is an exception to the notes on crm_list_enquiry_files, crm_get_enquiry_full and crm_get_consultation_context. Make it only when needed, do not repeat it or list several sources for the same review, and never infer IDs. Do not present details from reference analyses or other AI summaries as something you saw.';

/** The candidate's answers, with exactly the reviewed guidance sentence removed from discovery. */
export function withoutReviewedGuidance(results, live) {
  return results.map((result, index) => {
    if (result.method !== 'server/discover') return result;
    const addition = JSON.stringify(REVIEWED_GUIDANCE_ADDITION).slice(1, -1);
    assert.equal(result.body.split(addition).length, 2, 'the reviewed guidance sentence must appear exactly once');
    assert.ok(!live[index].body.includes(addition), 'the predecessor already carries the reviewed guidance');
    return { ...result, body: result.body.replace(addition, '') };
  });
}

/** Every reviewed path must be a regular file with exactly the reviewed mode and bytes. */
export function assertReviewedOverlay(root, overlay) {
  for (const [path, mode, blob] of overlay) {
    const stat = lstatSync(join(root, path));
    assert.ok(stat.isFile(), `${path} is not a regular file`);
    assert.equal(stat.mode & 0o111 ? '100755' : '100644', mode, `${path} mode differs from the reviewed one`);
    const actual = execFileSync('git', ['-C', root, 'hash-object', '--no-filters', path], { encoding: 'utf8' }).trim();
    assert.equal(actual, blob, `${path} differs from the reviewed blob`);
  }
}

// Synthetic requests against one tree's handler, preview off.
async function offBehaviour(root, extraEnv) {
  const load = (path) => import(pathToFileURL(resolve(root, path)).href);
  const { handlePluginMcpRequest, PRIVATE_IMAGE_TOOL } = await load('workers/lib/mcp-plugin-server.js');
  const { MCP_PROTOCOL_VERSION } = await load('workers/lib/mcp-server.js');
  const host = 'mcp.example.test';
  const supabase = 'https://exampleproject.supabase.co';
  const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: `${supabase}/auth/v1`, aud: 'authenticated',
    exp: 4102444800, sub: id(1), client_id: 'plugin-client-1234567890' })}.synthetic-signature`;
  const env = {
    MCP_ENABLED: 'true', MCP_PLUGIN_TOOLS_ENABLED: 'true', MCP_PUBLIC_HOST: host,
    MCP_PLUGIN_OAUTH_CLIENT_ID: 'plugin-client-1234567890', SUPABASE_URL: supabase,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_value_1234567890',
    MCP_PRIVATE_IMAGE_READ_ENABLED: 'true', MCP_PRIVATE_IMAGE_MAX_BYTES: '1048576',
    MCP_MARKETING_READS_ENABLED: 'true', MCP_READ_TIMING_DIAGNOSTICS: 'true',
    GPT_ACTIONS_SERVICE: { fetch: () => { throw new Error('unexpected text bridge'); } },
    ...extraEnv,
  };
  // A previewer that fails the run if the off path ever reaches it.
  const imagePreviewer = () => assert.fail('preview ran while switched off');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
  const results = [];
  const run = async (method, params, { bearer = token, size = png.length } = {}) => {
    const fetched = [];
    const fetcher = async (url) => {
      fetched.push(url.slice(supabase.length));
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: id(1) });
      if (url.endsWith('/rest/v1/rpc/gpt_resolve_private_image')) {
        return Response.json({ bucket: 'communication-media', path: `artists/${id(4)}/messages/${id(3)}.png`,
          mime_type: 'image/png', byte_size: size, object_id: id(5), updated_at: '2026-12-12T10:00:00Z', version: '1' });
      }
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    };
    const headers = new Headers({ 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION, 'mcp-method': method });
    if (bearer) headers.set('authorization', `Bearer ${bearer}`);
    if (method === 'tools/call') headers.set('mcp-name', params.name);
    const body = { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: {
      'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } };
    const request = new Request(`https://${host}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) });
    const response = await handlePluginMcpRequest(request, env, fetcher, { imagePreviewer });
    results.push({ method, status: response.status, headers: [...response.headers], body: await response.text(), fetched });
  };
  const call = { name: PRIVATE_IMAGE_TOOL.name, arguments: { source: 'message', parent_id: id(2), image_id: id(3) } };
  await run('tools/list', {}, { bearer: null });
  await run('server/discover', {}, { bearer: null });
  await run('tools/call', call, { bearer: null });
  await run('tools/call', call);
  await run('tools/call', call, { size: 2 * 1048576 });
  await run('tools/call', { ...call, arguments: { ...call.arguments, representation: 'original' } });
  return results;
}

async function main() {
  const [prevArg, candArg] = process.argv.slice(2);
  assert.ok(prevArg && candArg, 'usage: <previous-root> <candidate-root>');
  const prevRoot = resolve(prevArg);
  const candRoot = resolve(candArg);
  const prevHead = execFileSync('git', ['-C', prevRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(prevHead, DELTA.previousRuntime, `previous-root must be the live predecessor ${DELTA.previousRuntime}`);
  assertReviewedOverlay(candRoot, DELTA.overlay);

  const work = mkdtempSync(join(tmpdir(), 'mcp-photo-bundle-proof-'));
  try {
    // Predecessor plus the reviewed files only, with its own clean install so
    // that compiled paths match the candidate's without any rewriting.
    const expectedRoot = join(work, 'expected');
    cpSync(prevRoot, expectedRoot, {
      recursive: true,
      filter: (src) => !/^(node_modules|\.wrangler|\.git)(\/|$)/.test(relative(prevRoot, src)),
    });
    for (const [path, mode, blob] of DELTA.overlay) {
      writeFileSync(join(expectedRoot, path), execFileSync('git', ['-C', candRoot, 'cat-file', 'blob', blob]));
      chmodSync(join(expectedRoot, path), mode === '100755' ? 0o755 : 0o644);
    }
    execFileSync('git', ['-C', expectedRoot, 'init', '-q']);
    assertReviewedOverlay(expectedRoot, DELTA.overlay);
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: expectedRoot, stdio: 'inherit' });

    const previous = runWranglerDryRun(prevRoot, join(work, 'out-previous'), 'previous');
    const expected = runWranglerDryRun(expectedRoot, join(work, 'out-expected'), 'expected');
    const candidate = runWranglerDryRun(candRoot, join(work, 'out-candidate'), 'candidate');

    // Raw bytes, names included: nothing is masked.
    assert.deepEqual(Object.keys(candidate), Object.keys(expected), 'compiled module list differs from the reviewed overlay');
    for (const [name, bytes] of Object.entries(candidate)) {
      assert.equal(bytes, expected[name], `compiled module ${name} drifted outside the reviewed photo delta`);
    }
    assert.ok(!isDeepStrictEqual(previous, candidate), 'the reviewed overlay produced no compiled change');
    const added = Object.keys(candidate).filter((name) => !Object.hasOwn(previous, name));
    assert.deepEqual(Object.keys(previous).filter((name) => !Object.hasOwn(candidate, name)), [], 'a predecessor module disappeared');
    assert.deepEqual(added.map((name) => name.replace(/^[0-9a-f]{40}-/, '')).sort(),
      ['mozjpeg_dec.wasm', 'mozjpeg_enc.wasm', 'webp_dec.wasm'], 'only the three reviewed codecs may be added');

    const before = await loadCatalogue(prevRoot, { privateImage: true });
    const after = await loadCatalogue(candRoot, { privateImage: true });
    verifyCatalogueDelta('photo-preview-dormant', before, after);

    const live = await offBehaviour(prevRoot, {});
    for (const flag of [{ MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'false' }, {}]) {
      assert.deepEqual(withoutReviewedGuidance(await offBehaviour(candRoot, flag), live), live,
        'behaviour differs from the predecessor with the preview off');
    }

    const digest = createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
    console.log(`PASS dormant photo bundle equivalence: ${Object.keys(candidate).length} module(s) (${added.join(', ')} added), `
      + `candidate=${digest}, catalogue=${after.length} tools preserved, ${live.length} preview-off requests identical apart from the reviewed guidance sentence`);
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
