import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { projectHealth } from './health-candidate.mjs';
import { createRecoveryHandoff } from './handoff-candidate.mjs';

// Disposable database and synthetic trusted handoff only; no production adapter or live data.
test('enumeration and durable current-binding receipt are distinct', async () => {
  const db = new PGlite();
  const artist = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const integration = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const client = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.result ?? null;
  const begin = previous => value('select crm_private.begin_today_gmail_recovery_candidate($1,$2,$3) result', [artist,integration,previous]);
  const record = (g,kind,seq,w) => value('select crm_private.record_today_gmail_evidence_candidate($1,$2,$3,$4,$5,$6) result', [artist,integration,g,w,kind,seq]);
  const reply = { client_id: client, last_message_at: '2026-12-07T12:00:00Z', direction: 'inbound' };
  const newest = { ...reply, last_message_at: '2026-12-07T13:00:00Z', direction: 'outbound' };
  const attempts = [];
  let rotateBeforeFinalize;
  const finalize = async ({ scope, scanComplete, rows }) => {
    if (rotateBeforeFinalize) {
      const pending = rotateBeforeFinalize;
      rotateBeforeFinalize = null;
      await pending();
    }
    attempts.push({ scope, scanComplete, rows });
    return value('select crm_private.commit_today_gmail_snapshot_candidate($1,$2,$3,$4,$5,$6,$7::jsonb) result',
      [scope.artist,scope.integration,scope.binding,scope.window,'9007199254740993',scanComplete,JSON.stringify(rows)]);
  };
  const visibleCount = async a => Number(await value(`select count(*) result
    from crm_private.today_gmail_fixture_snapshot s
    join crm_private.today_gmail_recovery_candidate r using (artist_id,integration_id,binding_generation)
    where s.artist_id=$1 and s.integration_id=$2`, [a,integration]));
  const project = async (lifecycle = 'connected', overrides = {}) => {
    const { generation, read_seq, commit_seq } = (await db.query(`select binding_generation::text generation,
      provider_read_seq::text read_seq, inbox_commit_seq::text commit_seq
      from crm_private.today_gmail_recovery_candidate where artist_id=$1 and integration_id=$2`, [artist,integration])).rows[0];
    const proof = seq => seq === null ? undefined : { ok: true, generation, sequence: seq };
    return projectHealth({ expected: true, lifecycle, requiresInboxReconciliation: true,
      freshness: 'fresh', generation, providerRead: proof(read_seq), inboxReconciled: proof(commit_seq), ...overrides });
  };
  const verifying = { health: 'verifying', coverage: 'incomplete' };
  const actionRequired = { health: 'action_required', coverage: 'incomplete' };
  try {
    await db.exec('create schema crm_private; create role anon; create role authenticated; create role service_role;');
    await db.exec(await readFile(new URL('./candidate.sql', import.meta.url), 'utf8'));
    await db.query('insert into crm_private.today_gmail_fixture_clients values ($1,$2)', [artist,client]);
    const generation = await begin(null);
    assert.deepEqual(await project('action_required'), actionRequired);
    assert.deepEqual(await project(), verifying);
    const readCurrentScope = async () => (await db.query(
      'select artist_id artist, integration_id integration, binding_generation binding, recovery_window "window" from crm_private.today_gmail_recovery_candidate where artist_id=$1 and integration_id=$2',
      [artist,integration])).rows[0];
    const scope = await readCurrentScope();
    assert.equal(await record(generation,'provider_read','9007199254740992',scope.window), true);
    assert.deepEqual(await project(), verifying);
    assert.equal(await record(generation,'inbox_committed','9007199254740993',scope.window), false);
    const page = (cursor, listing, observations) => ({ ...scope, cursor, listing, observations, budgetExhausted: false });
    const obs = { requestedId: 'msg1', returnedId: 'msg1', readOk: true, disposition: 'included' };
    let proof = null;
    const handoff = createRecoveryHandoff({
      scope,
      readCurrentScope,
      readReconciledWindow: async () => proof,
      finalize,
    });
    assert.equal(handoff.acceptPage(page(null,{ messages: [{ id: 'msg1' }], nextPageToken: 'page-2' },[obs])).status,'more_pages');
    assert.equal((await handoff.commit()).status,'incomplete');
    assert.deepEqual(await project(), verifying);
    assert.equal(handoff.acceptPage(page('page-2',{ messages: [{ id: 'msg2' }] },[])).status,'incomplete');
    assert.equal((await handoff.commit()).status,'incomplete');
    assert.equal(attempts.length,0);
    assert.equal(await visibleCount(artist),0);
    assert.deepEqual(await project(), verifying);
    assert.equal(handoff.acceptPage(page('page-2',{ messages: [{ id: 'msg2' },{ id: 'msg3' }] },[
      { ...obs, requestedId:'msg2',returnedId:'msg2' },
      { ...obs, requestedId:'msg3',returnedId:'msg3',disposition:'verified_excluded' }])).status,'enumerated');
    assert.equal((await handoff.commit()).status,'incomplete');
    assert.equal(attempts.length,0);
    assert.deepEqual(await project(), verifying);
    // Independent synthetic resolver evidence, not a completeness flag derived
    // from enumeration. Every observation must be accounted for.
    proof = { ...scope, receipts: [{id:'msg1',disposition:'included',row:reply}] };
    assert.equal((await handoff.commit()).status,'incomplete');
    assert.equal(attempts.length,0);
    proof = { ...scope, receipts: [{id:'msg2',disposition:'included',row:newest},
      {id:'msg1',disposition:'included',row:reply}, {id:'msg3',disposition:'verified_excluded'}] };
    const rotate = window => value('select crm_private.rotate_today_gmail_window_candidate($1,$2,$3,$4) result',
      [artist,integration,generation,window]);
    // Rotate after both JS scope reads, while entering the DB finalizer.
    await db.exec('begin');
    const staleWindow = scope.window;
    rotateBeforeFinalize = async () => assert.notEqual(await rotate(staleWindow),null);
    assert.equal((await handoff.commit()).status,'rejected');
    assert.equal(await visibleCount(artist),0);
    assert.deepEqual(await project(),verifying);
    assert.equal(await record(generation,'provider_read','9007199254740992',staleWindow),false);
    assert.equal(await rotate(staleWindow),null);
    await db.exec('rollback');
    attempts.pop();
    await db.exec('begin');
    assert.equal((await handoff.commit()).status,'finalizer_accepted');
    await db.exec('rollback');
    assert.deepEqual(await project(), verifying);
    assert.equal(await visibleCount(artist),0);
    assert.equal((await handoff.commit()).status,'finalizer_accepted');
    assert.deepEqual(await project(),{ health:'connected',coverage:'fresh' });
    assert.equal(await visibleCount(artist),1);
    assert.equal(await visibleCount(other),0);
    assert.equal((await handoff.commit()).status,'rejected');
    assert.equal(await visibleCount(artist),1);
    assert.equal(attempts.length,3);
    assert.deepEqual(attempts[1],{scope,scanComplete:true,rows:[newest]});
    assert.equal(await rotate(scope.window),null);
    assert.deepEqual(await project('action_required'),actionRequired);
    assert.deepEqual(await project('connected',{ requiresInboxReconciliation:undefined }),{ health:'unknown',coverage:'incomplete' });
    const current = await begin(generation);
    assert.notEqual(current,generation);
    assert.deepEqual(await project(),verifying);
    assert.equal(await visibleCount(artist),0);
    assert.equal((await handoff.commit()).status,'incomplete');
    assert.equal(attempts.length,3);
    const before = await readCurrentScope();
    const nextWindow = await value('select crm_private.rotate_today_gmail_window_candidate($1,$2,$3,$4) result',
      [artist,integration,current,before.window]);
    assert.notEqual(nextWindow,null);
    assert.notEqual(nextWindow,before.window);
    const next = await readCurrentScope();
    assert.deepEqual(next,{...before,window:nextWindow});
    assert.equal(await record(current,'provider_read','9007199254740992',nextWindow),true);
    const empty = createRecoveryHandoff({scope:next,readCurrentScope,
      readReconciledWindow:async () => ({...next,receipts:[]}),finalize});
    assert.equal(empty.acceptPage({...next,cursor:null,listing:{messages:[]},observations:[],budgetExhausted:false}).status,'enumerated');
    assert.equal((await empty.commit()).status,'finalizer_accepted');
    assert.deepEqual(await project(),{health:'connected',coverage:'fresh'});
    assert.equal(await visibleCount(artist),0);
    assert.equal((await empty.commit()).status,'rejected');
  } finally {
    await db.close();
  }
});
