// Real PostgreSQL lock ordering, using a separately created disposable DB.
// Never seeds the canonical DB. Verify the installed RPC definitions against
// the exact migration before exercising the same functions in the scratch DB.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GITHUB_EVENT_NAME,'pull_request');
assert.equal(process.env.GITHUB_REF,'refs/pull/1539/merge');
const env={PATH:process.env.PATH,PGPASSWORD:'postgres',PGCONNECT_TIMEOUT:'5'};
const db='m08_lock_'+randomUUID().replaceAll('-','');
const args=name=>['-h','127.0.0.1','-p','54322','-U','postgres','-d',name,'-X','-A','-t','-q','-v','ON_ERROR_STOP=1'];
const run=(name,sql)=>execFileSync('psql',args(name),{env,input:sql,encoding:'utf8',timeout:20000,stdio:['pipe','pipe','pipe']}).trim();
const quote=s=>"'"+String(s).replaceAll("'","''")+"'";
const json=v=>quote(JSON.stringify(v))+'::jsonb';
const definitions=`select md5(string_agg(pg_get_functiondef(p.oid),E'\\n' order by n.nspname,p.proname))
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where (n.nspname='crm_private' and p.proname in ('muse_m08_authority_monotonic','muse_m08_immutable','muse_m08_transaction'))
 or (n.nspname='public' and p.proname in ('service_muse_m08_admit','service_muse_m08_reconcile'))
 having count(*)=5;`;
const migration=readFileSync('supabase/migrations/20261210115112_muse_m08_receipt_transaction.sql','utf8');
assert.equal(run('postgres',"select current_database()||':'||current_user;"),'postgres:postgres');
const installed=run('postgres',definitions);
assert.match(installed,/^[0-9a-f]{32}$/);
const sessions=[];
function session(){
 const proc=spawn('psql',args(db),{env,stdio:['pipe','pipe','pipe']});
 let pending,seq=0,stderr='';
 proc.stderr.on('data',c=>{stderr=(stderr+c).slice(-2000);});
 const fail=e=>{if(pending){const p=pending;pending=null;clearTimeout(p.timer);p.reject(e);}};
 proc.on('error',fail);proc.on('exit',code=>fail(Error('scratch psql exited '+code+' '+stderr)));
 createInterface({input:proc.stdout}).on('line',line=>{
  if(!pending)return;
  if(line===pending.marker){const p=pending;pending=null;clearTimeout(p.timer);p.resolve(p.lines);}
  else pending.lines.push(line);
 });
 const s={
  query(sql){assert(!pending);return new Promise((resolve,reject)=>{
   const marker='M08_LOCK_DONE_'+(++seq);
   const timer=setTimeout(()=>{fail(Error('scratch query timed out'));proc.kill();},12000);
   pending={marker,timer,resolve,reject,lines:[]};
   proc.stdin.write(sql+'\n\\echo '+marker+'\n');
  });},
  async scalar(sql){const lines=await s.query(sql);assert.equal(lines.length,1);return lines[0];},
  close(){proc.kill();}
 };
 sessions.push(s);return s;
}
async function observeBlock(holder,waiterPid,holderPid){
 const deadline=Date.now()+5000;
 while(Date.now()<deadline){
  if(await holder.scalar('select '+holderPid+' = any(pg_blocking_pids('+waiterPid+'));')==='t')return;
  await delay(25);
 }
 throw Error('expected PostgreSQL blocker was not observed');
}
const day=86400000,now=Date.now(),date=d=>new Date(now-d*day).toISOString().slice(0,10);
const bound=Date.parse(date(17)+'T00:00:00.000Z');
const policy={account_ref:'wire',coverage:'all_distribution',definitions:{views:'views-v1'},period_start:date(16),period_end:date(9),period_end_at:date(9)+'T00:00:00.000Z',source_surface:'instagram_insights',timezone:'UTC'};
function fixture(){
 const id='fixture-'+randomUUID(),artist=randomUUID(),cred='cred-'+randomUUID();
 const binding={version:1,provider:'muse',providerAccountId:id,bindingEpoch:1,effectiveFromMs:bound,artistRef:'fixture',accountRef:'wire',storageAccount:'storage'};
 const batch={v:1,batch_id:'muse-batch-'+randomUUID(),account_ref:'wire',period_start:policy.period_start,period_end:policy.period_end,timezone:'UTC',source_surface:'instagram_insights',coverage:'all_distribution',observed_at:policy.period_end_at,observations:[{metric:'views',definition_id:'views-v1',unit:'count',status:'observed',value:0,evidence_ref:'sha256:'+'a'.repeat(64),reason:null}]};
 run(db,`insert into public.artists(id) values (${quote(artist)});
 insert into crm_private.muse_m08_authority(provider_account_id,credential_id,artist_id,artist_ref,wire_account,storage_account,binding_epoch,effective_from_ms,not_before,expires_at,approved,revoked,policy)
 values (${[quote(id),quote(cred),quote(artist),"'fixture'","'wire'","'storage'",1,bound,'to_timestamp('+bound+'/1000.0)','clock_timestamp()+interval \'1 hour\'',true,false,json(policy)].join(',')});`);
 const common=[quote(cred),json(binding),json(batch)].join(',');
 const admit='select public.service_muse_m08_admit('+common+','+json(policy)+');';
 const reconcile='select public.service_muse_m08_reconcile('+common+');';
 const where=' where provider_account_id='+quote(id)+';';
 const counts=()=>run(db,`select (select count(*) from crm_private.muse_m08_receipt${where.slice(0,-1)})||':'||(select count(*) from crm_private.muse_m08_fact f join crm_private.muse_m08_receipt r using(receipt_id) where r.provider_account_id=${quote(id)});`);
 return {admit,reconcile,where,counts};
}
let created=false;
try{
 run('postgres','create database '+db+' template template0;');created=true;
 run(db,'create schema crm_private; grant usage on schema crm_private to service_role; create table public.artists(id uuid primary key);');
 run(db,migration);
 assert.equal(run(db,definitions),installed,'scratch and installed function definitions must match');
 const authority=session(),writer=session();
 const aPid=Number(await authority.scalar('select pg_backend_pid();')),wPid=Number(await writer.scalar('select pg_backend_pid();'));
 assert(Number.isSafeInteger(aPid)&&Number.isSafeInteger(wPid)&&aPid!==wPid);
 const status=async(sql)=>JSON.parse(await writer.scalar(sql)).status;
 for(const mode of ['revoke','rebind']){
  const f=fixture();
  await authority.query('begin; set local statement_timeout=8000; update crm_private.muse_m08_authority set '+(mode==='revoke'?'revoked=true':'binding_epoch=2,effective_from_ms='+(bound+1))+f.where);
  await writer.query('begin; set local statement_timeout=8000; set local role service_role;');
  const pending=status(f.admit);pending.catch(()=>{});
  await observeBlock(authority,wPid,aPid);
  await authority.query('commit;');
  assert.equal(await pending,403);await writer.query('commit;');
  assert.equal(f.counts(),'0:0');
  console.log('M08_LOCK_PASS '+mode+'-first: observed blocker, 403, zero receipts/facts');
 }
 const f=fixture();
 await writer.query('begin; set local statement_timeout=8000; set local role service_role;');
 assert.equal(await status(f.admit),201);
 await authority.query('begin; set local statement_timeout=8000;');
 const pending=authority.query('update crm_private.muse_m08_authority set revoked=true'+f.where);pending.catch(()=>{});
 await observeBlock(writer,aPid,wPid);
 await writer.query('commit;');await pending;await authority.query('commit;');
 assert.equal(f.counts(),'1:1');
 await writer.query('begin; set local role service_role;');
 assert.equal(await status(f.admit),403);
 assert.equal(await status(f.reconcile),404);
 await writer.query('commit;');
 assert.equal(f.counts(),'1:1');
 console.log('M08_LOCK_PASS admit-first: observed blocker, one receipt/fact, revoked replay denied');
}finally{
 for(const s of sessions)s.close();
 if(created)run('postgres','drop database '+db+' with (force);');
}
