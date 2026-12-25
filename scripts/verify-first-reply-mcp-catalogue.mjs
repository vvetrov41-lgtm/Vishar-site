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

const SCOPED_OPTIONAL_EMAIL_CONTRACTS = new Map([
  ['crm_create_manual_enquiry', {
    description: 'Email is optional when phone or instagram is supplied; do not invent placeholder emails. Omit privacy_acknowledged or set it to false by default. Set it to true only if the client already explicitly accepted the privacy notice and that acceptance is documented; never infer or invent consent and do not prompt for separate consent. Generate one UUID request_id and reuse it only for an identical retry.',
    required: ['request_id', 'client', 'enquiry'],
    clientRequired: ['full_name'],
  }],
  ['crm_create_enquiry_from_communication', {
    description: 'Uses the normal manual intake rules. Email is optional when phone, Instagram, or the linked conversation/client provides a contact route; do not invent placeholder emails. Omit privacy_acknowledged or set it to false by default. Set it to true only if the client already explicitly accepted the privacy notice and that acceptance is documented; never infer or invent consent and do not prompt for separate consent. Generate one UUID request_id and reuse it only for an identical retry.',
    required: ['conversation_id', 'request_id', 'client', 'enquiry'],
    clientRequired: ['full_name'],
  }],
]);

function matchesScopedOptionalEmailDelta(beforeTool, afterTool) {
  const contract = SCOPED_OPTIONAL_EMAIL_CONTRACTS.get(beforeTool?.name);
  if (!contract || !afterTool) return false;
  if (JSON.stringify(beforeTool) === JSON.stringify(afterTool)) return true;

  const normalize = (tool) => ({
    ...tool,
    description: undefined,
    inputSchema: tool.inputSchema ? {
      ...tool.inputSchema,
      required: undefined,
      properties: tool.inputSchema.properties ? {
        ...tool.inputSchema.properties,
        client: tool.inputSchema.properties.client ? {
          ...tool.inputSchema.properties.client,
          required: undefined,
        } : undefined,
      } : undefined,
    } : undefined,
  });

  if (JSON.stringify(normalize(beforeTool)) !== JSON.stringify(normalize(afterTool))) {
    return false;
  }
  return afterTool.description === contract.description
    && JSON.stringify(afterTool.inputSchema?.required) === JSON.stringify(contract.required)
    && JSON.stringify(afterTool.inputSchema?.properties?.client?.required) === JSON.stringify(contract.clientRequired);
}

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
  const remaining = after.filter(t => t.name !== NAME);
  assert.equal(remaining.length, before.length, 'existing tool count changed');
  for (let i = 0; i < before.length; i += 1) {
    if (SCOPED_OPTIONAL_EMAIL_CONTRACTS.has(before[i].name)) {
      assert.ok(
        matchesScopedOptionalEmailDelta(before[i], remaining[i]),
        `unapproved change to scoped intake tool ${before[i].name}`,
      );
    } else {
      assert.deepEqual(remaining[i], before[i], 'existing tool definitions/order changed');
    }
  }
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
  const manualBefore = {
    name: 'crm_create_manual_enquiry',
    description: 'old',
    inputSchema: {
      type: 'object',
      required: ['request_id', 'client', 'enquiry', 'privacy_acknowledged'],
      properties: { client: { type: 'object', required: ['full_name', 'email'] } },
    },
  };
  const manualAfter = {
    ...manualBefore,
    description: SCOPED_OPTIONAL_EMAIL_CONTRACTS.get('crm_create_manual_enquiry').description,
    inputSchema: {
      ...manualBefore.inputSchema,
      required: ['request_id', 'client', 'enquiry'],
      properties: { client: { type: 'object', required: ['full_name'] } },
    },
  };
  const commBefore = {
    name: 'crm_create_enquiry_from_communication',
    description: 'old-comm',
    inputSchema: {
      type: 'object',
      required: ['conversation_id', 'request_id', 'client', 'enquiry', 'privacy_acknowledged'],
      properties: { client: { type: 'object', required: ['full_name', 'email'] } },
    },
  };
  const commAfter = {
    ...commBefore,
    description: SCOPED_OPTIONAL_EMAIL_CONTRACTS.get('crm_create_enquiry_from_communication').description,
    inputSchema: {
      ...commBefore.inputSchema,
      required: ['conversation_id', 'request_id', 'client', 'enquiry'],
      properties: { client: { type: 'object', required: ['full_name'] } },
    },
  };
  const before = [{name: 'existing', inputSchema: {type: 'object'}}, manualBefore, commBefore];
  const added = {name: NAME, annotations: {readOnlyHint: true, destructiveHint: false}, inputSchema: INPUT};
  verifyCatalogue(before, [...before, added]);
  verifyCatalogue(before, [before[0], manualAfter, commAfter, added]);
  const invalid = [
    before,
    [added],
    [...before, added, added],
    [...before, {...added, annotations: {readOnlyHint: false, destructiveHint: false}}],
    [...before, {...added, annotations: {readOnlyHint: true, destructiveHint: true}}],
    [...before, {...added, inputSchema: {...INPUT, additionalProperties: true}}],
    [...before, {...added, inputSchema: {...INPUT, properties: {...INPUT.properties, artist_id: {type: 'string'}}}}],
    [...before, {...added, inputSchema: {...INPUT, required: []}}],
    [{name: 'existing', inputSchema: {type: 'string'}}, manualBefore, commBefore, added],
    [before[0], {...manualAfter, description: 'arbitrary unapproved description'}, commAfter, added],
    [before[0], manualAfter, {...commAfter, description: 'arbitrary unapproved description'}, added],
    [before[0], {...manualAfter, inputSchema: {...manualAfter.inputSchema, properties: {client: {type: 'object', required: []}}}}, commAfter, added],
    [...before, {...added, name: 'crm_set_enquiry_reply_outside_crm'}],
  ];
  for (const candidate of invalid) assert.throws(() => verifyCatalogue(before, candidate));
  console.log('First-reply catalogue self-test passed (13 rejected changes)');
} else {
  assert.ok(process.argv[2] && process.argv[3], 'two generated source roots required');
  const before = await load(process.argv[2]);
  const after = await load(process.argv[3]);
  verifyCatalogue(before, after);
  console.log('First-reply catalogue verified: ' + before.length + ' unchanged definitions, one scoped read-only addition, ' + after.length + ' total');
}
