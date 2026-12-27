import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { PLUGIN_MCP_TOOLS } from '../workers/lib/generated/mcp-plugin-tools.js';
import { marketingMcpTools } from '../workers/lib/mcp-marketing.js';
import { READ_TIMING_TOOL, PRIVATE_IMAGE_TOOL, PRIVATE_CONVERSATION_IMAGES_TOOL } from '../workers/lib/mcp-plugin-server.js';

const origin = 'https://mcp.vishartattoo.com';
const issuer = 'https://vfjexhfdbrjmuxfdvbdx.supabase.co/auth/v1';
const version = '2026-07-28';
const meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };

async function getJson(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, `${url}: HTTP ${response.status}`);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
  return response.json();
}

async function rpc(method, params = {}, authorization) {
  return getJson(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'mcp-protocol-version': version, 'mcp-method': method,
      ...(params.name ? { 'mcp-name': params.name } : {}),
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: meta, ...params } }),
  });
}

const resource = await getJson(`${origin}/.well-known/oauth-protected-resource`);
assert.equal(resource.resource, `${origin}/mcp`);
assert.deepEqual(resource.authorization_servers, [issuer]);
assert.ok(resource.scopes_supported.includes('email'));
console.log('PASS protected resource and exact production issuer');

const authorization = await getJson('https://vfjexhfdbrjmuxfdvbdx.supabase.co/.well-known/oauth-authorization-server/auth/v1');
assert.equal(authorization.issuer, issuer);
assert.ok(authorization.code_challenge_methods_supported.includes('S256'));
assert.ok(authorization.grant_types_supported.includes('refresh_token'));
console.log(JSON.stringify({ authorizationReadiness: {
  pkceS256: true,
  dcrAdvertised: Boolean(authorization.registration_endpoint),
  cimdAdvertised: authorization.client_id_metadata_document_supported === true,
  issuerIdentification: authorization.authorization_response_iss_parameter_supported === true,
} }));

const discovery = await rpc('server/discover');
assert.ok(discovery.result.supportedVersions.includes(version));
console.log('PASS MCP server discovery');

const listing = await rpc('tools/list');
const expectedTools = PLUGIN_MCP_TOOLS.map(entry => entry.definition);
if (process.env.MCP_EXPECT_MARKETING_TOOLS === 'true') {
  expectedTools.push(...marketingMcpTools({ MCP_MARKETING_READS_ENABLED: 'true' }).map(tool => tool.definition));
}
if (process.env.MCP_EXPECT_TIMING_TOOL === 'true') expectedTools.push(READ_TIMING_TOOL);
if (process.env.MCP_EXPECT_PRIVATE_IMAGE_TOOLS === 'true') expectedTools.push(PRIVATE_IMAGE_TOOL, PRIVATE_CONVERSATION_IMAGES_TOOL);
// The first-reply release alone may classify the EXACT reviewed predecessor
// as temporarily stale. Never accept it, and never retry any other mismatch.
// Offline release admission proves that removing this one definition yields
// the complete pinned predecessor, including order and all schemas.
if (process.argv[2] === '--classify-first-reply-predecessor') {
  const name = 'crm_get_enquiry_reply_state';
  assert.equal(expectedTools.filter(tool => tool.name === name).length, 1, 'Expected exactly one first-reply definition');
  if (isDeepStrictEqual(listing.result.tools, expectedTools.filter(tool => tool.name !== name))) {
    console.error('Exact previous catalogue observed; candidate acceptance pending');
    process.exit(43);
  }
}
// The reusable catalogue rollout may likewise classify the EXACT reviewed
// predecessor catalogue, rebuilt offline from the pinned previous source root,
// as temporarily stale. Its admission proves the predecessor differs from the
// candidate (scripts/mcp-catalogue-delta.mjs), so the two cannot be confused.
if (process.argv[2] === '--classify-predecessor') {
  assert.ok(process.argv[3], 'previous source root required');
  const { loadCatalogue } = await import('./mcp-catalogue-delta.mjs');
  const previous = await loadCatalogue(process.argv[3]);
  assert.ok(!isDeepStrictEqual(previous, expectedTools), 'Predecessor must differ from the candidate catalogue');
  if (isDeepStrictEqual(listing.result.tools, previous)) {
    console.error('Exact previous catalogue observed; candidate acceptance pending');
    process.exit(43);
  }
}
assert.ok(isDeepStrictEqual(listing.result.tools, expectedTools), 'Production catalogue differs from exact expected definitions');
assert.ok(listing.result.tools.length > 100, 'production serves the broad Plugin tool surface');
console.log(`PASS all ${listing.result.tools.length} production tool definitions and schemas match source`);

const readTool = PLUGIN_MCP_TOOLS.find(entry => entry.definition.annotations?.readOnlyHint === true);
assert.ok(readTool, 'a read-only tool is required for the denied probe');
for (const [label, bearer] of [['unauthenticated', undefined], ['malformed token', 'Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']]) {
  const denied = await rpc('tools/call', { name: readTool.name, arguments: {} }, bearer);
  assert.equal(denied.result.isError, true);
  assert.equal(JSON.parse(denied.result.content[0].text).error, 'authentication_required');
  assert.ok(denied.result._meta['mcp/www_authenticate'].some(challenge => challenge.includes(`resource_metadata="${origin}/.well-known/oauth-protected-resource"`)));
  console.log(`PASS ${label} receives an MCP OAuth challenge and no CRM data`);
}

if (process.env.MCP_EXPECT_TIMING_TOOL === 'true') {
  const denied = await rpc('tools/call',{name:READ_TIMING_TOOL.name,arguments:{target:'capabilities'}});
  assert.equal(denied.result.isError,true);
  assert.equal(JSON.parse(denied.result.content[0].text).error,'authentication_required');
  console.log('PASS diagnostic tool discovery and unauthenticated denial');
}
if (process.env.MCP_EXPECT_PRIVATE_IMAGE_TOOLS === 'true') {
  const denied = await rpc('tools/call',{name:PRIVATE_IMAGE_TOOL.name,arguments:{source:'enquiry',parent_id:'00000000-0000-4000-8000-000000000001',image_id:'00000000-0000-4000-8000-000000000002'}});
  assert.equal(denied.result.isError,true);
  assert.equal(JSON.parse(denied.result.content[0].text).error,'authentication_required');
  console.log('PASS original-image unauthenticated denial');
}
console.log('Read-only bootstrap acceptance passed. Authenticated capability acceptance remains pending.');
