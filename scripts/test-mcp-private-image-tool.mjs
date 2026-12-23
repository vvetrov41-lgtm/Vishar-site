import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePluginMcpRequest, PRIVATE_IMAGE_TOOL, PRIVATE_CONVERSATION_IMAGES_TOOL } from '../workers/lib/mcp-plugin-server.js';
import { MCP_PROTOCOL_VERSION } from '../workers/lib/mcp-server.js';

const HOST = 'mcp.example.test';
const SUPABASE = 'https://exampleproject.supabase.co';
const KEY = 'sb_publishable_synthetic_value_1234567890';
const USER = '11111111-1111-4111-8111-111111111111';
const CLIENT = 'plugin-client-1234567890';
const PARENT = '22222222-2222-4222-8222-222222222222';
const IMAGE = '33333333-3333-4333-8333-333333333333';
const ACTOR = '44444444-4444-4444-8444-444444444444';
const OBJECT = '55555555-5555-4555-8555-555555555555';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const ARGS = { source:'message', parent_id:PARENT, image_id:IMAGE };
const locator = { bucket:'communication-media', path:`artists/${ACTOR}/messages/${IMAGE}.png`, mime_type:'image/png', byte_size:PNG.length, object_id:OBJECT, updated_at:'2026-12-12T10:00:00Z', version:'1' };
const makeToken = (override={}) => {
 const b = v => Buffer.from(JSON.stringify(v)).toString('base64url');
 return b({alg:'RS256',typ:'JWT'})+'.'+b({iss:SUPABASE+'/auth/v1',aud:'authenticated',exp:Math.floor(Date.now()/1000)+600,sub:USER,client_id:CLIENT,...override})+'.synthetic-signature';
};
const TOKEN = makeToken();
const env = (override={}) => ({
 MCP_ENABLED:'true', MCP_PLUGIN_TOOLS_ENABLED:'true', MCP_PUBLIC_HOST:HOST,
 MCP_PLUGIN_OAUTH_CLIENT_ID:CLIENT, SUPABASE_URL:SUPABASE, SUPABASE_PUBLISHABLE_KEY:KEY,
 GPT_ACTIONS_SERVICE:{fetch:()=>{throw new Error('unexpected text bridge');}},
 ...override
});
const enabled = (override={}) => env({MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:'1048576',...override});
const req = (method, params={}, token=TOKEN) => {
 const body={jsonrpc:'2.0',id:7,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':MCP_PROTOCOL_VERSION,'io.modelcontextprotocol/clientCapabilities':{}}}};
 const headers=new Headers({'content-type':'application/json','mcp-protocol-version':MCP_PROTOCOL_VERSION,'mcp-method':method});
 if(token) headers.set('authorization','Bearer '+token);
 if(method==='tools/call') headers.set('mcp-name',params.name);
 return new Request('https://'+HOST+'/mcp',{method:'POST',headers,body:JSON.stringify(body)});
};
const list = async e => (await (await handlePluginMcpRequest(req('tools/list',{},null),e,()=>{throw new Error('discovery must not fetch');})).json()).result.tools;
const call = (e,fetcher,args=ARGS,token=TOKEN)=>handlePluginMcpRequest(req('tools/call',{name:PRIVATE_IMAGE_TOOL.name,arguments:args},token),e,fetcher);
function mock({resolveStatus=200,afterStatus=200,imageStatus=200}={}){
 const calls=[];
 let resolves=0;
 const fetcher=async(url,opts)=>{
  calls.push(url);
  assert.ok(url.startsWith(SUPABASE+'/'));
  const h=new Headers(opts.headers);
  assert.equal(h.get('authorization'),'Bearer '+TOKEN);
  assert.equal(h.get('apikey'),KEY);
  assert.equal(opts.redirect,'manual');
  if(url.endsWith('/auth/v1/user'))return Response.json({id:USER});
  if(url.endsWith('/rest/v1/rpc/gpt_resolve_private_image')){
   assert.deepEqual(JSON.parse(opts.body),{p_source:'message',p_parent_id:PARENT,p_image_id:IMAGE});
   const status=++resolves===1?resolveStatus:afterStatus;
   return status===200?Response.json(locator):new Response('private path or credential',{status});
  }
  assert.equal(url,SUPABASE+'/storage/v1/object/authenticated/'+locator.bucket+'/'+locator.path);
  return new Response(PNG,{status:imageStatus,headers:{'content-type':'image/png'}});
 };
 return {calls,fetcher};
}
function errorCode(payload){assert.equal(payload.result.isError,true);return JSON.parse(payload.result.content[0].text).error;}

test('tool discovery stays unchanged unless both explicit flag and valid ceiling exist',async()=>{
 const baseline=await list(env());
 for(const invalid of [
   {MCP_PRIVATE_IMAGE_READ_ENABLED:'true'},
   {MCP_PRIVATE_IMAGE_READ_ENABLED:true,MCP_PRIVATE_IMAGE_MAX_BYTES:'1'},
   {MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:'0'},
   {MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:'8388609'},
   {MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:'1e6'},
   {MCP_PRIVATE_IMAGE_READ_ENABLED:'true',MCP_PRIVATE_IMAGE_MAX_BYTES:1048576},
 ]){
  assert.deepEqual(await list(env(invalid)),baseline);
 }
 const exposed=await list(enabled());
 assert.equal(exposed.length,baseline.length+2);
 assert.deepEqual(exposed.find(x=>x.name===PRIVATE_CONVERSATION_IMAGES_TOOL.name),PRIVATE_CONVERSATION_IMAGES_TOOL);
 assert.deepEqual(exposed.find(t=>t.name===PRIVATE_IMAGE_TOOL.name),PRIVATE_IMAGE_TOOL);
 assert.equal(PRIVATE_IMAGE_TOOL.annotations.readOnlyHint,true);
 assert.equal(PRIVATE_IMAGE_TOOL.annotations.destructiveHint,false);
 assert.equal(PRIVATE_IMAGE_TOOL.inputSchema.additionalProperties,false);
});
test('discovery explains original vs description only while enabled',async()=>{
 const discover=async e=>(await (await handlePluginMcpRequest(req('server/discover',{},null),e)).json()).result.instructions;
 const original=await discover(env());
 assert.doesNotMatch(original,/crm_view_original_image/);
 const active=await discover(enabled());
 assert.ok(active.startsWith(original+'\n'));
 assert.match(active,/supplementary, not proof/);
});
test('disabled direct call does not resolve or fetch image',async()=>{
 const m=mock();
 const response=await call(env(),m.fetcher);
 assert.equal(response.status,400);
 assert.equal((await response.json()).error.message,'Unknown tool.');
 assert.deepEqual(m.calls,[SUPABASE+'/auth/v1/user']);
});
test('native result contains exactly one original image and no path or text wrapper',async()=>{
 const m=mock();
 const response=await call(enabled(),m.fetcher);
 assert.equal(response.status,200);
 assert.match(response.headers.get('cache-control'),/no-store/);
 const raw=await response.text(), payload=JSON.parse(raw);
 assert.equal(payload.result.isError,false);
 assert.equal(payload.result.resultType,'complete');
 assert.deepEqual(payload.result.content,[{type:'image',mimeType:'image/png',data:PNG.toString('base64')}]);
 assert.equal(m.calls.length,4);
 assert.ok(!raw.includes(locator.path)&&!raw.includes(TOKEN)&&!raw.includes(OBJECT));
});
test('invalid OAuth and missing OAuth fail before resolver',async()=>{
 for(const token of [null,makeToken({client_id:'wrong-client'}),makeToken({exp:1})]){
  const m=mock();
  const p=await (await call(enabled(),m.fetcher,ARGS,token)).json();
  assert.equal(errorCode(p),'authentication_required');
  assert.equal(m.calls.length,0);
 }
});
test('argument allowlist refuses paths, URLs, unknown sources and malformed IDs',async()=>{
 for(const args of [
   {...ARGS,bucket:'crm-files'}, {...ARGS,path:'private path'}, {...ARGS,url:'https://outside.test/'},
   {...ARGS,source:'gmail'}, {...ARGS,image_id:'invalid'}, {source:'message',parent_id:PARENT},
 ]){
  const m=mock();
  const raw=await (await call(enabled(),m.fetcher,args)).text();
  assert.equal(errorCode(JSON.parse(raw)),'invalid_argument');
  assert.equal(m.calls.length,1);
  assert.ok(!raw.includes('private path')&&!raw.includes('outside.test'));
 }
});
test('denied read, denied post-read authorization and small limit never disclose details',async()=>{
 for(const settings of [{resolveStatus:403},{afterStatus:403},{imageStatus:404}]){
  const m=mock(settings);const raw=await (await call(enabled(),m.fetcher)).text();
  assert.equal(errorCode(JSON.parse(raw)),'image_unavailable');
  assert.ok(!raw.includes('private path or credential')&&!raw.includes(locator.path));
 }
 const m=mock();
 const p=await (await call(enabled({MCP_PRIVATE_IMAGE_MAX_BYTES:'1'}),m.fetcher)).json();
 assert.equal(errorCode(p),'image_too_large');
 assert.equal(m.calls.length,2);
});
test('existing global rate limit applies before any image resolver or Storage call',async()=>{
 const m=mock();
 const e=enabled({MCP_RATE_LIMIT:{limit:async()=>({success:false})}});
 const response=await call(e,m.fetcher);
 assert.equal(response.status,429);
 assert.equal(m.calls.length,1);
});


const LIST_ARGS={conversation_id:PARENT,limit:2};
const LIST_VALUE={images:[{message_id:IMAGE,created_at:'2026-12-12T10:00:00Z',availability:'stored'}],has_more:false};
const listCall=(e,fetcher,args=LIST_ARGS,token=TOKEN)=>handlePluginMcpRequest(req('tools/call',{name:PRIVATE_CONVERSATION_IMAGES_TOOL.name,arguments:args},token),e,fetcher);
function listMock(value=LIST_VALUE,status=200){
 const calls=[];
 const fetcher=async(url,opts)=>{
  calls.push(url);
  const h=new Headers(opts.headers);
  assert.equal(h.get('authorization'),'Bearer '+TOKEN);
  assert.equal(h.get('apikey'),KEY);
  assert.equal(opts.redirect,'manual');
  if(url.endsWith('/auth/v1/user'))return Response.json({id:USER});
  assert.equal(url,SUPABASE+'/rest/v1/rpc/gpt_list_conversation_images');
  assert.deepEqual(JSON.parse(opts.body),{p_conversation_id:PARENT,p_limit:2});
  return status===200?Response.json(value):new Response('private provider details',{status});
 };
 return {calls,fetcher};
}
test('conversation discovery is dormant and authenticated',async()=>{
 const m=listMock();
 const off=await listCall(env(),m.fetcher);
 assert.equal(off.status,400);
 assert.equal(m.calls.length,1);
 const noAuth=listMock();
 assert.equal(errorCode(await (await listCall(enabled(),noAuth.fetcher,LIST_ARGS,null)).json()),'authentication_required');
 assert.equal(noAuth.calls.length,0);
});
test('conversation discovery returns only bounded metadata and no Storage reads',async()=>{
 const m=listMock();
 const payload=await (await listCall(enabled(),m.fetcher)).json();
 assert.equal(payload.result.isError,false);
 assert.deepEqual(JSON.parse(payload.result.content[0].text),LIST_VALUE);
 assert.equal(m.calls.length,2);
});
test('conversation discovery refuses invalid arguments before querying',async()=>{
 for(const args of [{...LIST_ARGS,limit:21},{...LIST_ARGS,limit:0},{...LIST_ARGS,conversation_id:'invalid'},{...LIST_ARGS,path:'private path'},{...LIST_ARGS,artist_id:ACTOR}]){
  const m=listMock();
  assert.equal(errorCode(await (await listCall(enabled(),m.fetcher,args)).json()),'invalid_argument');
  assert.equal(m.calls.length,1);
 }
});
test('conversation discovery refuses malformed rows, duplicate IDs, false pagination and leaked paths',async()=>{
 for(const value of [
  {...LIST_VALUE,path:'private path'},
  {images:[{...LIST_VALUE.images[0],path:'private path'}],has_more:false},
  {images:[LIST_VALUE.images[0],LIST_VALUE.images[0]],has_more:false},
  {images:[{...LIST_VALUE.images[0],availability:'provider_url'}],has_more:false},
  {images:[{...LIST_VALUE.images[0],created_at:'not-a-date'}],has_more:false},
  {images:LIST_VALUE.images,has_more:true},
  {images:[],has_more:'false'},
 ]){
  const m=listMock(value);
  const raw=await (await listCall(enabled(),m.fetcher)).text();
  assert.equal(errorCode(JSON.parse(raw)),'image_unavailable');
  assert.ok(!raw.includes('private path'));
 }
});
test('conversation discovery hides denied upstream details and redirects',async()=>{
 for(const status of [302,401,403,404,500]){
  const m=listMock(null,status);
  const raw=await (await listCall(enabled(),m.fetcher)).text();
  assert.equal(errorCode(JSON.parse(raw)),'image_unavailable');
  assert.ok(!raw.includes('private provider details'));
 }
});
