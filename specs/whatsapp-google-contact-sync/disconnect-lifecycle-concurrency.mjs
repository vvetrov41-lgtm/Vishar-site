// Real overlapping PostgreSQL transactions; hosted canonical disposable DB
// or a locally created, network-none minimal fixture container. Never live DB.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const isolated=process.argv.includes('--isolated');
if(!isolated){
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.CONTACTS_DISPOSABLE_CONCURRENCY,'true');
}
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')));
env.PGPASSWORD='postgres';
const file=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const fixture=file('disconnect-lifecycle-candidate-test.sql');
const begin=fixture.indexOf('insert into public.artist_integrations');
const end=fixture.indexOf('\ndo $$',begin);
assert.ok(begin>=0&&end>begin);
const data=fixture.slice(begin,end);
const candidate=file('disconnect-lifecycle-candidate.sql');
let container;
const processes=new Set();
const artist='a1111111-1111-4111-8111-111111111111';
const account='disconnect-a@example.test';
const route='google_calendar_vladimir';
const claims='set request.jwt.claims = \'{"role":"service_role"}\'; ';
const sqlStr=v=>v===null?'null':"'"+String(v).replaceAll("'","''")+"'";
const version=s=>[s.integrationId,s.bindingUpdatedAt,s.generation].map(sqlStr).join(',');
const inspectSql="select public.inspect_google_contacts_oauth_connection('"+artist+"','"+route+"');";
function checked(command,args,options={}){
  const r=spawnSync(command,args,{encoding:'utf8',timeout:20000,env,...options});
  if(r.status!==0||r.error)throw new Error(r.stderr||r.error?.message||'command failed');
  return r.stdout.trim();
}
function psqlArgs(sql){
  const args=['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-U','postgres','-d','postgres'];
  const query=sql===null?[]:['-c',sql];
  return isolated?['docker',['exec','-i',container,'psql',...args,'-h','/tmp',...query]]:
    ['psql',[...args,'-h','127.0.0.1','-p','54322',...query]];
}
function psql(sql){return checked(...psqlArgs(sql));}
function session(sql,name,hold=false){
  const query="set application_name = '"+name+"'; "+sql;
  const [cmd,args]=psqlArgs(hold?null:query);
  const child=spawn(cmd,args,{env,stdio:[hold?'pipe':'ignore','pipe','pipe']});
  processes.add(child);
  let out='',err='';
  child.stdout.on('data',b=>out+=b);
  child.stderr.on('data',b=>err+=b);
  if(hold)child.stdin.on('error',()=>{});
  const result=new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('close',status=>{processes.delete(child);resolve({status,out,err});});
  });
  result.catch(()=>{});
  if(hold)child.stdin.write(query+'\n');
  return {result,finish:commit=>child.stdin.end(commit?'commit;\n':'rollback;\n')};
}
async function wait(name,condition){
  const until=Date.now()+6000;
  while(Date.now()<until){
    if(psql("select exists(select 1 from pg_stat_activity where application_name='"+name+"' and "+condition+");")==='t')return;
    await delay(70);
  }
  throw Error('did not observe '+name+' '+condition);
}
function inspect(){return JSON.parse(psql(claims+inspectSql));}
function connect(s,g){return "select public.connect_google_contacts_oauth_generation('"+artist+"','"+route+"','"+account+"',"+version(s)+",'"+g+"');";}
function disconnect(s){return "select public.disconnect_google_contacts_oauth_generation('"+artist+"','"+route+"',"+version(s)+");";}
try {
  if(isolated){
    container=checked('docker',['run','--rm','-d','--network','none','--user','postgres','--entrypoint','sh',
      'public.ecr.aws/supabase/postgres:17.6.1.143','-ec',
      'initdb -A trust -D /tmp/contacts-race >/dev/null; exec postgres -D /tmp/contacts-race -k /tmp -c listen_addresses=']);
    assert.match(container,/^[a-f0-9]{64}$/);
    const until=Date.now()+15000;
    let ready=false;
    while(Date.now()<until){
      const r=spawnSync('docker',['exec',container,'pg_isready','-h','/tmp','-U','postgres'],{env,timeout:2000});
      if(r.status===0){ready=true;break;}
      await delay(100);
    }
    assert.ok(ready,'isolated postgres failed to start');
    const bootstrap=checked(process.execPath,[new URL('disconnect-lifecycle-isolated-proof.mjs',import.meta.url).pathname,'--bootstrap-sql']);
    psql(bootstrap);
  }
  assert.equal(psql("select current_database()='postgres' and not exists(select 1 from crm_private.google_contacts_oauth_generations) and to_regprocedure('public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)') is null;"),'t','fresh disposable registry only');
  psql('begin; '+claims+candidate+'\n'+data+'\ncommit;');
  for(const first of ['connect','disconnect']){
    for(const commit of [true,false]){
      // Each pair begins from a freshly committed generation.
      const initial=randomUUID();
      psql(claims+connect(inspect(),initial));
      const before=inspect();
      assert.equal(before.generation,initial);
      const next=randomUUID();
      const a=first==='connect'?connect(before,next):disconnect(before);
      const b=first==='connect'?disconnect(before):connect(before,next);
      const A=session('begin; '+claims+a+" select 'race-a-mutation-complete';",'contacts-race-a',true);
      await wait('contacts-race-a',"state='idle in transaction' and query like '%race-a-mutation-complete%'");
      const B=session("set lock_timeout='12s'; "+claims+b,'contacts-race-b');
      await wait('contacts-race-b',"wait_event_type='Lock'");
      A.finish(commit);
      const [ra,rb]=await Promise.all([A.result,B.result]);
      assert.equal(ra.status,0,ra.err);
      if(commit){assert.notEqual(rb.status,0);assert.match(rb.err,/55000.*CAS rejected/);}
      else assert.equal(rb.status,0,rb.err);
      const connected=(first==='connect')===commit;
      const after=inspect();
      assert.equal(after.generation,connected?next:null);
      assert.equal(psql("select crm_private.google_contacts_sync_enabled('"+artist+"');"),connected?'t':'f');
      assert.equal(psql("select count(*) from crm_private.google_contacts_oauth_generations where generation='"+initial+"' and retired_at is not null;"),'1');
      console.log('PASS: observed real row-lock overlap; '+first+' '+(commit?'commit rejects stale rival':'rollback admits rival'));
    }
  }
  console.log('4/4 real disconnect/reconnect overlaps ('+(isolated?'minimal isolated schema':'canonical installed schema')+')');
  // Same disposable canonical instance, after existing four races. Install
  // staged candidate only here; no live provider, network, key access or KV.
  psql('begin; '+claims+file('staged-credential-candidate.sql')+'\ncommit;');
  const digest='a'.repeat(64);
  const reserve=(a,k,s,g)=>"select public.reserve_google_contacts_credential("+[a,k,account,s.integrationId,s.bindingUpdatedAt,s.generation,g,digest].map(sqlStr).join(',')+");";
  const finalize=(a,k,s,g)=>"select public.finalize_google_contacts_credential("+[a,k,account,s.integrationId,s.bindingUpdatedAt,s.generation,g].map(sqlStr).join(',')+");";
  const inspectScope=(a,k)=>JSON.parse(psql(claims+"select public.inspect_google_contacts_oauth_connection("+[a,k].map(sqlStr).join(',')+");"));
  const markWritten=(a,g)=>psql(claims+"select public.record_google_contacts_credential_written("+[a,g].map(sqlStr).join(',')+");");
  const stage=g=>JSON.parse(psql("select coalesce((select to_jsonb(s) from crm_private.google_contacts_credential_stages s where generation="+sqlStr(g)+"),'null'::jsonb);"));
  const deletedArtist=a=> "delete from public.artists where id="+sqlStr(a)+";";
  const deletedIntegration=id=>"delete from public.artist_integrations where id="+sqlStr(id)+";";
  const newArtist=()=>{
    const id=randomUUID(),slug='contacts-race-'+id.slice(0,8);
    const cols=isolated?'id,slug,is_active':'id,slug,display_name,is_active';
    const vals=isolated?[id,slug]:[id,slug,'Synthetic Contacts Race'];
    psql("insert into public.artists("+cols+") values("+vals.map(sqlStr).join(',')+",true);");
    return {id,route:'google_calendar_'+slug};
  };
  async function erasurePair(a,b,bReject,marker){
    const A=session('begin; '+claims+a+" select 'erasure-a-mutation-complete';",'contacts-erasure-a',true);
    await wait('contacts-erasure-a',"state='idle in transaction' and query like '%erasure-a-mutation-complete%'");
    const B=session("set lock_timeout='12s'; "+claims+b,'contacts-erasure-b');
    await wait('contacts-erasure-b',"wait_event_type='Lock'");
    A.finish(true);
    const [ra,rb]=await Promise.all([A.result,B.result]);
    assert.equal(ra.status,0,ra.err);
    if(bReject){assert.notEqual(rb.status,0);assert.match(rb.err,/55000.*(route invalid|staged finalization rejected)/);}
    else assert.equal(rb.status,0,rb.err);
    console.log('PASS: observed real erasure row-lock overlap; '+marker);
  }
  // Whole artist with no integration: DELETE must acquire the same row that
  // inspect/reserve locks, even though no integration trigger can run.
  for(const first of ['delete','reserve']){
    const actor=newArtist(),before=inspectScope(actor.id,actor.route),g=randomUUID();
    assert.equal(before.integrationId,null);
    assert.equal(before.generation,null);
    const r=reserve(actor.id,actor.route,before,g),d=deletedArtist(actor.id);
    await erasurePair(first==='delete'?d:r,first==='delete'?r:d,first==='delete','whole artist '+first+' wins');
    assert.equal(psql("select count(*) from public.artists where id="+sqlStr(actor.id)+";"),'0');
    if(first==='delete')assert.equal(stage(g),null);
    else {
      const erased=stage(g);
      assert.equal(erased.state,'erased_reserved');assert.equal(erased.account_hash,null);
      assert.equal(erased.expected_integration_id,null);assert.equal(erased.envelope_sha256,digest);
      assert.equal(markWritten(actor.id,g),'t');
      assert.equal(stage(g).state,'abandoned');assert.equal(stage(g).account_hash,null);
      assert.throws(()=>psql(claims+finalize(actor.id,actor.route,before,g)),/55000.*route invalid/);
    }
  }
  // Exact integration erasure vs a written stage's finalization. Opposite
  // lock winners must both leave a terminal (not reusable) stage tombstone.
  for(const first of ['delete','finalize']){
    psql(claims+data);
    const before=inspect(),g=randomUUID();
    assert.ok(before.integrationId);
    psql(claims+reserve(artist,route,before,g));
    assert.equal(markWritten(artist,g),'t');
    const f=finalize(artist,route,before,g),d=deletedIntegration(before.integrationId);
    await erasurePair(first==='delete'?d:f,first==='delete'?f:d,first==='delete','integration '+first+' wins');
    assert.equal(psql("select count(*) from public.artist_integrations where id="+sqlStr(before.integrationId)+";"),'0');
    assert.equal(psql("select count(*) from crm_private.google_contacts_oauth_generations where generation="+sqlStr(g)+";"),'0');
    const erased=stage(g);assert.equal(erased.state,'abandoned');
    assert.equal(erased.account_hash,null);assert.equal(erased.expected_integration_id,null);
    assert.equal(erased.envelope_sha256,null);
  }
  console.log('4/4 additional real whole-artist/reservation and integration/finalization erasure overlaps');

} finally {
  for(const child of processes)child.kill('SIGTERM');
  if(container)spawnSync('docker',['rm','-f',container],{env,timeout:10000,stdio:'ignore'});
}
