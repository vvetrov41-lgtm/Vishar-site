import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Exercise the exact release readback code with a synthetic Cloudflare adapter.
// The real CLI is deliberately not imported: it requires release credentials.
const target = process.argv[2] ?? new URL('./crm-host-split.mjs', import.meta.url);
const source = readFileSync(target, 'utf8');
const start = source.indexOf('async function assertDeployed(project)');
const end = source.indexOf('async function verifyInternal(zone)', start);
assert.ok(start >= 0 && end > start);
const body = source.slice(start, end);
const commit = 'a'.repeat(40);
const validId = '11111111-aaaa-4aaa-8aaa-111111111111';
const otherId = '22222222-bbbb-4bbb-8bbb-222222222222';
const d = { id:validId,environment:'production',deployment_trigger:{metadata:{branch:'production',commit_hash:commit}},latest_stage:{name:'deploy',status:'success'} };
const p = { name:'vishar-crm-internal',production_branch:'production',canonical_deployment:d };
const envelope = result => ({success:true,result});
const mock = (values, probes = [302,302]) => {
  const calls = [];
  const api = async path => {
    calls.push(path);
    if (path.endsWith('/deployments')) return envelope([d]); // historic expected commit: always visible
    assert.match(path,/^\/accounts\/test-account\/pages\/projects\/vishar-crm-internal$/);
    assert.ok(values.length>0);
    return values.shift();
  };
  const httpStatus = async url => {calls.push(url);return {status:probes.shift()};};
  const after = Function('api','list','ACCOUNT_ID','INTERNAL_PROJECT','INTERNAL_HOST','INTERNAL_SUBDOMAIN','COMMIT','httpStatus','isAccessGated','console', body+'\nreturn afterDeployInternal;')(
    api,x=>x.result,'test-account','vishar-crm-internal','app.vishartattoo.com','vishar-crm-internal.pages.dev',commit,httpStatus,x=>x.status===302,{log(){}},
  );
  return {calls,after};
};

test('accepts verified Direct Upload project with omitted source, stable ID before/after Access', async () => {
  const m = mock([envelope({...p,latest_deployment:{...d,environment:'preview',id:otherId}}),envelope(p)]);
  await m.after(); assert.equal(m.calls.length,4); assert.equal(m.calls[0],m.calls[3]);
});
test('accepts null Direct Upload source', async () => {
  const m = mock([envelope({...p,source:null}),envelope({...p,source:null})]); await m.after();
});
for (const [name,bad] of Object.entries({
  missingCanonical:envelope({...p,canonical_deployment:undefined,latest_deployment:d}),
  gitConnector:envelope({...p,source:{type:'github'}}),
  wrongTarget:envelope({...p,name:'vishar-crm-production'}),
  previewCanonical:envelope({...p,canonical_deployment:{...d,environment:'preview'}}),
  nonServingOldSha:envelope({...p,canonical_deployment:{...d,deployment_trigger:{metadata:{branch:'production',commit_hash:'b'.repeat(40)}}}}),
  inProgress:envelope({...p,canonical_deployment:{...d,latest_stage:{name:'deploy',status:'active'}}}),
  wrongBranch:envelope({...p,canonical_deployment:{...d,deployment_trigger:{metadata:{branch:'preview',commit_hash:commit}}}}),
  emptyId:envelope({...p,canonical_deployment:{...d,id:'00000000-0000-0000-0000-000000000000'}}),
  requestRejected:{success:false,result:p},
})) test('rejects '+name+' despite historic matching deployment', async () => {
  const m = mock([bad]); await assert.rejects(m.after(), /Cannot prove/);
});
test('rejects new ID for the exact same commit while Access is checked', async () => {
  const m = mock([envelope(p),envelope({...p,canonical_deployment:{...d,id:otherId}})]);
  await assert.rejects(m.after(), /Cannot prove/);
});
test('still refuses an ungated hostname', async () => {
  const m = mock([envelope(p)],[200]); await assert.rejects(m.after(), /without Access/);
});
