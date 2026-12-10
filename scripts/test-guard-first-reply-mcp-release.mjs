import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { candidateFromReceipt, guardedRelease, runCandidateChecker, verifyCatalogueConvergence, requireMutationBudget, remainingTimeout, RECOVERY_RESERVE_MS, CONVERGENCE_MS, PREVIOUS_VERSION, PREVIOUS_SOURCE, WORKER } from './guard-first-reply-mcp-release.mjs';

const candidate = '22222222-2222-4222-8222-222222222222';
const foreign = '33333333-3333-4333-8333-333333333333';
const oldDeployment = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const newDeployment = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const rollbackDeployment = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const otherDeployment = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const source = '1'.repeat(40);
const message = 'MCP first reply ' + source + ' run 123/1';
const state = (id, version, percentage = 100) => ({id,versions:[{version_id:version,percentage}]});
const receipt = (version_id = candidate, worker_name = WORKER) => JSON.stringify({type:'deploy',version:1,worker_name,version_id})+'\n';

function fixture({fail, during, badReceipt = false, wrongTag = false, wrongPrevious = false, rollbackFails = false, previousProbeFails = false} = {}) {
  let active = state(oldDeployment, PREVIOUS_VERSION);
  let reads = 0;
  let restores = 0;
  let verifies = 0;
  let deployed = false;
  let previousVerified = false;
  const reports = [];
  const hooks = {
    source,message,
    readActive: async () => {
      if (deployed) {
        reads++;
        if (fail === 'readback' && reads === 1) throw Error('readback unavailable');
        if (during === 'before-restore' && reads === 3) active = state(otherDeployment, foreign);
        if (during === 'after-restore' && restores) active = state(otherDeployment, foreign);
      }
      return structuredClone(active);
    },
    readVersion: async id => ({id,annotations:{
      'workers/tag':id === PREVIOUS_VERSION ? (wrongPrevious && deployed ? '0'.repeat(40) : PREVIOUS_SOURCE) : wrongTag ? '0'.repeat(40) : source,
      'workers/message':id === candidate ? message : 'previous',
    }}),
    deploy: async () => { deployed = true; active = state(newDeployment, candidate); return badReceipt ? '{}' : receipt(); },
    verifyCandidate: async () => {
      verifies++;
      if (during === 'foreign') active = state(otherDeployment, foreign);
      if (during === 'split') active = {id:otherDeployment,versions:[{version_id:candidate,percentage:90},{version_id:foreign,percentage:10}]};
      if (during === 'same-version-new-deployment') active = state(otherDeployment,candidate);
      if (fail === 'probe' || during) throw Error('catalogue probe failed');
    },
    restore: async id => {
      restores++;
      assert.equal(id, PREVIOUS_VERSION);
      if (rollbackFails) throw Error('provider refused');
      active = state(rollbackDeployment, id);
      return structuredClone(active);
    },
    verifyPrevious: async () => { previousVerified = true; if(previousProbeFails)throw Error('previous catalogue failed'); },
    report: x => reports.push(x),
  };
  return { hooks, status:()=>({active,restores,verifies,previousVerified,reports}) };
}

test('successful deploy and acceptance do not roll back',async()=>{
  const f=fixture();assert.deepEqual(await guardedRelease(f.hooks),{candidate});assert.equal(f.status().restores,0);
});
for(const fail of ['readback','probe']) test('failed '+fail+' restores only pinned previous version and verifies old catalogue',async()=>{
  const f=fixture({fail});await assert.rejects(guardedRelease(f.hooks),/previous_version_restored/);
  assert.equal(f.status().restores,1);assert.equal(f.status().active.versions[0].version_id,PREVIOUS_VERSION);assert.equal(f.status().previousVerified,true);
});
for(const during of ['foreign','split','same-version-new-deployment','before-restore']) test('changed deployment '+during+' refuses rollback',async()=>{
  const f=fixture({fail:'probe',during});await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);assert.equal(f.status().restores,0);
});
for(const config of [{wrongTag:true},{fail:'probe',wrongPrevious:true}]) test('invalid version provenance refuses rollback '+JSON.stringify(config),async()=>{
  const f=fixture(config);await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);assert.equal(f.status().restores,0);
});
test('missing receipt cannot authorize rollback',async()=>{
  const f=fixture({badReceipt:true});await assert.rejects(guardedRelease(f.hooks),/receipt_unconfirmed/);assert.equal(f.status().restores,0);
});
for(const config of [{rollbackFails:true},{previousProbeFails:true},{during:'after-restore'}]) test('unconfirmed restoration remains failed, no second mutation '+JSON.stringify(config),async()=>{
  const f=fixture({fail:'probe',...config});await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);assert.equal(f.status().restores,1);
});
test('observed foreign deployment remains terminal even if next read would show candidate',async()=>{
  const f=fixture();const read=f.hooks.readActive;let reads=0;
  f.hooks.readActive=async()=>{if(++reads===3)return state(otherDeployment,foreign);return read();};
  await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
  assert.equal(reads,3);assert.equal(f.status().restores,0);
  assert.match(f.status().reports.join(' '),/conflict observed/);
});
test('preflight detects changed deployment ID even with the same previous version',async()=>{
  const f=fixture();let reads=0;f.hooks.readActive=async()=>state(++reads===1?oldDeployment:otherDeployment,PREVIOUS_VERSION);
  f.hooks.deploy=()=>assert.fail('must not deploy');await assert.rejects(guardedRelease(f.hooks),/deployment_conflict/);
  assert.equal(f.status().restores,0);
});
test('preflight conflict prevents even attempting deployment',async()=>{
  const f=fixture();f.hooks.readActive=async()=>state(otherDeployment,foreign);
  f.hooks.deploy=()=>assert.fail('must not deploy');await assert.rejects(guardedRelease(f.hooks),/deployment_conflict/);assert.equal(f.status().restores,0);
});
test('receipt requires one deployment of exact worker and a distinct UUID',()=>{
  assert.equal(candidateFromReceipt(receipt()),candidate);
  for(const value of ['{}','{',receipt()+receipt(),receipt(PREVIOUS_VERSION),receipt('bad'),receipt(candidate,'other-worker')]) assert.throws(()=>candidateFromReceipt(value));
});

/* Exercise the exact checker materialized by the production workflow, not a
 * surrogate exit-code stub. The child has synthetic environment values only.
 * Its fetch is replaced before the checker loads; every unexpected URL fails. */
function withActualChecker(mode, fn) {
  const workflow = readFileSync(new URL('../.github/workflows/mcp-production-first-reply.yml', import.meta.url), 'utf8');
  const matches = [...workflow.matchAll(/^          cat > "\$RUNNER_TEMP\/check-worker\.mjs" <<'JS'\n([\s\S]*?)^          JS$/gm)];
  assert.equal(matches.length, 1, 'extract the actual release checker exactly once');
  const dir = mkdtempSync(join(tmpdir(), 'mcp-checker-offline-'));
  const script = join(dir, 'check-worker.mjs');
  const preload = join(dir, 'mock-fetch.mjs');
  const calls = join(dir, 'calls.jsonl');
  writeFileSync(script, matches[0][1].replace(/^          /gm, ''));
  const deployment = mode === 'foreign' ? state(otherDeployment,foreign)
    : mode === 'split' ? {id:newDeployment,versions:[{version_id:candidate,percentage:90},{version_id:foreign,percentage:10}]}
    : mode === 'new-deployment' ? state(otherDeployment,candidate)
    : state(newDeployment,candidate);
  const version = {id:candidate,annotations:{'workers/tag':mode==='wrong-tag'?'0'.repeat(40):source,'workers/message':message}};
  const prefix = 'https://api.cloudflare.com/client/v4/accounts/' + '0'.repeat(32) + '/workers/scripts/' + WORKER;
  writeFileSync(preload, `
    import assert from 'node:assert/strict';
    import {appendFileSync} from 'node:fs';
    const responses = new Map([
      [${JSON.stringify(prefix+'/settings')}, {bindings:[]}],
      [${JSON.stringify(prefix+'/deployments')}, {deployments:[${JSON.stringify(deployment)}]}],
      [${JSON.stringify(prefix+'/versions/'+candidate)}, ${JSON.stringify(version)}],
    ]);
    globalThis.fetch = async (url, options) => {
      assert.equal(options?.method ?? 'GET', 'GET');
      assert.ok(responses.has(String(url)), 'unexpected offline request');
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify(String(url))+'\\n');
      return Response.json({success:true,result:responses.get(String(url))});
    };
  `);
  const opts = {stdio:'pipe', timeout:10000, env:{
    NODE_OPTIONS:'--import='+pathToFileURL(preload).href,
    CLOUDFLARE_ACCOUNT_ID:'0'.repeat(32), CLOUDFLARE_API_TOKEN:'offline-fixture',
    WORKER_NAME:WORKER, BEFORE_VERSION:PREVIOUS_VERSION, REVIEWED_RUNTIME:PREVIOUS_SOURCE,
    APPROVED_SHA:source, MCP_RELEASE_MESSAGE:message,
  }};
  return Promise.resolve().then(()=>fn({script,opts,calls,prefix})).finally(()=>rmSync(dir,{recursive:true,force:true}));
}

for (const mode of ['foreign','split','new-deployment','wrong-tag']) {
  test('actual child '+mode+' conflict survives a return to the candidate with zero restores', async()=>{
    await withActualChecker(mode, async({script,opts,calls,prefix})=>{
      const f=fixture();const read=f.hooks.readActive;let parentReads=0;
      f.hooks.readActive=async()=>{parentReads++;return read();};
      f.hooks.verifyCandidate=(id,deploymentId)=>runCandidateChecker(script,id,deploymentId,opts);
      await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
      const observed=readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(observed.filter(url=>url===prefix+'/deployments').length,1);
      assert.match(f.status().reports.join(' '),/conflict observed/);
      assert.equal(parentReads,3,'must stop before any recovery reread');
      // The parent fixture remained on the candidate, so a generic child
      // error would have authorized restoration. Explicitly prove that state.
      assert.deepEqual(await read(),state(newDeployment,candidate));
      assert.equal(f.status().restores,0);
      assert.equal(f.status().previousVerified,false);
    });
  });
}
test('actual child ordinary binding failure still permits one verified restoration',async()=>{
  await withActualChecker('ordinary',async({script,opts,calls,prefix})=>{
    const f=fixture();
    f.hooks.verifyCandidate=(id,deploymentId)=>runCandidateChecker(script,id,deploymentId,opts);
    await assert.rejects(guardedRelease(f.hooks),/previous_version_restored/);
    assert.ok(readFileSync(calls,'utf8').includes(prefix+'/versions/'+candidate));
    assert.equal(f.status().restores,1);
    assert.deepEqual(f.status().active,state(rollbackDeployment,PREVIOUS_VERSION));
    assert.equal(f.status().previousVerified,true);
  });
});


test('exact predecessor may converge without relaxing candidate identity', async () => {
  let calls=0, checks=0, sleeps=0;
  await verifyCatalogueConvergence({
    checkIdentity: () => { checks++; },
    probe: () => { if (++calls < 3) throw Object.assign(Error('stale'), {status:43}); },
    wait: ms => { assert.equal(ms,5000); sleeps++; },
  });
  assert.deepEqual({calls,checks,sleeps},{calls:3,checks:6,sleeps:2});
});
test('exact predecessor is bounded and never accepted', async () => {
  let calls=0, sleeps=0;
  await assert.rejects(verifyCatalogueConvergence({
    checkIdentity: () => {},
    probe: () => { calls++; throw Object.assign(Error('stale'),{status:43}); },
    wait: () => { sleeps++; },
  }),/did_not_converge/);
  assert.deepEqual({calls,sleeps},{calls:6,sleeps:5});
});
for (const failure of [Object.assign(Error('other mismatch'),{status:1}), Object.assign(Error('killed'),{status:43,signal:'SIGTERM'}), Error('transport')]) {
  test('non-predecessor probe failure is never retried: '+failure.message, async () => {
    let calls=0;
    await assert.rejects(verifyCatalogueConvergence({
      checkIdentity:()=>{}, probe:()=>{calls++;throw failure;}, wait:()=>assert.fail('must not wait'),
    }), error=>error===failure);
    assert.equal(calls,1);
  });
}
test('actual child conflict during stale catalogue retry is terminal in parent', async () => {
  await withActualChecker('foreign', async({script,opts})=>{
    const f=fixture(); let checks=0, calls=0;
    f.hooks.verifyCandidate=(id,deploymentId)=>verifyCatalogueConvergence({
      checkIdentity:()=>{if(++checks===2)runCandidateChecker(script,id,deploymentId,opts);},
      probe:()=>{calls++;throw Object.assign(Error('stale'),{status:43});},
      wait:()=>assert.fail('must not wait after conflict'),
    });
    await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
    assert.equal(calls,1); assert.equal(f.status().restores,0);
    assert.match(f.status().reports.join(' '),/conflict observed/);
  });
});


// Run the actual production probe in a child, with only offline fetch replies.
// Its dedicated status must mean exact prior definitions, not just a missing name.
test('actual production probe distinguishes exact predecessor from other catalogue failures', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir=mkdtempSync(join(tmpdir(),'mcp-probe-offline-'));
  const preload=join(dir,'mock.mjs');
  const probe=new URL('./probe-mcp-plugin-production.mjs',import.meta.url);
  const tools=new URL('../workers/lib/generated/mcp-plugin-tools.js',import.meta.url).href;
  const marketing=new URL('../workers/lib/mcp-marketing.js',import.meta.url).href;
  const server=new URL('../workers/lib/mcp-plugin-server.js',import.meta.url).href;
  try {
    writeFileSync(preload, `
      import assert from 'node:assert/strict';
      import {PLUGIN_MCP_TOOLS} from ${JSON.stringify(tools)};
      import {marketingMcpTools} from ${JSON.stringify(marketing)};
      import {READ_TIMING_TOOL} from ${JSON.stringify(server)};
      const mode=process.env.FIXTURE_MODE;
      const origin='https://mcp.vishartattoo.com';
      const issuer='https://vfjexhfdbrjmuxfdvbdx.supabase.co/auth/v1';
      const expected=[...PLUGIN_MCP_TOOLS.map(t=>t.definition),...marketingMcpTools({MCP_MARKETING_READS_ENABLED:'true'}).map(t=>t.definition),READ_TIMING_TOOL];
      const old=expected.filter(t=>t.name!=='crm_get_enquiry_reply_state');
      assert.equal(old.length,expected.length-1);
      globalThis.fetch=async(url,opts)=>{
        if(url===origin+'/.well-known/oauth-protected-resource')return Response.json({resource:origin+'/mcp',authorization_servers:[issuer],scopes_supported:['email']});
        if(url==='https://vfjexhfdbrjmuxfdvbdx.supabase.co/.well-known/oauth-authorization-server/auth/v1')return Response.json({issuer,code_challenge_methods_supported:['S256'],grant_types_supported:['refresh_token']});
        assert.equal(url,origin+'/mcp');
        const req=JSON.parse(opts.body);
        if(req.method==='server/discover')return Response.json({result:{supportedVersions:['2026-07-28']}});
        if(req.method==='tools/list'){
          const changed=structuredClone(old); changed[0].title+=' altered';
          return Response.json({result:{tools:mode==='old'?old:mode==='changed'?changed:mode==='missing'?old.slice(1):mode==='reordered'?[...old].reverse():expected}});
        }
        if(req.method==='tools/call')return Response.json({result:{isError:true,content:[{text:JSON.stringify({error:'authentication_required'})}],_meta:{'mcp/www_authenticate':['Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource"']}}});
        throw Error('Unexpected offline request');
      };
    `);
    function status(mode,classified=true){
      try {
        execFileSync(process.execPath,[new URL(probe).pathname,...(classified?['--classify-first-reply-predecessor']:[])],{
          timeout:10000,stdio:'pipe',env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href,
            FIXTURE_MODE:mode,MCP_EXPECT_MARKETING_TOOLS:'true',MCP_EXPECT_TIMING_TOOL:'true'},
        });
        return 0;
      } catch(error) {return error.status;}
    }
    assert.equal(status('exact'),0);
    assert.equal(status('old'),43);
    assert.equal(status('old',false),1);
    for(const mode of ['changed','missing','reordered'])assert.equal(status(mode),1,mode);
  } finally {rmSync(dir,{recursive:true,force:true});}
});


test('insufficient job budget refuses mutation after preflight', async()=>{
  const f=fixture();
  f.hooks.beforeMutation=()=>requireMutationBudget(749999,()=>0);
  f.hooks.deploy=()=>assert.fail('must not deploy');
  await assert.rejects(guardedRelease(f.hooks),/insufficient_release_recovery_budget/);
  assert.equal(f.status().restores,0);
});
test('slow predecessor stops inside shared acceptance deadline and preserves recovery time',async()=>{
  const f=fixture();let clock=0, probes=0, recovery=false;
  const releaseDeadline=CONVERGENCE_MS+RECOVERY_RESERVE_MS;
  f.hooks.beginRecovery=()=>{recovery=true;assert.ok(releaseDeadline-clock>=RECOVERY_RESERVE_MS);};
  f.hooks.verifyCandidate=()=>verifyCatalogueConvergence({
    now:()=>clock, deadline:CONVERGENCE_MS,
    checkIdentity:limit=>{assert.ok(limit<=60000);clock+=Math.min(55000,limit);},
    probe:limit=>{probes++;clock+=Math.min(55000,limit);throw Object.assign(Error('old'),{status:43});},
    wait:ms=>{clock+=ms;},
  });
  await assert.rejects(guardedRelease(f.hooks),/previous_version_restored/);
  assert.equal(probes,1);assert.equal(recovery,true);assert.equal(f.status().restores,1);
  assert.ok(clock<=CONVERGENCE_MS);
});
test('shared timeout reserves time for subsequent identity read',()=>{
  assert.equal(remainingTimeout(100000,()=>70000,60000,15000),15000);
  assert.throws(()=>remainingTimeout(100000,()=>85000,60000,15000),/deadline_exhausted/);
});
test('incomplete actual identity subprocess remains terminal',async()=>{
  await withActualChecker('foreign',async({script,opts})=>{
    const f=fixture();
    f.hooks.verifyCandidate=(id,deploymentId)=>verifyCatalogueConvergence({
      checkIdentity:()=>runCandidateChecker(script,id,deploymentId,{...opts,timeout:1}),
      probe:()=>assert.fail('incomplete identity cannot probe'),
    });
    await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
    assert.equal(f.status().restores,0);
  });
});


// Production audit 47705805600: POST /deployments succeeded but the response
// contained only {"id": "..."}; GET /deployments supplies the actual versions.
test('actual Cloudflare ID-only restore receipt requires matching live version and acceptance',async()=>{
  const f=fixture({fail:'probe'}), restore=f.hooks.restore;
  f.hooks.restore=async id=>({id:(await restore(id)).id});
  await assert.rejects(guardedRelease(f.hooks),/previous_version_restored/);
  assert.equal(f.status().restores,1);
  assert.equal(f.status().previousVerified,true);
  assert.deepEqual(f.status().active,state(rollbackDeployment,PREVIOUS_VERSION));
});
for(const receipt of [{},{id:'not-a-uuid'},{id:otherDeployment},{id:rollbackDeployment,versions:[{version_id:foreign,percentage:100}]}]){
  test('restore receipt cannot authorize incorrect readback '+JSON.stringify(receipt),async()=>{
    const f=fixture({fail:'probe'}),restore=f.hooks.restore;
    f.hooks.restore=async id=>{await restore(id);return receipt;};
    await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
    assert.equal(f.status().restores,1);
    assert.equal(f.status().previousVerified,false);
  });
}
test('ID-only receipt cannot authorize acceptance when active deployment changes',async()=>{
  const f=fixture({fail:'probe',during:'after-restore'}),restore=f.hooks.restore;
  f.hooks.restore=async id=>({id:(await restore(id)).id});
  await assert.rejects(guardedRelease(f.hooks),/rollback_unconfirmed/);
  assert.equal(f.status().restores,1);
  assert.equal(f.status().previousVerified,false);
});
