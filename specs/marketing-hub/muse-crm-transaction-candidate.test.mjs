import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolveMuseAdmissionSnapshot} from './muse-provider-binding/binding.mjs';
import {runMuseCrmTransaction} from './muse-crm-transaction-candidate.mjs';
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_ENTRY).href);
const pg=await PGlite.create();
const q=(sql,args=[])=>pg.query(sql,args);
const one=async(sql,args)=> (await q(sql,args)).rows[0];
let count=0;
async function test(name,fn){await fn();console.log('PASS',name);count++;}
const from=Date.parse('2026-10-01T00:00:00.000Z');
const bound=Date.parse('2026-11-02T00:00:00.000Z');
const after=Date.parse('2026-11-03T00:00:00.000Z');
const start='2026-10-25',end='2026-11-01',next='2026-11-08';
const actorA=randomUUID(),actorB=randomUUID();
const policy=(period_start,period_end)=>({account_ref:'wire',coverage:'all_distribution',definitions:{views:'views-v1'},
 period_start,period_end,period_end_at:period_end+'T00:00:00.000Z',source_surface:'instagram_insights',timezone:'Europe/London'});
const old=policy(start,end),fresh=policy(end,next);
const body=(p,batch_id='muse-batch-'+randomUUID())=>{
 const {definitions,period_end_at,...rest}=p;
 return {v:1,batch_id,...rest,observed_at:period_end_at,observations:[
     {metric:'views',definition_id:'views-v1',unit:'count',status:'observed',value:0,reason:null,evidence_ref:'sha256:'+'a'.repeat(64)}]};
};
const first=body(old),second=body(fresh);
const credential='synthetic-opaque-credential-12345678';
const who=(p,{artist=actorA, artist_ref='artist-a', stable='external-a', cred='credential-a', epoch=1, effective=from}={})=>{
 const now=Date.now(),expires=now+3600000;
 const principal={authenticated:true,provider:'muse',credentialId:cred};
 const grant={...principal,enabled:true,revoked:false,authorization:'owner-approved',right:'m08:write',
  notBeforeMs:effective,expiresMs:expires,artistRef:artist_ref,accountRef:'wire',providerAccountId:stable,bindingEpoch:epoch,policy:p};
 const map={provider:'muse',artist_ref,account_ref:'wire',storage_account:'storage',provider_account_id:stable,verified:true};
 const snap=resolveMuseAdmissionSnapshot({principal,grants:[grant],nowMs:now,accountMappings:[map],
   ownership:[{...map,active:true,binding_epoch:epoch,effective_from_ms:effective}]});
 assert(snap);
 return {artist,stable,cred,epoch,effective,snapshot:snap,expires,p};
};
async function install(a){
 const p=a.snapshot.provenance;
 await q(`insert into crm_private.muse_m08_authority values
  ($1,$2,$3,$4,$5,$6,$7,$8,to_timestamp($8::bigint::numeric/1000),to_timestamp($9::numeric/1000),true,false,$10)
  on conflict(provider_account_id) do update set credential_id=excluded.credential_id,artist_id=excluded.artist_id,
  artist_ref=excluded.artist_ref,binding_epoch=excluded.binding_epoch,effective_from_ms=excluded.effective_from_ms,
  not_before=excluded.not_before,expires_at=excluded.expires_at,approved=true,revoked=false,policy=excluded.policy`,
  [a.stable,a.cred,a.artist,p.artistRef,p.accountRef,p.storageAccount,a.epoch,a.effective,a.expires,JSON.stringify(a.p)]);
}
const resolveCurrent=a=>async()=>({credentialId:a.cred,...a.snapshot});
const rpc=async(name,args)=>{
 assert(['service_muse_m08_admit','service_muse_m08_reconcile'].includes(name));
 const vars=[args.p_credential_id,JSON.stringify(args.p_expected_binding),JSON.stringify(args.p_batch)];
 if(name.endsWith('admit')) vars.push(JSON.stringify(args.p_expected_policy));
 await q('set role service_role');
 try{return (await one('select public.'+name+'('+vars.map((_,i)=>'$'+(i+1)).join(',')+') as payload',vars)).payload}
 finally{await q('reset role')}
};
const submit=(mode,a,input,resolve=resolveCurrent(a))=>runMuseCrmTransaction({mode,credential,input,resolveCurrent:resolve,rpc});
const tally=async()=>await one('select (select count(*)::int from crm_private.muse_m08_receipt) as r,(select count(*)::int from crm_private.muse_m08_fact) as f');
let rid;
try{
 await pg.exec('create schema crm_private;create table public.artists(id uuid primary key);create role anon;create role authenticated;create role service_role;grant usage on schema crm_private to service_role;');
 await q('insert into public.artists values ($1),($2)',[actorA,actorB]);
 await pg.exec(await readFile(new URL('./muse-crm-transaction-candidate.sql',import.meta.url),'utf8'));
 console.log((await one('show server_version')).server_version);
 const a=who(old), rotating=who(fresh);
 const vProv=a.snapshot.provenance;
 const decl='public.service_muse_m08_reconcile(text,jsonb,jsonb)';
 await test('only CRM service role can invoke RPC; no direct authority or receipt table write',async()=>{
  assert.deepEqual(await one("select has_function_privilege('anon',$1,'EXECUTE') as anon,has_function_privilege('authenticated',$1,'EXECUTE') as authenticated,has_function_privilege('service_role',$1,'EXECUTE') as service,has_table_privilege('service_role','crm_private.muse_m08_receipt','INSERT') as insert,has_table_privilege('service_role','crm_private.muse_m08_authority','UPDATE') as update",[decl]),
    {anon:false,authenticated:false,service:true,insert:false,update:false});
  await q('set role authenticated');
  try{await assert.rejects(q("select public.service_muse_m08_reconcile('any',null,null)"),/permission denied/);}
  finally{await q('reset role')}
 });
 await test('actual validator, resolver and service wrappers admit one batch and reconcile exact replay',async()=>{
  await assert.rejects(install(who(old,{artist:randomUUID()})),/foreign key constraint/);
  await install(a);
  const made=await submit('admit',a,first);
  assert.equal(made.status,201);
  rid=made.body.receipt_id;
  assert.deepEqual(await submit('admit',a,first),{status:200,body:{receipt_id:rid}});
  assert.equal((await submit('admit',a,body(old))).status,409);
  assert.deepEqual(await tally(),{r:1,f:1});
  const range=await one('select extract(epoch from admitted_end-admitted_start)::int as sec from crm_private.muse_m08_receipt');
  assert.equal(range.sec,169*3600);
 });
 await test('same binding weekly advance reads old receipt but never writes past period, including direct service RPC',async()=>{
  await install(rotating);
  assert.equal((await submit('admit',rotating,first)).status,422);
  const raw=await rpc('service_muse_m08_admit',{p_credential_id:a.cred,p_expected_binding:vProv,p_batch:first,p_expected_policy:fresh});
  assert.equal(raw.status,422);
  const stale=await submit('admit',a,first);
  assert.equal(stale.status,403);
  assert.deepEqual(await submit('reconcile',rotating,first),{status:200,body:{receipt_id:rid}});
  assert.equal((await submit('reconcile',rotating,body(fresh,first.batch_id))).status,404);
  const different=structuredClone(first);different.observations[0].value=1;
  assert.equal((await submit('reconcile',rotating,different)).status,404);
  assert.deepEqual(await tally(),{r:1,f:1});
  assert.equal((await submit('admit',rotating,second)).status,201);
  assert.deepEqual(await tally(),{r:2,f:2});
 });
 await test('different scope, late revocation/expiry and A→B→A do not recover old receipt',async()=>{
  const other=who(fresh,{artist:actorB,artist_ref:'artist-b',stable:'external-b',cred:'credential-b'});
  await install(other);
  assert.equal((await submit('reconcile',other,first)).status,404);
  for(const update of ['revoked=true','expires_at=clock_timestamp()-interval \'1 second\'']){
   assert.equal((await submit('reconcile',rotating,first,async()=>{
    await q("update crm_private.muse_m08_authority set "+update+" where provider_account_id=$1",[a.stable]);return resolveCurrent(rotating)();
   })).status,404);
   await install(rotating);
  }
  await q("update crm_private.muse_m08_authority set wire_account='other',storage_account='other',binding_epoch=binding_epoch+1,effective_from_ms=effective_from_ms+1 where provider_account_id=$1",[other.stable]);
  const moved=who(fresh,{artist:actorB,artist_ref:'artist-b',epoch:2,effective:bound});
  const returned=who(fresh,{epoch:3,effective:after});
  for(const binding of [moved,returned]){
   await install(binding);
   assert.equal((await submit('reconcile',rotating,first)).status,404);
   assert.equal((await submit('reconcile',binding,first)).status,404);
   assert.equal((await submit('admit',binding,body(fresh))).status,422);
  }
  await assert.rejects(install(rotating),/muse_m08_authority_epoch_invalid/);
  assert.deepEqual(await tally(),{r:2,f:2});
 });
 await test('stored history cannot be reassigned or unlinked from authority',async()=>{
  await assert.rejects(q("update crm_private.muse_m08_receipt set admitted_policy='{}'"),/muse_m08_admission_immutable/);
  await assert.rejects(q('delete from crm_private.muse_m08_authority where provider_account_id=$1',[a.stable]),/muse_m08_authority_delete_denied/);
  assert.deepEqual(await tally(),{r:2,f:2});
 });
 await test('failed fact insert rolls back receipt inside real PostgreSQL transaction',async()=>{
  const p=policy(next,'2026-11-15');
  const live=who(p,{epoch:3,effective:after});await install(live);
  await pg.exec(`create function pg_temp.synthetic_fail() returns trigger language plpgsql as $$
   begin raise exception 'synthetic failure'; end; $$;
   create trigger synthetic_fail before insert on crm_private.muse_m08_fact
    for each row execute function pg_temp.synthetic_fail();`);
  const batch=body(p);
  assert.equal((await submit('admit',live,batch)).status,503);
  assert.deepEqual(await tally(),{r:2,f:2});
  await q('drop trigger synthetic_fail on crm_private.muse_m08_fact');
  assert.equal((await submit('admit',live,batch)).status,201);
  assert.deepEqual(await tally(),{r:3,f:3});
 });
 console.log(count+'/6 CRM Postgres isolated synthetic checks');
} finally {await pg.close()}
