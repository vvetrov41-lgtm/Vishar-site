import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export function verifyCatalogue(before, after) {
  assert.equal(after.length, before.length + 1);
  const added = after.filter(t => t.name === 'crm_list_filtered_activity');
  assert.equal(added.length, 1);
  assert.equal(added[0].annotations.readOnlyHint, true);
  assert.equal(added[0].annotations.destructiveHint, false);
  assert.deepEqual(after.filter(t => t.name !== 'crm_list_filtered_activity'), before);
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
  const added = {name:'crm_list_filtered_activity',annotations:{readOnlyHint:true,destructiveHint:false}};
  verifyCatalogue(old, [...old, added]);
  for (const invalid of [
    old, [added], [...old, added, added], [...old, {...added,annotations:{readOnlyHint:false,destructiveHint:false}}],
    [...old, {...added,annotations:{readOnlyHint:true,destructiveHint:true}}],
    [{name:'existing',inputSchema:{type:'string'}},added]
  ]) assert.throws(() => verifyCatalogue(old,invalid));
  console.log('Catalogue guard self-test passed (six rejected changes)');
} else {
  assert.ok(process.argv[2] && process.argv[3], 'two generated source roots required');
  verifyCatalogue(await load(process.argv[2]),await load(process.argv[3]));
  console.log('Verified unchanged previous tool catalogue plus one read-only history tool.');
}
