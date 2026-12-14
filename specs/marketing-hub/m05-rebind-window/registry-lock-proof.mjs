// Disposable PostgreSQL proof only. Run with a locally installed PGlite; no service I/O.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {checkReboundCreativeWindow} from './binding-window.mjs';

const engine = process.env.PGLITE_MODULE;
assert(engine?.startsWith('/'), 'Set PGLITE_MODULE to the absolute path of a local PGlite entry point.');
const {PGlite} = await import(pathToFileURL(engine).href);
const db = new PGlite();
const migration = await readFile(new URL(
  '../../../supabase/migrations/20261205013000_marketing_creative_observations.sql', import.meta.url), 'utf8');
const marker = "   raise exception 'unverified or changed observation identity' using errcode='22023';\n end if;";
assert.equal(migration.split(marker).length, 2, 'recheck the canonical registry lock before composing the fixture');
const hash = createHash('sha1').update(`blob ${Buffer.byteLength(migration)}\0`).update(migration).digest('hex');
assert.equal(hash, 'a807668989b7c4dba65addf37d02c2460664d74e');

const reg = 'crm_private.meta_ad_account_identity';
const facts = 'crm_private.marketing_creative_observation_facts';
const oldArtist = 'a1111111-1111-4111-8111-111111111111';
const newArtist = 'b2222222-2222-4222-8222-222222222222';
const scope = 'act_101';
const NOW = Math.floor(Date.now()/1000);
const iso = n => new Date(n*1000).toISOString();
const epoch = iso(NOW-120).replace('.000Z','.000001Z');
const firstEpoch = iso(NOW-300);
const date = iso(NOW).slice(0,10);
const dayBefore = iso(NOW-86400).slice(0,10);
const registry = {history_mode:'since-rebind',account_id:scope,timezone:'UTC',verified_at:epoch};

const snapshot = (since, rows) => ({
 version:1, account_id:scope, timezone:'UTC', ad_id:'9001', since, until:NOW,
 observed_at:iso(NOW), history_complete:false, facts:rows,
});
const activity = (event=NOW-110) => ({
 source:'meta_activity', event_type:'update_ad_creative', at:iso(event),
 attempt_started_at:null, detail:'pair', old_creative_id:'42', new_creative_id:'43',
});
const attempt = started => ({
 ...activity(), source:'approved_operation_readback', event_type:'creative_readback',
 attempt_started_at:iso(started),
});

const guardedWriter = migration.replace(marker, marker + `
 -- The canonical lock is still held. This column exists only in the fixture.
 if (select history_mode from crm_private.meta_ad_account_identity where ad_account_id=v_account)
     is distinct from 'since-rebind' then
   raise exception 'history policy unverified' using errcode='22023';
 end if;
 if extract(epoch from v_since)<ceil(extract(epoch from v_epoch))
    or exists (select 1 from jsonb_array_elements(p_snapshot->'facts') x
       where (x->>'at')::timestamptz<v_epoch
          or (x->>'source'='approved_operation_readback'
              and (x->>'attempt_started_at')::timestamptz<v_epoch)) then
   raise exception 'outside current binding window' using errcode='22023';
 end if;`);
const store = (input, owner, bound) => db.query(
 'select public.service_store_marketing_creative_observations($1,$2,$3,$4) as result',
 [JSON.stringify(input),scope,bound,owner]);
const read = who => db.query(
 'select public.get_marketing_creative_observations($1,$2,$3,$4,$5) as result',
 [who,scope,'9001',dayBefore,date]).then(x=>x.rows[0].result);
const count = () => db.query(`select count(*)::int as n from ${facts}`).then(x=>x.rows[0].n);
async function asRole(role, fn) {
 await db.exec('set role '+role);
 try { return await fn(); }
 finally { await db.exec('reset role'); }
}
try {
 await db.exec(`
 create schema crm_private; create schema auth;
 create role service_role; create role authenticated; create role anon;
 grant usage on schema crm_private to service_role,authenticated;
 create table ${reg}(ad_account_id text primary key, artist_id uuid, timezone_name text,
 verified_at timestamptz, history_mode text not null);
 create function auth.uid() returns uuid language sql as $$ select '${oldArtist}'::uuid $$;
 create function crm_private.jwt_role() returns text language sql as $$ select current_setting('role',true) $$;
 create function crm_private.has_artist_capability(uuid,text) returns boolean language sql
 as $$ select $1 in ('${oldArtist}'::uuid,'${newArtist}'::uuid) $$;
 `);
 await db.exec(guardedWriter);
 await db.query(`insert into ${reg} values ('101',$1,'UTC',$2,'since-rebind')`,[oldArtist,firstEpoch]);
 const prior = snapshot(NOW-240,[activity(NOW-160)]);
 await asRole('service_role',async()=> assert.equal((await store(prior,oldArtist,firstEpoch)).rows[0].result,'accepted'));
 assert.equal((await asRole('authenticated',()=>read(oldArtist))).observations.length,1);

 await db.query(`update ${reg} set artist_id=$1,verified_at=$2 where ad_account_id='101'`,[newArtist,epoch]);
 assert.equal((await asRole('authenticated',()=>read(newArtist))).observations.length,0);
 await assert.rejects(asRole('authenticated',()=>read(oldArtist)), {code:'42501'});
 const good = snapshot(NOW-119,[activity(),attempt(NOW-115)]);
 const policyDenials = [
  {...good,since:NOW-120},
  {...good,facts:[activity(),activity(NOW-130)]},
  {...good,facts:[activity(),attempt(NOW-120)]},
 ];
 for (const candidate of policyDenials) {
  assert.equal(checkReboundCreativeWindow(candidate,registry).ok,false);
  await assert.rejects(asRole('service_role',()=>store(candidate,newArtist,epoch)), /outside current binding window/);
  assert.equal(await count(),1,'whole rejected batch must leave the prior row untouched');
 }
 await assert.rejects(asRole('service_role',()=>store(good,oldArtist,firstEpoch)), /unverified or changed/);
 assert.equal(await count(),1);
 assert.equal(checkReboundCreativeWindow(good,registry).ok,true);
 for (let i=0;i<2;i++) await asRole('service_role',async()=>
  assert.equal((await store(good,newArtist,epoch)).rows[0].result,'accepted'));
 assert.equal(await count(),3);
 const accepted = await asRole('authenticated',()=>read(newArtist));
 assert.equal(accepted.observations.length,2);
 assert(accepted.observations.every(x=>x.at>=iso(NOW-119)));
 assert.equal(accepted.history_complete,false);
 assert.equal(Object.hasOwn(accepted,'spend'),false);

 // Return the same account to its original artist, but never resurrect
 // either of the older epochs. A returning artist is not continuous binding.
 const returnEpoch = iso(NOW-40).replace('.000Z','.000001Z');
 const returnedRegistry = {...registry,verified_at:returnEpoch};
 await db.query(`update ${reg} set artist_id=$1,verified_at=$2 where ad_account_id='101'`,[oldArtist,returnEpoch]);
 assert.equal((await asRole('authenticated',()=>read(oldArtist))).observations.length,0);
 await assert.rejects(asRole('authenticated',()=>read(newArtist)), {code:'42501'});
 const returned = snapshot(NOW-39,[activity(NOW-33)]);
 assert.equal(checkReboundCreativeWindow(returned,returnedRegistry).ok,true);
 await assert.rejects(asRole('service_role',()=>store(returned,oldArtist,firstEpoch)), /unverified or changed/);
 await assert.rejects(asRole('service_role',()=>store(returned,newArtist,epoch)), /unverified or changed/);
 for (const older of [prior,good]) {
  assert.equal(checkReboundCreativeWindow(older,returnedRegistry).ok,false);
  await assert.rejects(asRole('service_role',()=>store(older,oldArtist,returnEpoch)), /outside current binding window/);
 }
 assert.equal(await count(),3,'prior epochs remain stored without exposing them');
 for (let i=0;i<2;i++) await asRole('service_role',async()=>
  assert.equal((await store(returned,oldArtist,returnEpoch)).rows[0].result,'accepted'));
 const current = await asRole('authenticated',()=>read(oldArtist));
 assert.deepEqual(current.observations.map(row=>row.at),[iso(NOW-33)]);
 assert.equal(current.history_complete,false);
 assert.equal(await count(),4);
 console.log('M05 A-to-B-to-A: current epoch only, stale writes refused, one returned fact after replay.');
 console.log('M05 exact SQL composition: rebind, scope, whole-batch denial, stale writer, replay and current-only read passed.');
} finally {
 await db.close();
}
