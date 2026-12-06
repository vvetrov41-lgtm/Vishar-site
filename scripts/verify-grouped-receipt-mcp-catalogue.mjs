import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export function verifyCatalogue(before, after) {
  assert.equal(after.length, before.length + 1);
  const added = after.filter(t => t.name === 'crm_record_grouped_session_deposit_receipt');
  assert.equal(added.length, 1);
  assert.equal(added[0].annotations.readOnlyHint, false);
  assert.equal(added[0].annotations.destructiveHint, true);
  assert.deepEqual(added[0].inputSchema.required,['request_id','allocations','amount','method']);
  assert.equal(added[0].inputSchema.additionalProperties,false);
  assert.equal(added[0].inputSchema.properties.allocations.items.additionalProperties,false);
  assert.equal(added[0].inputSchema.properties.allocations.minItems,2);
  assert.equal(added[0].inputSchema.properties.allocations.maxItems,12);
  assert.deepEqual(after.filter(t => t.name !== 'crm_record_grouped_session_deposit_receipt'), before);
}
async function load(root) {
  const modules = await Promise.all([
    'workers/lib/generated/mcp-plugin-tools.js',
    'workers/lib/mcp-marketing.js',
    'workers/lib/mcp-plugin-server.js',
  ].map(p => import(pathToFileURL(resolve(root, p)).href)));
  const [tools, marketing, server] = modules;
  return [...tools.PLUGIN_MCP_TOOLS.map(t => t.definition), ...marketing.marketingMcpTools({MCP_MARKETING_READS_ENABLED:'true'}).map(t=>t.definition),server.READ_TIMING_TOOL];
}
if (process.argv[2] === '--self-test') {
  const old = [{name:'existing',inputSchema:{type:'object'}}];
  const added = {name:'crm_record_grouped_session_deposit_receipt',annotations:{readOnlyHint:false,destructiveHint:true},inputSchema:{required:['request_id','allocations','amount','method'],additionalProperties:false,properties:{allocations:{minItems:2,maxItems:12,items:{additionalProperties:false}}}}};
  verifyCatalogue(old, [...old, added]);
  for (const invalid of [
    old, [added], [...old, added, added],
    [...old, {...added,annotations:{readOnlyHint:true,destructiveHint:true}}],
    [...old, {...added,annotations:{readOnlyHint:false,destructiveHint:false}}],
    [{name:'existing',inputSchema:{type:'string'}},added],
    [...old, {...added,inputSchema:{...added.inputSchema,additionalProperties:true}}]
  ]) assert.throws(() => verifyCatalogue(old,invalid));
  console.log('Catalogue guard self-test passed (seven rejected changes)');
} else {
  assert.ok(process.argv[2] && process.argv[3], 'two generated source roots required');
  verifyCatalogue(await load(process.argv[2]),await load(process.argv[3]));
  console.log('Verified unchanged previous tool catalogue plus one bounded consequential grouped receipt tool.');
}
