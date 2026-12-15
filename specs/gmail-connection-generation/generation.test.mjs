// Offline PGlite proof for the real migration file. The stubs below mirror only
// the columns and helpers that migration and trigger read; no production data,
// no live provider, no service role.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = new URL('../../supabase/migrations/20261216090000_gmail_connection_generation.sql', import.meta.url);
const ARTIST = 'a0000000-0000-4000-8000-000000000001';
const OTHER = 'a0000000-0000-4000-8000-000000000002';
const C1 = 'c0000000-0000-4000-8000-000000000001';
const C2 = 'c0000000-0000-4000-8000-000000000002';
const I1 = '10000000-0000-4000-8000-000000000001';
const I2 = '10000000-0000-4000-8000-000000000002';
const REVOKED = { disabled_reason: 'gmail_refresh_token_revoked' };

const db = new PGlite();
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const val = async (sql, args = []) => (await q(sql, args))[0]?.result ?? null;

async function stubSchema() {
  await db.exec(`
    create schema crm_private;
    create role anon; create role authenticated; create role service_role;
    create type public.artist_integration_type as enum ('email','calendar','telegram','whatsapp','instagram','gpt','payments');
    create type public.integration_error_category as enum ('none','not_connected','credential_expired','credential_rejected','permission_revoked','destination_unavailable','rate_limited','provider_unavailable','configuration_invalid','unknown');
    create table public.artists (id uuid primary key);
    create table public.clients (id uuid primary key);
    create table public.artist_integrations (
      id uuid primary key default gen_random_uuid(),
      artist_id uuid not null references public.artists(id),
      integration_type public.artist_integration_type not null,
      provider text not null,
      integration_key text not null,
      external_account_label text,
      configuration jsonb not null default '{}'::jsonb,
      is_enabled boolean not null default false,
      connected_at timestamptz,
      last_success_at timestamptz,
      last_error_at timestamptz,
      last_error_category public.integration_error_category not null default 'none',
      updated_at timestamptz not null default now(),
      unique (artist_id, integration_type, integration_key)
    );
    create table public.notifications (
      id uuid primary key default gen_random_uuid(),
      recipient_profile_id uuid, artist_id uuid, notification_type text, title text, body text,
      entity_type text, entity_id uuid, priority text, status text,
      dedupe_key text unique, scheduled_at timestamptz, delivered_at timestamptz
    );
    create table public.gmail_client_metadata_snapshots (
      artist_id uuid not null references public.artists(id),
      client_id uuid not null references public.clients(id),
      subject text not null default '',
      last_message_at timestamptz,
      direction text not null check (direction in ('inbound','outbound')),
      refreshed_at timestamptz not null default now(),
      primary key (artist_id, client_id)
    );
    create function crm_private.is_service_backend() returns boolean language sql stable
      as $$ select coalesce(current_setting('app.service', true), 'off') = 'on' $$;
    create function crm_private.artist_notification_recipients(p uuid) returns table (profile_id uuid)
      language sql as $$ select '90000000-0000-4000-8000-000000000001'::uuid where p is not null $$;
    create function crm_private.profile_language(p uuid) returns text language sql as $$ select 'en'::text $$;
  `);
  await db.exec(`insert into public.artists values ('${ARTIST}'),('${OTHER}'); insert into public.clients values ('${C1}'),('${C2}');`);
  await db.exec(await readFile(MIGRATION, 'utf8'));
}

const state = async (id) => (await q(
  'select is_enabled, last_error_category::text category, last_error_at, last_success_at from public.artist_integrations where id=$1', [id]))[0];
const gen = async (id) => val('select generation::text result from crm_private.gmail_connection_generation where integration_id=$1', [id]);
const begin = (artist, key) => q('select * from public.service_begin_gmail_scan($1,$2)', [artist, key]);
const commit = (artist, key, generation, complete, rows) => val(
  'select public.service_commit_gmail_inbox_reconciliation($1,$2,$3,$4,$5::jsonb) result',
  [artist, key, generation, complete, JSON.stringify(rows)]);
const snapshotCount = async (artist) => Number(await val(
  'select count(*) result from public.gmail_client_metadata_snapshots where artist_id=$1', [artist]));
const receipts = async (id) => Number(await val(
  'select count(*) result from crm_private.gmail_reconciliation_receipts where integration_id=$1', [id]));
const rowsFor = (...clients) => clients.map((client_id, i) => ({
  client_id, subject: `s${i}`, last_message_at: '2026-12-10T10:00:00Z', direction: 'inbound' }));
const revokedNotices = async (id) => Number(await val(
  "select count(*) result from public.notifications where entity_id=$1 and notification_type='system.google_reconnect_required' and status='dismissed'", [id]));
const openNotices = async (id) => Number(await val(
  "select count(*) result from public.notifications where entity_id=$1 and notification_type='system.google_reconnect_required' and status<>'dismissed'", [id]));

try {
  await stubSchema();
  await db.exec('set app.service = on');
  // Two Gmail connections for the same artist, both healthy and enabled.
  await db.exec(`insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, external_account_label, is_enabled, connected_at)
    values ('${I1}','${ARTIST}','email','google','key-1','studio@example.test',true,now()),
           ('${I2}','${ARTIST}','email','google','key-2','second@example.test',true,now())`);

  // Regression 1: first scan gets a server generation; it is stable across reads.
  const [g0] = await begin(ARTIST, 'key-1');
  assert.equal(g0.binding_generation, await gen(I1));
  assert.deepEqual(await begin(ARTIST, 'key-1'), [g0]);

  // Regression 2: revocation rotates the generation and records permission_revoked.
  await db.exec(`update public.artist_integrations set is_enabled=false, configuration='${JSON.stringify(REVOKED)}'::jsonb where id='${I1}'`);
  const revokedGen = await gen(I1);
  assert.notEqual(revokedGen, g0.binding_generation);
  assert.equal((await state(I1)).category, 'permission_revoked');
  assert.equal(await openNotices(I1), 1);
  assert.deepEqual(await begin(ARTIST, 'key-1'), []);

  // Regression 3: reconnect (OAuth) rotates again, dismisses the notice but is not recovery.
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I1}'`);
  const [g2] = await begin(ARTIST, 'key-1');
  assert.notEqual(g2.binding_generation, revokedGen);
  assert.equal((await state(I1)).category, 'permission_revoked', 'reconnect must not clear health');
  assert.equal(await revokedNotices(I1), 1, 'reconnect dismisses the existing notice');
  assert.equal(await openNotices(I1), 0);

  // Regression 4: a commit with the old generation is refused and writes nothing.
  assert.equal(await commit(ARTIST, 'key-1', g0.binding_generation, true, rowsFor(C1)), false);
  assert.equal(await commit(ARTIST, 'key-1', revokedGen, true, rowsFor(C1)), false);
  assert.equal(await snapshotCount(ARTIST), 0);
  assert.equal(await receipts(I1), 0);

  // Regression 5: a partial or failed scan never recovers, even for the current generation.
  assert.equal(await commit(ARTIST, 'key-1', g2.binding_generation, false, rowsFor(C1)), false);
  assert.equal(await commit(ARTIST, 'key-1', g2.binding_generation, null, rowsFor(C1)), false);
  assert.equal(await snapshotCount(ARTIST), 0);
  assert.equal((await state(I1)).category, 'permission_revoked');
  assert.equal(await receipts(I1), 0);

  // Regression 6: a fresh snapshot of the other connection is not this connection's reconciliation.
  assert.equal(await commit(ARTIST, 'key-2', g2.binding_generation, true, rowsFor(C1)), false);
  assert.equal((await state(I2)).category, 'none');

  // Regression 7: zero results after a complete read is a real reconciliation.
  assert.equal(await commit(ARTIST, 'key-1', g2.binding_generation, true, []), true);
  assert.equal((await state(I1)).category, 'none');
  assert.notEqual((await state(I1)).last_success_at, null);
  assert.equal(await receipts(I1), 1);
  assert.equal(await snapshotCount(ARTIST), 0);

  // Regression 8: repeating the same complete commit is idempotent.
  assert.equal(await commit(ARTIST, 'key-1', g2.binding_generation, true, []), true);
  assert.equal(await receipts(I1), 1);

  // Regression 9: rows are written with the receipt and recovery, in one call.
  const [g3] = await begin(ARTIST, 'key-1');
  assert.equal(await commit(ARTIST, 'key-1', g3.binding_generation, true, rowsFor(C1, C2)), true);
  assert.equal(await snapshotCount(ARTIST), 2);
  // Duplicate client rows and oversize payloads are refused without a partial write.
  assert.equal(await commit(ARTIST, 'key-1', g3.binding_generation, true, rowsFor(C1, C1)), false);
  assert.equal(await commit(ARTIST, 'key-1', g3.binding_generation, true, { not: 'array' }), false);
  assert.equal(await snapshotCount(ARTIST), 2);

  // Regression 10: the other connection keeps its own generation, and its commit does not touch this one.
  const [gI2] = await begin(ARTIST, 'key-2');
  assert.notEqual(gI2.binding_generation, g3.binding_generation);
  assert.equal(await commit(ARTIST, 'key-2', g3.binding_generation, true, []), false);
  assert.equal(await commit(ARTIST, 'key-1', gI2.binding_generation, true, []), false);
  assert.equal(await commit(ARTIST, 'key-2', gI2.binding_generation, true, []), true);
  assert.equal(await receipts(I2), 1);
  assert.equal(await receipts(I1), 1); // still the earlier generation's receipt only

  // Regression 11: a generation rotated during a scan refuses that scan's commit.
  const [g4] = await begin(ARTIST, 'key-1');
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I1}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I1}'`);
  assert.equal(await commit(ARTIST, 'key-1', g4.binding_generation, true, []), false);

  // Regression 12: a different artist cannot commit this connection.
  const [g5] = await begin(ARTIST, 'key-1');
  assert.equal(await commit(OTHER, 'key-1', g5.binding_generation, true, []), false);

  // Privilege: only service_role may call the backend functions.
  for (const role of ['anon', 'authenticated']) {
    for (const sig of ['public.service_begin_gmail_scan(text,text)'.replace('text,text','uuid,text'),
      'public.service_commit_gmail_inbox_reconciliation(uuid,text,uuid,boolean,jsonb)']) {
      assert.equal(await val("select has_function_privilege($1, $2, 'EXECUTE') result", [role, sig]), false, `${role} ${sig}`);
    }
  }
  assert.equal(await val("select has_function_privilege('service_role','public.service_commit_gmail_inbox_reconciliation(uuid,text,uuid,boolean,jsonb)','EXECUTE') result"), true);
  // Backend-only: without the backend setting every service function refuses.
  await db.exec("set app.service = off");
  await assert.rejects(begin(ARTIST, 'key-1'));
  await assert.rejects(commit(ARTIST, 'key-1', g5.binding_generation, true, []));
  // ---- Resumable scans (connection I3, synthetic ids only) ----
  await db.exec('set app.service = on');
  const I3 = '10000000-0000-4000-8000-000000000003';
  await db.exec(`insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, external_account_label, is_enabled, connected_at)
    values ('${I3}','${ARTIST}','email','google','key-3','third@example.test',true,now())`);
  const resume = (key) => q('select * from public.service_resume_gmail_scan($1,$2)', [ARTIST, key]);
  // The cursor a run would hold: null unless progress belongs to the current generation.
  const cursorOf = async (id) => val(`select case when sp.generation = g.generation then sp.next_page_token end result
    from crm_private.gmail_scan_progress sp join crm_private.gmail_connection_generation g on g.integration_id = sp.integration_id
    where sp.integration_id = $1`, [id]);
  // stage(generation, nextToken, rows, done, key, expected): expected defaults to the live cursor.
  const stage = async (g, token, rows, done, key = 'key-3', expected = undefined) => val(
    'select public.service_stage_gmail_scan_chunk($1,$2,$3,$4,$5,$6::jsonb,$7) result',
    [ARTIST, key, g, expected === undefined ? await cursorOf(I3) : expected, token, JSON.stringify(rows), done]);
  const progress = async (id) => Number(await val(
    'select count(*) result from crm_private.gmail_scan_progress where integration_id=$1', [id]));
  const stagedRows = async (id) => Number(await val(
    "select jsonb_array_length(rows) result from crm_private.gmail_scan_progress where integration_id=$1", [id]));
  const subjectOf = async (client) => val(
    'select subject result from public.gmail_client_metadata_snapshots where artist_id=$1 and client_id=$2', [ARTIST, client]);
  const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const row = (client, subject, at = '2026-12-10T10:00:00Z') => ({ client_id: client, subject, last_message_at: at, direction: 'inbound' });

  // Scan A: two pages under one generation, committed only on the final page.
  const [rA] = await resume('key-3');
  assert.equal(rA.page_token, null);
  assert.equal(rA.exhausted, false);
  const gA = rA.binding_generation;
  assert.equal(await stage(gA, 'p2', [row(C1, 'first')], false), 'staged');
  assert.equal(await receipts(I3), 0, 'a partial page never confirms recovery');
  assert.equal(await subjectOf(C1), 's0', 'a partial page publishes nothing');
  const [rA2] = await resume('key-3');
  assert.equal(rA2.page_token, 'p2', 'a retry continues from the staged token');
  assert.equal(rA2.binding_generation, gA);
  assert.equal(await stage(gA, null, [row(C2, 'second')], true), 'committed');
  assert.equal(await receipts(I3), 1);
  assert.equal(await subjectOf(C1), 'first');
  assert.equal(await progress(I3), 0, 'progress is cleared after commit');
  assert.equal((await resume('key-3'))[0].page_token, null);

  // Scan B: same client on two pages keeps the newer message only.
  const [rB] = await resume('key-3');
  assert.equal(await stage(rB.binding_generation, 'b2', [row(C1, 'older', '2026-12-01T00:00:00Z')], false), 'staged');
  assert.equal(await stage(rB.binding_generation, null, [row(C1, 'newer', '2026-12-09T00:00:00Z')], true), 'committed');
  assert.equal(await subjectOf(C1), 'newer');

  // Lost response, page: the staged page is kept; the replayed request is refused, not applied twice.
  const [rC] = await resume('key-3');
  assert.equal(await stage(rC.binding_generation, 'c2', [row(C1, 'pending')], false), 'staged');
  assert.equal(await stage(rC.binding_generation, 'c2', [row(C1, 'pending')], false, 'key-3', null), 'refused', 'replay of the staged page');
  assert.equal(await cursorOf(I3), 'c2', 'the replay does not move the cursor');
  assert.equal(await stagedRows(I3), 1, 'the staged rows survive the replay');
  const [rC2] = await resume('key-3');
  assert.equal(rC2.page_token, 'c2', 'the next run resumes from the kept cursor');
  assert.equal(await stage(rC2.binding_generation, null, [], true), 'committed');

  // Lost response, final commit: the commit applied; its replay publishes nothing new.
  const [rL] = await resume('key-3');
  assert.equal(await stage(rL.binding_generation, 'l2', [row(C1, 'L')], false), 'staged');
  assert.equal(await stage(rL.binding_generation, null, [row(C2, 'L2')], true), 'committed');
  const receiptsAfterCommit = await receipts(I3);
  assert.equal(await stage(rL.binding_generation, null, [row(C2, 'L2')], true, 'key-3', 'l2'), 'refused', 'replayed final page');
  assert.equal(await receipts(I3), receiptsAfterCommit);
  assert.equal(await subjectOf(C1), 'L');
  assert.equal((await resume('key-3'))[0].page_token, null);

  // Parallel or stale runs of the same generation cannot move the cursor or publish an old total.
  const [rP] = await resume('key-3');
  const gP = rP.binding_generation;
  assert.equal(await stage(gP, 'p2', [row(C1, 'p-a')], false), 'staged');
  assert.equal(await stage(gP, 'p2x', [row(C2, 'p-stale')], false, 'key-3', null), 'refused', 'a second run from the old cursor');
  assert.equal(await stage(gP, 'p3', [row(C1, 'p-b')], false), 'staged');
  assert.equal(await cursorOf(I3), 'p3');
  const receiptsBefore = await receipts(I3);
  assert.equal(await stage(gP, null, [row(C2, 'stale-total')], true, 'key-3', 'p2'), 'refused', 'a stale final page');
  assert.equal(await receipts(I3), receiptsBefore, 'a stale final page does not publish');
  assert.equal(await cursorOf(I3), 'p3');
  assert.equal(await stage(gP, null, [row(C1, 'p-final', '2026-12-12T00:00:00Z')], true), 'committed');
  assert.equal(await subjectOf(C1), 'p-final');

  // Generation swap mid-cycle: staged rows of the old generation are discarded.
  const [rD] = await resume('key-3');
  assert.equal(await stage(rD.binding_generation, 'd2', [row(C1, 'stale')], false), 'staged');
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I3}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I3}'`);
  assert.equal(await stage(rD.binding_generation, 'd2', [row(C1, 'stale')], false), 'refused');
  assert.equal(await progress(I3), 0, 'old-generation progress is removed');
  const [rD2] = await resume('key-3');
  assert.equal(rD2.page_token, null, 'a new generation starts from page one');
  assert.notEqual(rD2.binding_generation, rD.binding_generation);
  assert.equal(await stage(rD.binding_generation, null, [row(C2, 'x')], true), 'refused', 'old generation cannot commit');
  assert.notEqual(await subjectOf(C1), 'stale', 'stale staged rows never reached the snapshot');
  assert.equal(await stage(rD2.binding_generation, null, [row(C1, 'fresh')], true), 'committed');
  assert.equal(await subjectOf(C1), 'fresh');

  // Malformed input and oversize pages are refused without writes.
  const [rE] = await resume('key-3');
  assert.equal(await stage(rE.binding_generation, null, { bad: true }, true), 'refused');
  assert.equal(await stage(rE.binding_generation, null, [], null), 'refused');
  assert.equal(await stage(rE.binding_generation, 'x', [], true), 'refused', 'a final page cannot carry a token');
  assert.equal(await progress(I3), 0);

  // Overflow is terminal for the generation: reported, kept, never restarted.
  const [rF] = await resume('key-3');
  const big = Array.from({ length: 300 }, (_, i) => row(uid(1000 + i), 'big'));
  const big2 = Array.from({ length: 300 }, (_, i) => row(uid(2000 + i), 'big'));
  assert.equal(await stage(rF.binding_generation, 'f2', big, false), 'staged');
  assert.equal(await stage(rF.binding_generation, 'f3', big2, false), 'overflow');
  assert.equal(await progress(I3), 1, 'the terminal outcome is kept');
  assert.equal((await resume('key-3'))[0].scan_state, 'exhausted');
  assert.equal(await stage(rF.binding_generation, null, [], true), 'expired');
  assert.equal(await stage(rF.binding_generation, null, Array.from({ length: 501 }, (_, i) => row(uid(3000 + i), 'x')), true), 'refused');
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I3}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I3}'`);

  // 241 messages = 12 pages of 20 plus a final page of 1. One page per run; a run
  // may be lost or race, and the cursor carries the scan across runs. Success and
  // the receipt move only on the final page.
  await db.exec(`insert into public.clients (id) select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid from generate_series(5001, 5241) g`);
  const rowsPage = (k, n) => Array.from({ length: n }, (_, i) => row(uid(5001 + k * 20 + i), 'p'));
  const [r241] = await resume('key-3');
  const g241 = r241.binding_generation;
  const receiptMark = async () => (await q('select row_count, reconciled_at::text at from crm_private.gmail_reconciliation_receipts where integration_id=$1', [I3]))[0] ?? null;
  const receiptBase = await receiptMark();
  const successBase = (await state(I3)).last_success_at;
  const snapshotsFor241 = async () => Number(await val(
    'select count(*) result from public.gmail_client_metadata_snapshots where artist_id=$1 and client_id between $2::uuid and $3::uuid',
    [ARTIST, uid(5001), uid(5241)]));
  for (let k = 0; k <= 12; k += 1) {
    const [st] = await resume('key-3');
    assert.equal(st.scan_state, k === 0 ? 'fresh' : 'continue', `run ${k} state`);
    assert.equal(st.page_token, k === 0 ? null : `page-${k}`, `run ${k} cursor`);
    assert.equal(st.binding_generation, g241);
    if (k === 5) {
      // A parallel run that resumed from the older cursor is refused and moves nothing.
      assert.equal(await stage(g241, 'page-x', rowsPage(4, 20), false, 'key-3', 'page-4'), 'refused');
      assert.equal(await cursorOf(I3), 'page-5');
    }
    if (k === 12) {
      assert.equal(await snapshotsFor241(), 0, 'nothing is published before the final page');
      assert.equal(await stage(g241, null, rowsPage(12, 1), true), 'committed');
    } else {
      assert.equal(await stage(g241, `page-${k + 1}`, rowsPage(k, 20), false), 'staged', `page ${k + 1}`);
      assert.deepEqual(await receiptMark(), receiptBase, 'a partial scan confirms nothing');
      assert.equal((await state(I3)).last_success_at?.getTime?.() ?? null, successBase?.getTime?.() ?? null,
        'a partial scan does not move last success');
    }
    if (k === 7) {
      // Lost response after the page was applied: the replay of the same request is refused.
      assert.equal(await stage(g241, 'page-8', rowsPage(7, 20), false, 'key-3', 'page-7'), 'refused');
      assert.equal(await cursorOf(I3), 'page-8', 'the replay does not move the cursor');
    }
  }
  const receiptEnd = await receiptMark();
  assert.equal(receiptEnd.row_count, 241, 'the final page confirms the whole 241');
  assert.notEqual(receiptEnd.at, receiptBase?.at, 'the receipt moved on the final page');
  assert.notEqual((await state(I3)).last_success_at?.getTime?.() ?? null, successBase?.getTime?.() ?? null);
  assert.equal(await snapshotsFor241(), 241);
  assert.equal(await progress(I3), 0);
  assert.equal((await resume('key-3'))[0].scan_state, 'fresh', 'a finished cycle starts clean on the next run');

  // Exhaustion by pages: 60 pages is the whole window. It is reported, kept, and never re-read.
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I3}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I3}'`);
  const [rX60] = await resume('key-3');
  const gX60 = rX60.binding_generation;
  for (let n = 1; n <= 60; n += 1) {
    assert.equal(await stage(gX60, `q${n}`, [row(uid(6000 + n), 'q')], false), 'staged', `page ${n}`);
  }
  assert.equal(await stage(gX60, 'q61', [], false), 'expired', 'the 61st page is refused');
  for (let n = 0; n < 3; n += 1) {
    const [rRepeat] = await resume('key-3');
    assert.equal(rRepeat.scan_state, 'exhausted', 'every later run reports the same exhaustion');
    assert.equal(rRepeat.page_token, null);
  }
  assert.equal(await stage(gX60, null, [row(C1, 'x')], true), 'expired', 'an exhausted window publishes nothing');
  assert.equal(await progress(I3), 1);
  assert.deepEqual(await receiptMark(), receiptEnd);

  // Exhaustion by age: a cycle older than 72 hours cannot continue or commit.
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I3}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I3}'`);
  const [rA3] = await resume('key-3');
  assert.equal(await stage(rA3.binding_generation, 'age2', [row(C1, 'age')], false), 'staged');
  await db.exec(`update crm_private.gmail_scan_progress set started_at = now() - interval '73 hours' where integration_id='${I3}'`);
  assert.equal((await resume('key-3'))[0].scan_state, 'exhausted');
  assert.equal(await stage(rA3.binding_generation, null, [], true, 'key-3', 'age2'), 'expired');

  // A lost run (progress idle for 24 hours) returns to fresh; the cycle clock restarts with it.
  await db.exec(`update public.artist_integrations set is_enabled=false where id='${I3}'`);
  await db.exec(`update public.artist_integrations set is_enabled=true where id='${I3}'`);
  const [rH0] = await resume('key-3');
  assert.equal(await stage(rH0.binding_generation, 'h2', [row(C1, 'h')], false), 'staged');
  await db.exec(`update crm_private.gmail_scan_progress set updated_at = now() - interval '25 hours' where integration_id='${I3}'`);
  const [rH] = await resume('key-3');
  assert.equal(rH.scan_state, 'fresh', 'an abandoned run restarts from page one');
  assert.equal(rH.page_token, null);
  assert.equal(await progress(I3), 0);

  // ---- Callback semantics (#1643 oauthCallback -> service_set_gmail_integration) ----
  // The callback enables with an identity marker. Enabled -> enabled never fires the
  // transition trigger, so the identity trigger must rotate; recovery is never marked.
  await db.exec('set app.service = on');
  const I4 = '10000000-0000-4000-8000-000000000004';
  await db.exec(`insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, external_account_label, configuration, is_enabled, connected_at, last_error_at, last_error_category)
    values ('${I4}','${ARTIST}','email','google','key-4','fourth@example.test','{"identity_verified_at":"2026-12-01T00:00:00Z"}'::jsonb,true,now(),now(),'permission_revoked')`);
  const callback = (key, at) => db.exec(`update public.artist_integrations set configuration = jsonb_build_object('identity_verified_at', '${at}'::text), updated_at = now() where id = '${I4}' and integration_key = '${key}'`);
  const [c0] = await begin(ARTIST, 'key-4');
  const successBefore4 = (await state(I4)).last_success_at;
  // Same-identity reconnect while enabled: a new generation, old scan refused, health untouched.
  await callback('key-4', '2026-12-02T00:00:00Z');
  assert.notEqual(await gen(I4), c0.binding_generation, 'a connect rotates even when already enabled');
  assert.equal(await commit(ARTIST, 'key-4', c0.binding_generation, true, rowsFor(C1)), false, 'the pre-connect scan is refused');
  assert.equal((await state(I4)).category, 'permission_revoked', 'a callback alone is not recovery');
  assert.equal((await state(I4)).last_success_at, successBefore4, 'a callback does not move last success');
  // Loss of the response between callback and first page: the browser retries; the second connect rotates again.
  const [c1] = await begin(ARTIST, 'key-4');
  await callback('key-4', '2026-12-03T00:00:00Z');
  // The first page staged under the pre-retry generation is refused and moves nothing.
  assert.equal(await stage(c1.binding_generation, 'p1', rowsFor(C1), false, 'key-4', null), 'refused');
  assert.equal((await state(I4)).category, 'permission_revoked');
  assert.equal((await state(I4)).last_success_at, successBefore4);
  const [c2] = await begin(ARTIST, 'key-4');
  assert.notEqual(c2.binding_generation, c1.binding_generation);
  assert.equal(await progress(I4), 0);

  // A connect with an unchanged identity marker (a no-op write) does not rotate.
  await db.exec(`update public.artist_integrations set updated_at = now() where id = '${I4}'`);
  assert.equal(await gen(I4), c2.binding_generation, 'no identity change, no rotation');

  // Operator exit from exhaustion: rebinds without OAuth, publishes nothing, and is backend-only.
  const [x1] = await begin(ARTIST, 'key-4');
  assert.equal(await stage(x1.binding_generation, 'x2', rowsFor(C2), false, 'key-4', null), 'staged');
  const restarted = await val('select public.service_restart_gmail_scan($1,$2)::text result', [ARTIST, 'key-4']);
  assert.notEqual(restarted, x1.binding_generation);
  assert.equal(await progress(I4), 0, 'restart drops the old cursor');
  assert.equal(await stage(x1.binding_generation, null, rowsFor(C2), true, 'key-4', null), 'refused');
  assert.equal((await state(I4)).category, 'permission_revoked', 'restart is not recovery');
  assert.equal(await val('select public.service_restart_gmail_scan($1,$2)::text result', [OTHER, 'key-4']), null, 'another artist cannot restart');
  assert.equal(await val("select has_function_privilege('anon','public.service_restart_gmail_scan(uuid,text)','EXECUTE') result"), false);

  // Privilege and backend gate for the new functions.
  for (const role of ['anon', 'authenticated']) {
    for (const sig of ['public.service_resume_gmail_scan(uuid,text)', 'public.service_stage_gmail_scan_chunk(uuid,text,uuid,text,text,jsonb,boolean)']) {
      assert.equal(await val("select has_function_privilege($1, $2, 'EXECUTE') result", [role, sig]), false, `${role} ${sig}`);
    }
  }
  assert.equal(await val("select has_table_privilege('service_role','crm_private.gmail_scan_progress','SELECT') result"), false);
  await db.exec('set app.service = off');
  await assert.rejects(resume('key-3'));
  await assert.rejects(stage(rH.binding_generation, null, [], true));
  await db.exec('set app.service = on');
  // ---- Envelope / RPC boundary (#1643 writes the token envelope before the RPC) ----
  // The envelope lives in KV (outside this database). Modelled here as a plain value:
  // callback writes it, then service_set_gmail_integration (RPC) moves the database.
  await db.exec('set app.service = on');
  const I5 = '10000000-0000-4000-8000-000000000005';
  await db.exec(`insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, external_account_label, configuration, is_enabled, connected_at, last_error_at, last_error_category)
    values ('${I5}','${ARTIST}','email','google','key-5','fifth@example.test','{"identity_verified_at":"2026-12-01T00:00:00Z"}'::jsonb,true,now(),now(),'permission_revoked')`);
  const configConnect = async () => val(`select configuration->>'connect_id' result from public.artist_integrations where id=$1`, [I5]);
  const rpcConnect = (connectId) => db.exec(`update public.artist_integrations set configuration = configuration || jsonb_build_object('connect_id', '${connectId}', 'identity_verified_at', now()::text), updated_at = now() where id = '${I5}'`);

  // Case 1: envelope written, RPC never lands. The database cannot see the new token,
  // so a scan that began before it still confirms. Characterised, not fixed here: the
  // fix needs the connect marker to be in the envelope and in the database together.
  const [k1] = await begin(ARTIST, 'key-5');
  let envelope = { connect_id: 'c-1' };
  assert.equal(await commit(ARTIST, 'key-5', k1.binding_generation, true, rowsFor(C1)), true,
    'KNOWN GAP (contract needed): a new envelope without the RPC is invisible to the database');
  // The gap is visible in the outcome: recovery was marked for a credential the database never bound.
  assert.equal((await state(I5)).category, 'none');
  await db.exec(`update public.artist_integrations set last_error_category='permission_revoked', last_error_at=now() where id='${I5}'`);

  // Case 2: RPC fails after the envelope write and the callback deletes the envelope (current code).
  // The previously working credential is gone; the connection stays enabled and silent.
  envelope = null;
  const [k2] = await begin(ARTIST, 'key-5');
  assert.equal(envelope, null, 'the worker has no credential to scan with');
  assert.equal(await gen(I5), k2.binding_generation, 'and no rotation or alert is recorded');
  assert.equal((await state(I5)).is_enabled, true, 'the connection still reads as enabled');

  // Case 3 (contract): the envelope and the database carry the same connect_id.
  // The consumer scans only when they agree; a retried callback whose RPC failed
  // leaves envelope != database and the consumer refuses, instead of trusting the envelope.
  const consumerMayScan = async () => envelope !== null && envelope.connect_id === (await configConnect());
  envelope = { connect_id: 'c-2' };
  assert.equal(await consumerMayScan(), false, 'envelope written, RPC not landed: no scan');
  const [k3] = await begin(ARTIST, 'key-5');
  await rpcConnect('c-2');
  assert.equal(await consumerMayScan(), true, 'after the RPC the markers agree');
  assert.equal(await commit(ARTIST, 'key-5', k3.binding_generation, true, rowsFor(C1)), false, 'a scan begun before the RPC is refused by rotation');
  assert.equal((await state(I5)).category, 'permission_revoked', 'the connect itself does not clear health');

  // Case 4: lost response and retry. The retried callback writes c-3, its RPC fails, and the
  // previous envelope (c-2) is restored. Markers agree again; nothing is trusted in between.
  const previous = envelope;
  envelope = { connect_id: 'c-3' };
  assert.equal(await consumerMayScan(), false, 'retry wrote c-3 but the database still holds c-2');
  envelope = previous; // restore, not delete
  assert.equal(await consumerMayScan(), true, 'restoring the previous envelope restores the consumer');

  // Case 5: duplicate RPC delivery (lost response to the first RPC). Every RPC call rotates.
  const [k5] = await begin(ARTIST, 'key-5');
  const gen5 = k5.binding_generation;
  await rpcConnect('c-2'); // duplicate delivery: identity marker changes again, so the generation rotates again (safe, one rescan)
  assert.notEqual(await gen(I5), gen5);
  assert.equal(await commit(ARTIST, 'key-5', gen5, true, rowsFor(C1)), false, 'the pre-duplicate scan is refused');
  console.log('envelope boundary characterised');
  console.log('Gmail connection generation: migration, trigger and commit regressions passed.');
} finally {
  await db.close();
}
