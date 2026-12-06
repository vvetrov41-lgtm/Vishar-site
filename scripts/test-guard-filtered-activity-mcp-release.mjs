import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidateFromReceipt, guardedRelease, PREVIOUS_VERSION, PREVIOUS_SOURCE, WORKER } from './guard-filtered-activity-mcp-release.mjs';

const candidate = '22222222-2222-4222-8222-222222222222';
const foreign = '33333333-3333-4333-8333-333333333333';
const oldDeployment = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const newDeployment = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const rollbackDeployment = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const otherDeployment = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const source = '1'.repeat(40);
const message = 'MCP filtered activity ' + source + ' run 123/1';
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
