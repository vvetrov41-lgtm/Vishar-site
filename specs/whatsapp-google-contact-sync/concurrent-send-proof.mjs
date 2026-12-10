// Runs only on a dedicated, freshly reset GitHub-hosted local Supabase stack.
// The candidate DDL and synthetic rows are committed to permit independent
// sessions to contend on real locks. The workflow destroys the entire stack.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.CONTACTS_DISPOSABLE_CONCURRENCY,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));
env.PGPASSWORD='postgres';
const args=['-X','-w','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres'];
const claims="select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false);";
const artist='a1111111-1111-4111-8111-111111111111';
const generation='d3333333-3333-4333-8333-333333333333';
const account='contacts-intent@example.test';
const phone='+447700901099';
const clients={a:'ca629999-9999-4999-8999-999999999999',b:'ca629998-9999-4999-8999-999999999999'};
const psql=(sql,app='contacts-proof-control')=>{
  const result=spawnSync('psql',[...args,'-c',sql],{env:{...env,PGAPPNAME:app},encoding:'utf8',timeout:20000});
  if(result.error||result.status!==0)throw new Error('local psql failed: '+(result.stderr||result.error?.message||'unknown'));
  return result.stdout.trim();
};
const children=new Set();
function session(sql,app){
  const child=spawn('psql',[...args,'-c',sql],{env:{...env,PGAPPNAME:app},stdio:['ignore','pipe','pipe']});
  children.add(child);
  let out='',err='';
  child.stdout.on('data',b=>out+=b);
  child.stderr.on('data',b=>err+=b);
  const promise=new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('close',code=>{
      children.delete(child);
      if(code!==0)reject(new Error(app+' failed: '+err));
      else resolve(out.trim());
    });
  });
  // Avoid unhandled rejection while observing the live lock.
  promise.catch(()=>{});
  return promise;
}
async function waitState(app,type,event){
  const until=Date.now()+7000;
  while(Date.now()<until){
    const query="select exists(select 1 from pg_stat_activity where application_name='"+app+"' and wait_event_type='"+type+"'"+(event?" and wait_event='"+event+"'":"")+")";
    if(psql(query)==='t')return;
    await delay(80);
  }
  throw Error('Did not observe '+app+' waiting on '+type);
}
const dir=new URL('./',import.meta.url);
const fixture=readFileSync(new URL('send-intent-candidate-test.sql',dir),'utf8');
const begin=fixture.indexOf('insert into public.artist_integrations');
const end=fixture.indexOf("select set_config('request.jwt.claims'",begin);
assert.ok(begin>=0&&end>begin);
const data=fixture.slice(begin,end);
const recovery=readFileSync(new URL('oauth-recovery-candidate.sql',dir),'utf8');
const fence=readFileSync(new URL('send-intent-candidate.sql',dir),'utf8');
const integration="select updated_at from public.artist_integrations where artist_id='"+artist+"' and integration_key='google_calendar_vladimir'";
const job=which=>"(select id from public.integration_outbox where kind='google_contact_create' and artist_id='"+artist+"' and client_id='"+clients[which]+"')";
const parameters=which=>job(which)+",'intent-worker-"+which+"','"+phone+"','"+account+"','"+generation+"',("+integration+")";
const reserve=which=>"select public.prepare_google_contact_send("+parameters(which)+",false)->>'status';";
function release(which){
  assert.equal(psql(claims+" select public.finish_google_contact_send("+parameters(which)+",(select intent_id from crm_private.google_contacts_send_intents),'definitive_rejection');").split('\n').at(-1),'t');
}
try{
  // Refuse a reused database and non-local connection before any write.
  assert.equal(psql("select current_database()='postgres' and inet_server_addr() is not null and not exists(select 1 from public.clients where id in ('"+clients.a+"','"+clients.b+"')) and not exists(select 1 from public.integration_outbox where kind='google_contact_create')"),'t','fresh isolated local queue required');
  const mode=process.env.CONTACTS_SCHEMA_MODE;
  assert.ok(mode==='candidate'||mode==='installed','set the expected schema mode explicitly');
  const installed=Number(psql("select (to_regclass('crm_private.google_contacts_oauth_generations') is not null)::integer +\n    (to_regclass('crm_private.google_contacts_recovery_receipts') is not null)::integer +\n    (to_regclass('crm_private.google_contacts_send_intents') is not null)::integer +\n    (to_regprocedure('crm_private.google_contacts_current_integration(uuid,text,text)') is not null)::integer +\n    (to_regprocedure('public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)') is not null)::integer +\n    (to_regprocedure('public.read_google_contacts_oauth_binding(uuid,text,text,uuid)') is not null)::integer +\n    (to_regprocedure('public.inspect_google_contacts_oauth_connection(uuid,text)') is not null)::integer +\n    (to_regprocedure('public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)') is not null)::integer +\n    (to_regprocedure('public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)') is not null)::integer +\n    (to_regprocedure('public.claim_google_contacts_recovery_checks(integer)') is not null)::integer +\n    (to_regprocedure('public.record_google_contacts_recovery_check_failure(uuid,uuid,text)') is not null)::integer +\n    (to_regprocedure('crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)') is not null)::integer +\n    (to_regprocedure('public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)') is not null)::integer +\n    (to_regprocedure('public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +\n    (to_regprocedure('public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +\n    (to_regprocedure('public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)') is not null)::integer"));
  assert.equal(installed,mode==='installed'?16:0,'unexpected or partial Google Contacts schema');
  if(mode==='installed'){
    assert.equal(psql("select not exists(select 1 from crm_private.google_contacts_send_intents) and not exists(select 1 from crm_private.google_contacts_oauth_generations) and not exists(select 1 from crm_private.google_contacts_recovery_receipts)"),'t','expected an empty disposable install');
  }
  const bootstrap=mode==='candidate'?recovery+"\n"+fence+"\n":'';
  psql("begin;"+bootstrap+data+"\n"+claims+
    "select public.register_google_contacts_oauth_generation('"+artist+"','google_calendar_vladimir','"+account+"',("+integration+"),null,'"+generation+"');"+
    "update public.integration_outbox set status='leased',leased_by='intent-worker-a',leased_at=now(),lease_expires_at=clock_timestamp()+interval '5 minutes' where id="+job('a')+";"+
    "update public.integration_outbox set status='leased',leased_by='intent-worker-b',leased_at=now(),lease_expires_at=clock_timestamp()+interval '5 minutes' where id="+job('b')+";commit;");
  assert.equal(psql("select count(*) from public.integration_outbox where id in ("+job('a')+","+job('b')+") and status='leased'"),'2');
  async function race(final,expected){
    const a=session("begin;"+claims+reserve('a')+"select pg_sleep(15);"+final+";",'contacts-proof-a');
    await waitState('contacts-proof-a','Timeout','PgSleep');
    const b=session("begin;"+claims+reserve('b')+"commit;",'contacts-proof-b');
    await waitState('contacts-proof-b','Lock');
    const [ra,rb]=await Promise.all([a,b]);
    assert.ok(ra.split('\n').includes('reserved'),'session A must reserve');
    assert.ok(rb.split('\n').includes(expected),'session B must '+expected);
    assert.equal(psql("select count(*) from crm_private.google_contacts_send_intents"),'1');
    assert.equal(psql("select worker_id from crm_private.google_contacts_send_intents"),final==='rollback'?'intent-worker-b':'intent-worker-a');
    console.log('PASS: independent session B observed a real lock; A '+final+'; B '+expected);
  }
  await race('rollback','reserved');
  release('b');
  await race('commit','blocked');
  console.log('Google Contacts real concurrent transaction checks: 2/2');
}finally{
  for(const child of children)child.kill('SIGTERM');
}
