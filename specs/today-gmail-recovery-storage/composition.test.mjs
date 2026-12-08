import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { projectHealth } from './health-candidate.mjs';
import { advancePage } from './coverage.mjs';

// Disposable database and synthetic scope only; no runtime adapter or live data.
test('enumeration and durable current-binding receipt are distinct', async () => {
  const db = new PGlite();
  const artist = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const integration = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const client = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const value = async (sql, args) => (await db.query(sql, args)).rows[0].result;
  const begin = previous => value('select crm_private.begin_today_gmail_recovery_candidate($1,$2,$3) result', [artist,integration,previous]);
  const record = (g,kind,seq) => value('select crm_private.record_today_gmail_evidence_candidate($1,$2,$3,$4,$5) result', [artist,integration,g,kind,seq]);
  const reply = { client_id: client, last_message_at: '2026-12-07T12:00:00Z', direction: 'inbound' };
  const finalize = (g,done,rows) => value('select crm_private.commit_today_gmail_snapshot_candidate($1,$2,$3,$4,$5,$6::jsonb) result', [artist,integration,g,'9007199254740993',done,JSON.stringify(rows)]);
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
    assert.equal(await record(generation,'provider_read','9007199254740992'), true);
    assert.deepEqual(await project(), verifying);
    assert.equal(await record(generation,'inbox_committed','9007199254740993'), false);
    const state = { binding: generation, window: 'synthetic-window', cursor: null, seenCursors: [] };
    const page = (s, listing, observations) => ({ binding: s.binding, window: s.window, cursor: s.cursor,
      listing, observations, budgetExhausted: false });
    const obs = { requestedId: 'msg1', returnedId: 'msg1', readOk: true, disposition: 'included' };
    const first = advancePage(state, page(state,{ messages: [{ id: 'msg1' }], nextPageToken: 'page-2' },[obs]));
    assert.equal(first.status, 'more_pages');
    assert.deepEqual(await project(), verifying);
    const next = first.nextState;
    const failed = advancePage(next, page(next,{ messages: [{ id: 'msg2' }] },[]));
    assert.equal(failed.status,'incomplete');
    assert.equal(await finalize(generation,false,[reply]), false);
    assert.equal(await visibleCount(artist),0);
    assert.deepEqual(await project(), verifying);
    const last = advancePage(next, page(next,{ messages: [{ id: 'msg2' }] },[{ ...obs, requestedId:'msg2',returnedId:'msg2',disposition:'verified_excluded' }]));
    assert.deepEqual(last,{ status:'enumerated' });
    assert.deepEqual(await project(), verifying); // No commit receipt yet.
    await db.exec('begin');
    assert.equal(await finalize(generation,true,[reply]), true);
    await db.exec('rollback');
    assert.deepEqual(await project(), verifying);
    assert.equal(await visibleCount(artist),0);
    assert.equal(await finalize(generation,true,[reply]), true);
    assert.deepEqual(await project(),{ health:'connected',coverage:'fresh' });
    assert.equal(await visibleCount(artist),1);
    assert.equal(await visibleCount(other),0);
    assert.equal(await finalize(generation,true,[reply]), false);
    assert.equal(await visibleCount(artist),1);
    assert.deepEqual(await project('action_required'),actionRequired);
    assert.deepEqual(await project('connected',{ requiresInboxReconciliation:undefined }),{ health:'unknown',coverage:'incomplete' });
    const current = await begin(generation);
    assert.notEqual(current,generation);
    assert.deepEqual(await project(),verifying);
    assert.equal(await visibleCount(artist),0);
    assert.equal(await finalize(generation,true,[reply]),false);
    assert.equal(advancePage({ ...state,binding:current },page(state,{ messages: [] },[])).status,'incomplete');
  } finally {
    await db.close();
  }
});
