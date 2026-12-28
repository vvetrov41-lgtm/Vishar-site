import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalogue, verifyPrivateImageCatalogueCandidate, verifyCatalogueDelta, DELTAS } from './mcp-catalogue-delta.mjs';
import { handlePluginMcpRequest } from '../workers/lib/mcp-plugin-server.js';
import { MCP_PROTOCOL_VERSION } from '../workers/lib/mcp-server.js';

const env = {
 MCP_ENABLED:'true', MCP_PLUGIN_TOOLS_ENABLED:'true', MCP_PUBLIC_HOST:'mcp.example.test',
 MCP_PLUGIN_OAUTH_CLIENT_ID:'plugin-client-1234567890', SUPABASE_URL:'https://exampleproject.supabase.co',
 SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic_value_1234567890',
 MCP_MARKETING_READS_ENABLED:'true', MCP_READ_TIMING_DIAGNOSTICS:'true',
 GPT_ACTIONS_SERVICE:{fetch:()=>{throw Error('unexpected service fetch');}},
};
async function discover(overrides = {}) {
 const req = new Request('https://mcp.example.test/mcp',{
  method:'POST',headers:{'content-type':'application/json','mcp-protocol-version':MCP_PROTOCOL_VERSION,'mcp-method':'tools/list'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:{'io.modelcontextprotocol/protocolVersion':MCP_PROTOCOL_VERSION,'io.modelcontextprotocol/clientCapabilities':{}}}})
 });
 const response = await handlePluginMcpRequest(req,{...env,...overrides},()=>{throw Error('unexpected upstream fetch');});
 assert.equal(response.status,200);
 return (await response.json()).result.tools;
}
const candidateFlags={MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:'1048576'};
const baseline=await loadCatalogue('.');
const actual=await discover(candidateFlags);
const names=['crm_view_original_image','crm_list_conversation_images'];

test('disabled actual runtime catalogue matches existing offline catalogue',async()=>{
 assert.deepEqual(await discover(),baseline);
 for(const flags of [
  {MCP_PRIVATE_IMAGE_READ_ENABLED:'true'},
  {...candidateFlags,MCP_PRIVATE_IMAGE_READ_ENABLED:'false'},
  {...candidateFlags,MCP_PRIVATE_IMAGE_MAX_BYTES:'0'},
  {...candidateFlags,MCP_PRIVATE_IMAGE_MAX_BYTES:'8388609'},
  {...candidateFlags,MCP_PRIVATE_IMAGE_MAX_BYTES:'1e6'},
 ]) assert.deepEqual(await discover(flags),baseline);
});
test('actual enabled discovery appends exactly the two pinned contracts',()=>{
 assert.deepEqual(verifyPrivateImageCatalogueCandidate(baseline,actual),names);
});
test('reject partial, extra, duplicate, reordered and changed existing definitions',()=>{
 for(const bad of [
  baseline,actual.slice(0,-1),[...actual,{name:'unreviewed_tool'}],
  [...actual,actual.at(-1)],[actual[1],actual[0],...actual.slice(2)],
  [...actual.slice(0,-2),actual.at(-1),actual.at(-2)],
  actual.slice(1),actual.map((t,i)=>i===0?{...t,description:'modified'}:t),
 ]) assert.throws(()=>verifyPrivateImageCatalogueCandidate(baseline,bad));
});
test('reject any expanded image arguments, changed authorization or write capability',()=>{
 for(const mutate of [
  t=>{t.inputSchema.additionalProperties=true},
  t=>{t.inputSchema.properties.storage_path={type:'string'}},
  t=>{t.inputSchema.required=[]},
  t=>{t.annotations.readOnlyHint=false},
  t=>{t.annotations.destructiveHint=true},
  t=>{t.securitySchemes=[]},
  t=>{t.securitySchemes[0].scopes.push('admin')},
  t=>{t.description+=' Invent image IDs.'},
 ]) {
  const bad=structuredClone(actual);mutate(bad.at(-2));
  assert.throws(()=>verifyPrivateImageCatalogueCandidate(baseline,bad));
 }
 const bad=structuredClone(actual);bad.at(-1).inputSchema.properties.limit.maximum=100;
 assert.throws(()=>verifyPrivateImageCatalogueCandidate(baseline,bad));
});
test('production manifest dispatcher admits only the exact reviewed additive delta and cap',()=>{
 assert.equal(DELTAS.get('private-image-read').imageMaxBytes,1048576);
 assert.deepEqual(verifyCatalogueDelta('private-image-read',baseline,actual),names);
 assert.throws(()=>verifyCatalogueDelta('private-image-read',baseline,baseline));
 assert.throws(()=>verifyCatalogueDelta('private-image-read',baseline,actual.slice(0,-1)));
 assert.throws(()=>verifyCatalogueDelta('scoped-optional-email-intake',baseline,actual));
});
