import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const artist = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const integration = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const value = async (sql, args) => (await db.query(sql,args)).rows[0].result;
const windows = new Map();
const begin = async previous => {
  const g = await value('select crm_private.begin_today_gmail_recovery_candidate($1,$2,$3) result',
    [artist,integration,previous]);
  if (g !== null) windows.set(g, await value(
    'select recovery_window result from crm_private.today_gmail_recovery_candidate where binding_generation=$1',[g]));
  return g;
};
const record = (g,kind,seq,a=artist) => value('select crm_private.record_today_gmail_evidence_candidate($1,$2,$3,$4,$5,$6) result',
  [a,integration,g,windows.get(g),kind,seq]);
const complete = (g,a=artist) => value('select crm_private.today_gmail_reconciled_candidate($1,$2,$3) result',
  [a,integration,g]);

try {
  await db.exec('create schema crm_private; create role anon; create role authenticated; create role service_role;');
  await db.exec(await readFile(new URL('./candidate.sql', import.meta.url),'utf8'));
  const finalize = (g,seq,done,rows,a=artist) => value(
    'select crm_private.commit_today_gmail_snapshot_candidate($1,$2,$3,$4,$5,$6,$7::jsonb) result',
    [a,integration,g,windows.get(g),seq,done,JSON.stringify(rows)]);
  const old = await begin(null);
  assert.match(old,/^[a-f0-9-]{36}$/);
  assert.equal(await begin(null),null);
  assert.equal(await record(old,'provider_read',10),true);
  // A provider read plus a standalone receipt is not recovery, even with
  // a valid later sequence. The attempted shortcut must not consume it.
  assert.equal(await record(old,'inbox_committed',11),false);
  assert.equal(await complete(old),false);
  assert.equal(await finalize(old,11,true,[]),true);
  assert.equal(await complete(old),true);
  const current = await begin(old);
  assert.notEqual(current,old);
  assert.equal(await begin(old),null);
  assert.equal(await complete(old),false);
  assert.equal(await complete(current),false);
  assert.equal(await record(old,'inbox_committed',90),false);
  assert.equal(await record(current,'inbox_committed',12),false);
  assert.equal(await finalize(current,12,true,[]),false);
  assert.equal(await record(current,'provider_read',13,other),false);
  assert.equal(await record(current,'provider_read',13),true);
  assert.equal(await complete(current),false);
  assert.equal(await record(current,'inbox_committed',13),false);
  assert.equal(await finalize(current,13,true,[]),false);
  assert.equal(await finalize(current,12,true,[]),false);
  assert.equal(await finalize(current,null,true,[]),false);
  assert.equal(await finalize(current,-1,true,[]),false);
  assert.equal(await record(current,'inbox_committed',14),false);
  assert.equal(await record(current,null,14),false);
  assert.equal(await complete(current),false);
  assert.equal(await finalize(current,14,true,[]),true);
  assert.equal(await finalize(current,14,true,[]),false);
  assert.equal(await record(current,'provider_read',99),false);
  assert.equal(await complete(current),true);
  assert.equal(await complete(current,other),false);
  const reply = {client_id:'dddddddd-dddd-dddd-dddd-dddddddddddd',last_message_at:'2026-12-07T12:00:00Z',direction:'inbound'};
  const second = {...reply,client_id:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'};
  const foreign = {...reply,client_id:'ffffffff-ffff-ffff-ffff-ffffffffffff'};
  await db.query('insert into crm_private.today_gmail_fixture_clients values ($1,$2),($1,$3),($4,$5)',
    [artist,reply.client_id,second.client_id,other,foreign.client_id]);
  const count = async g => Number(await value(
    'select count(*) result from crm_private.today_gmail_fixture_snapshot where artist_id=$1 and integration_id=$2 and binding_generation=$3',
    [artist,integration,g]));
  const finalBinding = await begin(current);
  assert.equal(await record(finalBinding,'provider_read',20),true);
  assert.equal(await record(finalBinding,'inbox_committed',21),false);
  assert.equal(await complete(finalBinding),false);
  assert.equal(await finalize(finalBinding,21,false,[reply]),false);
  assert.equal(await complete(finalBinding),false);
  assert.equal(await finalize(finalBinding,21,true,[reply],other),false);
  assert.equal(await finalize(current,21,true,[reply]),false);
  assert.equal(await count(finalBinding),0);
  await assert.rejects(finalize(finalBinding,21,true,[reply,foreign]));
  assert.equal(await count(finalBinding),0);
  assert.equal(await complete(finalBinding),false);
  await assert.rejects(finalize(finalBinding,21,true,[reply,{...second,direction:'invalid'}]));
  assert.equal(await count(finalBinding),0);
  assert.equal(await complete(finalBinding),false);
  await assert.rejects(finalize(finalBinding,21,true,[reply,{...reply}]));
  assert.equal(await complete(finalBinding),false);

  // Simulate a finalizer that succeeded inside a transaction which did not commit.
  await db.exec('begin');
  assert.equal(await finalize(finalBinding,21,true,[reply,second]),true);
  assert.equal(await count(finalBinding),2);
  assert.equal(await complete(finalBinding),true);
  await db.exec('rollback');
  assert.equal(await count(finalBinding),0);
  assert.equal(await complete(finalBinding),false);

  assert.equal(await finalize(finalBinding,21,true,[reply,second]),true);
  assert.equal(await count(finalBinding),2);
  assert.equal(await complete(finalBinding),true);
  assert.equal(await finalize(finalBinding,21,true,[reply,second]),false);
  assert.equal(await count(finalBinding),2);
  const emptyBinding = await begin(finalBinding);
  assert.equal(await record(emptyBinding,'provider_read',30),true);
  assert.equal(await finalize(emptyBinding,31,false,[]),false);
  assert.equal(await complete(emptyBinding),false);
  assert.equal(await complete(finalBinding),false);
  assert.equal(await finalize(emptyBinding,31,true,[]),true);
  assert.equal(await complete(emptyBinding),true);
  assert.equal(await count(emptyBinding),0);

  // Two connections of the same artist are independent recovery bindings.
  // Completing or snapshotting one must neither clear nor fence the other.
  const integA = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1';
  const integB = 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c2c2';
  const windowOf = async g => value('select recovery_window result from crm_private.today_gmail_recovery_candidate where binding_generation=$1',[g]);
  const beginFor = (i,previous) => value('select crm_private.begin_today_gmail_recovery_candidate($1,$2,$3) result',[artist,i,previous]);
  const recordFor = async (i,g,seq) => value('select crm_private.record_today_gmail_evidence_candidate($1,$2,$3,$4,$5,$6) result',
    [artist,i,g,await windowOf(g),'provider_read',seq]);
  const finalizeFor = async (i,g,seq,rows) => value('select crm_private.commit_today_gmail_snapshot_candidate($1,$2,$3,$4,$5,$6,$7::jsonb) result',
    [artist,i,g,await windowOf(g),seq,true,JSON.stringify(rows)]);
  const completeFor = (i,g) => value('select crm_private.today_gmail_reconciled_candidate($1,$2,$3) result',[artist,i,g]);
  const visibleFor = i => value('select count(*) result from crm_private.today_gmail_fixture_snapshot where artist_id=$1 and integration_id=$2',[artist,i]);
  const gA = await beginFor(integA,null);
  const gB = await beginFor(integB,null);
  assert.notEqual(gA,null);
  assert.notEqual(gB,null);
  assert.notEqual(gA,gB);
  assert.equal(await recordFor(integA,gA,40),true);
  assert.equal(await recordFor(integB,gB,41),true);
  assert.equal(await finalizeFor(integA,gA,42,[reply]),true);
  assert.equal(await completeFor(integA,gA),true);
  // A's completion does not clear B, and B's generation cannot commit or complete A.
  assert.equal(await completeFor(integB,gB),false);
  assert.equal(await finalizeFor(integB,gA,43,[reply]),false);
  assert.equal(await completeFor(integB,gA),false);
  assert.equal(await completeFor(integA,gB),false);
  assert.equal(await visibleFor(integA),1);
  assert.equal(await visibleFor(integB),0);
  // Reconnecting B starts a fresh, unrecovered binding without touching A.
  const gB2 = await beginFor(integB,gB);
  assert.notEqual(gB2,gB);
  assert.equal(await completeFor(integB,gB2),false);
  assert.equal(await completeFor(integA,gA),true);

  for (const role of ['anon','authenticated','service_role']) {
    for (const sig of ['begin_today_gmail_recovery_candidate(uuid,uuid,uuid)',
      'record_today_gmail_evidence_candidate(uuid,uuid,uuid,uuid,text,bigint)',
      'rotate_today_gmail_window_candidate(uuid,uuid,uuid,uuid)',
      'today_gmail_reconciled_candidate(uuid,uuid,uuid)',
      'commit_today_gmail_snapshot_candidate(uuid,uuid,uuid,uuid,bigint,boolean,jsonb)']) {
      assert.equal(await value("select has_function_privilege($1, 'crm_private.'||$2, 'EXECUTE') result",[role,sig]),false);
    }
    for (const table of ['today_gmail_recovery_candidate','today_gmail_fixture_snapshot','today_gmail_fixture_clients']) {
      for (const operation of ['SELECT','INSERT','UPDATE','DELETE'])
        assert.equal(await value("select has_table_privilege($1,'crm_private.'||$2,$3) result",[role,table,operation]),false);
    }
  }
  console.log('PostgreSQL recovery, atomic snapshot finalization, replay and privilege assertions passed.');
} finally {
  await db.close();
}
