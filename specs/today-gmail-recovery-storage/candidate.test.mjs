import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const artist = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const integration = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const value = async (sql, args) => (await db.query(sql,args)).rows[0].result;
const begin = previous => value('select crm_private.begin_today_gmail_recovery_candidate($1,$2,$3) result',
  [artist,integration,previous]);
const record = (g,kind,seq,a=artist) => value('select crm_private.record_today_gmail_evidence_candidate($1,$2,$3,$4,$5) result',
  [a,integration,g,kind,seq]);
const complete = (g,a=artist) => value('select crm_private.today_gmail_reconciled_candidate($1,$2,$3) result',
  [a,integration,g]);

try {
  await db.exec('create schema crm_private; create role anon; create role authenticated; create role service_role;');
  await db.exec(await readFile(new URL('./candidate.sql', import.meta.url),'utf8'));
  const old = await begin(null);
  assert.match(old,/^[a-f0-9-]{36}$/);
  assert.equal(await begin(null),null);
  assert.equal(await record(old,'provider_read',10),true);
  assert.equal(await record(old,'inbox_committed',11),true);
  assert.equal(await complete(old),true);
  const current = await begin(old);
  assert.notEqual(current,old);
  assert.equal(await begin(old),null);
  assert.equal(await complete(old),false);
  assert.equal(await complete(current),false);
  assert.equal(await record(old,'inbox_committed',90),false);
  assert.equal(await record(current,'inbox_committed',12),false);
  assert.equal(await record(current,'provider_read',13,other),false);
  assert.equal(await record(current,'provider_read',13),true);
  assert.equal(await complete(current),false);
  assert.equal(await record(current,'inbox_committed',13),false);
  assert.equal(await record(current,'inbox_committed',14),true);
  assert.equal(await record(current,'inbox_committed',14),false);
  assert.equal(await record(current,'provider_read',99),false);
  assert.equal(await complete(current),true);
  assert.equal(await complete(current,other),false);
  for (const role of ['anon','authenticated','service_role']) {
    for (const sig of ['begin_today_gmail_recovery_candidate(uuid,uuid,uuid)',
      'record_today_gmail_evidence_candidate(uuid,uuid,uuid,text,bigint)',
      'today_gmail_reconciled_candidate(uuid,uuid,uuid)']) {
      assert.equal(await value("select has_function_privilege($1, 'crm_private.'||$2, 'EXECUTE') result",[role,sig]),false);
    }
    for (const operation of ['SELECT','INSERT','UPDATE','DELETE'])
      assert.equal(await value("select has_table_privilege($1,'crm_private.today_gmail_recovery_candidate',$2) result",[role,operation]),false);
  }
  console.log('41 PostgreSQL fixture assertions passed.');
} finally {
  await db.close();
}
