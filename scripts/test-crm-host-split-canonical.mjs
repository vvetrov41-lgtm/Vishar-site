import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const mock = (values, probes = [302,302], receipt = validId) => {
  const calls = [];
  const api = async path => {
    calls.push(path);
    if (path.endsWith('/deployments')) return envelope([d]); // historic expected commit: always visible
    assert.match(path,/^\/accounts\/test-account\/pages\/projects\/vishar-crm-internal$/);
    assert.ok(values.length>0);
    return values.shift();
  };
  const httpStatus = async url => {calls.push(url);return {status:probes.shift()};};
  const after = Function('api','list','ACCOUNT_ID','INTERNAL_PROJECT','INTERNAL_HOST','INTERNAL_SUBDOMAIN','COMMIT','httpStatus','isAccessGated','console','process', body+'\nreturn afterDeployInternal;')(
    api,x=>x.result,'test-account','vishar-crm-internal','app.vishartattoo.com','vishar-crm-internal.pages.dev',commit,httpStatus,x=>x.status===302,{log(){}},{env:{INTERNAL_PAGES_EXPECTED_DEPLOYMENT_ID:receipt}},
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

test('does not accept a matching commit that was deployed under a different ID', async () => {
  const m = mock([envelope(p),envelope(p)],[302,302],otherId);
  await assert.rejects(m.after(), /Cannot prove/);
  assert.equal(m.calls.length,1);
});
for (const receipt of [null,'invalid-id','00000000-0000-0000-0000-000000000000']) {
  test('rejects unproven receipt before calling Cloudflare: '+receipt, async () => {
    const m = mock([envelope(p),envelope(p)], [302,302],receipt);
    await assert.rejects(m.after(), /Missing same-run upload receipt/);
    assert.equal(m.calls.length,0);
  });
}

const {parseInternalPagesUpload} = await import('./read-internal-pages-upload-receipt.mjs');
const receiptRows = () => [
  {type:'wrangler-session',version:1,wrangler_version:'4.153.0',command_line_args:['pages','deploy','dist','--project-name','vishar-crm-internal','--branch','production','--commit-hash',commit,'--commit-dirty=false']},
  {type:'pages-deploy',version:1,pages_project:'vishar-crm-internal',deployment_id:validId},
  {type:'pages-deploy-detailed',version:1,pages_project:'vishar-crm-internal',deployment_id:validId,environment:'production',production_branch:'production',deployment_trigger:{metadata:{commit_hash:commit}}},
];
const ndjson = rows => rows.map(row => JSON.stringify(row)).join('\n')+'\n';
test('matches short and detailed records to one exact Wrangler deployment', () => {
  assert.deepEqual(parseInternalPagesUpload(ndjson(receiptRows()),commit,0),{
    deploymentId:validId,project:'vishar-crm-internal',environment:'production',commit,
  });
});
for (const [name,alter] of Object.entries({
  extraAttempt: rows => rows.push(...receiptRows()),
  missingDetailed: rows => rows.pop(),
  wrongVersion: rows => rows[0].wrangler_version='4.171.0',
  wrongArgs: rows => rows[0].command_line_args.push('--dry-run'),
  wrongProject: rows => rows[1].pages_project='vishar-crm-production',
  wrongId: rows => rows[1].deployment_id=otherId,
  wrongEnvironment: rows => rows[2].environment='preview',
  wrongBranch: rows => rows[2].production_branch='preview',
  wrongCommit: rows => rows[2].deployment_trigger.metadata.commit_hash='b'.repeat(40),
  oversizedLine: rows => rows[2].artifact='a'.repeat(4200),
})) test('rejects receipt '+name, () => {
  const rows=receiptRows();
  alter(rows);
  assert.throws(()=>parseInternalPagesUpload(ndjson(rows),commit,0),/Invalid internal Pages upload receipt/);
});
test('rejects unknown process outcome or incomplete capture', () => {
  const txt=ndjson(receiptRows());
  assert.throws(()=>parseInternalPagesUpload(txt,commit,1),/Invalid internal Pages upload receipt/);
  assert.throws(()=>parseInternalPagesUpload(txt.slice(0,-1),commit,0),/Invalid internal Pages upload receipt/);
});

test('receipt CLI emits only the canonical ID for the exact regular file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'arm-pages-receipt-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const record = join(dir, 'receipt.ndjson');
  writeFileSync(record, ndjson(receiptRows()), {mode:0o600});
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./read-internal-pages-upload-receipt.mjs', import.meta.url)), record, commit],
    {encoding:'utf8', timeout:5000, env:{}});
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0);
  assert.equal(child.stdout, validId+'\n');
  assert.equal(child.stderr, '');
});
for (const [name, setup] of [
  ['missing file', () => {}],
  ['a symbolic link', (path, dir) => {
    const target = join(dir, 'synthetic.ndjson');
    writeFileSync(target, ndjson(receiptRows()), {mode:0o600});
    symlinkSync(target,path);
  }],
  ['an incomplete stream capture', path => writeFileSync(path, ndjson(receiptRows()).slice(0,-1), {mode:0o600})],
]) test('receipt CLI refuses '+name+' without emitting workflow output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'arm-pages-receipt-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const path = join(dir, 'receipt.ndjson');
  setup(path,dir);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./read-internal-pages-upload-receipt.mjs', import.meta.url)), path, commit],
    {encoding:'utf8',timeout:5000,env:{}});
  assert.equal(child.error, undefined);
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, 'Cannot read a verified same-run internal Pages upload receipt.\n');
});

test('operator upload rechecks the canonical branch after building and before any write', t => {
  const workflow = readFileSync(new URL('../.github/workflows/crm-host-split-operator.yml',import.meta.url),'utf8');
  const section = workflow.split('      - name: Deploy the operator build to the internal Pages project\n')[1]?.split('\n      - name: ')[0];
  assert.ok(section);
  const run = section.split('        run: |\n')[1].trimEnd().split('\n').map(line=>line.slice(10)).join('\n');
  const dir = mkdtempSync(join(tmpdir(),'arm-pages-tip-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const path of ['admin','bin','node_modules','node_modules/.bin','temp']) mkdirSync(join(dir,path));
  const writes=join(dir,'writes');
  const reads=join(dir,'reads');
  const script=(name,body)=>writeFileSync(join(dir,name),'#!/bin/bash\n'+body,{mode:0o700});
  script('bin/git','[ "$*" = "ls-remote --exit-code origin refs/heads/canonical" ] || exit 42\nprintf "%s\\n" lookup >> "$READS"\n[ "$MODE" != failed ] || exit 17\ncase "$MODE" in current|drift) printf "%s\\t%s\\n" "$TIP" refs/heads/canonical;; esac');
  script('node_modules/.bin/wrangler','printf "%s\\n" upload >> "$WRITES"');
  script('bin/node','echo 11111111-aaaa-4aaa-8aaa-111111111111');
  const environments = [
    ['push','drift','b'.repeat(40),1,1,0],
    ['push','empty','',1,1,0],
    ['push','failed','',1,1,0],
    ['push','current',commit,0,1,1],
    ['workflow_dispatch','failed','',0,0,1],
  ];
  for (const [event,mode,tip,status,lookups,uploads] of environments) {
    writeFileSync(writes,'');writeFileSync(reads,'');
    const out=spawnSync('/bin/bash',['-c',run],{cwd:join(dir,'admin'),encoding:'utf8',timeout:5000,env:{
      PATH:join(dir,'bin')+':/usr/bin:/bin',RUNNER_TEMP:join(dir,'temp'),RELEASE_SHA:commit,CANONICAL_BRANCH:'canonical',
      GITHUB_EVENT_NAME:event,INTERNAL_PAGES_PROJECT:'synthetic',WRITES:writes,READS:reads,MODE:mode,TIP:tip,
    }});
    assert.equal(out.error,undefined);
    assert.equal(out.status,status,event+' '+mode+' '+out.stderr);
    assert.equal(readFileSync(reads,'utf8'),lookups?'lookup\n':'');
    assert.equal(readFileSync(writes,'utf8'),uploads?'upload\n':'');
  }
});
