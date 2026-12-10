// Offline release-candidate catalogue comparison. No Cloudflare API or credentials.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const NAME = 'crm_get_enquiry_reply_state';
const INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: { enquiry_id: { type: 'string', format: 'uuid' } },
  required: ['enquiry_id'],
};

export function verifyCatalogue(before, after) {
  assert.equal(new Set(before.map(t => t.name)).size, before.length, 'previous catalogue contains duplicate names');
  assert.equal(new Set(after.map(t => t.name)).size, after.length, 'candidate catalogue contains duplicate names');
  assert.ok(!before.some(t => t.name === NAME), 'first-reply tool already exists in previous catalogue');
  assert.equal(after.length, before.length + 1, 'expected exactly one addition');
  const added = after.find(t => t.name === NAME);
  assert.ok(added, 'missing first-reply tool');
  assert.equal(added.annotations.readOnlyHint, true);
  assert.equal(added.annotations.destructiveHint, false);
  assert.deepEqual(added.inputSchema, INPUT);
  assert.deepEqual(after.filter(t => t.name !== NAME), before, 'existing tool definitions/order changed');
  assert.ok(!after.some(t => t.name === 'crm_set_enquiry_reply_outside_crm'), 'unexpected attestation write');
}

async function load(root) {
  const [tools, marketing, server] = await Promise.all([
    'workers/lib/generated/mcp-plugin-tools.js',
    'workers/lib/mcp-marketing.js',
    'workers/lib/mcp-plugin-server.js',
  ].map(p => import(pathToFileURL(resolve(root, p)).href)));
  return [...tools.PLUGIN_MCP_TOOLS.map(t => t.definition),
    ...marketing.marketingMcpTools({ MCP_MARKETING_READS_ENABLED: 'true' }).map(t => t.definition),
    server.READ_TIMING_TOOL];
}

if (process.argv[2] === '--self-test') {
  const before = [{name: 'existing', inputSchema: {type: 'object'}}];
  const added = {name: NAME, annotations: {readOnlyHint: true, destructiveHint: false}, inputSchema: INPUT};
  verifyCatalogue(before, [...before, added]);
  const invalid = [
    before,
    [added],
    [...before, added, added],
    [...before, {...added, annotations: {readOnlyHint: false, destructiveHint: false}}],
    [...before, {...added, annotations: {readOnlyHint: true, destructiveHint: true}}],
    [...before, {...added, inputSchema: {...INPUT, additionalProperties: true}}],
    [...before, {...added, inputSchema: {...INPUT, properties: {...INPUT.properties, artist_id: {type: 'string'}}}}],
    [...before, {...added, inputSchema: {...INPUT, required: []}}],
    [{name: 'existing', inputSchema: {type: 'string'}}, added],
    [...before, {...added, name: 'crm_set_enquiry_reply_outside_crm'}],
  ];
  for (const candidate of invalid) assert.throws(() => verifyCatalogue(before, candidate));
  console.log('First-reply catalogue self-test passed (10 rejected changes)');
} else {
  assert.ok(process.argv[2] && process.argv[3], 'two generated source roots required');
  const before = await load(process.argv[2]);
  const after = await load(process.argv[3]);
  verifyCatalogue(before, after);
  console.log('First-reply catalogue verified: ' + before.length + ' unchanged definitions, one scoped read-only addition, ' + after.length + ' total');
}
