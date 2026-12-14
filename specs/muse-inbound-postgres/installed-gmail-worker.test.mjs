// Current Worker/store against the installed public RPCs, in a rollback-only
// synthetic local database transaction. No real fetch, credentials or provider.
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {runScheduledGmailInboundCapture} from '../../workers/lib/gmail-inbound-store.js';

assert.equal(process.env.MUSE_INBOUND_LOCAL_CI,'true');
assert(!existsSync('supabase/.temp/project-ref'),'linked project forbidden');
const literal=v=>v===null?'null':`convert_from(decode('${Buffer.from(String(v)).toString('hex')}','hex'),'UTF8')`;
const artist='a1111111-1111-4111-8111-111111111111';
const account=randomUUID(),binding=randomUUID(),integration=randomUUID();
const key='google_gmail_synthetic_'+integration.replaceAll('-','');
const email='installed-worker@example.test';
const mailbox={artist_id:artist,integration_key:key,external_account_label:email};
const stored={artist_id:artist,integration_key:key,mailbox_email:email};
const env={VISHAR_ENVIRONMENT:'production',GMAIL_READ_ENABLED:'true',GMAIL_INBOUND_CAPTURE_ENABLED:'true'};
const specs={
 service_claim_muse_gmail_page:[['p_artist','uuid'],['p_integration_key','text'],['p_mailbox_email','text']],
 service_finish_muse_gmail_page:[['p_binding','uuid'],['p_revision','bigint'],['p_epoch','bigint'],['p_cursor','text'],['p_page','text'],['p_next_cursor','text'],['p_next_page','text'],['p_refs','jsonb']],
 service_record_muse_gmail_gap:[['p_binding','uuid'],['p_revision','bigint'],['p_epoch','bigint'],['p_cursor','text'],['p_page','text']],
};

test('current scheduled Gmail Worker and store against installed RPCs',async()=>{
 const p=spawn('psql',['-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],{env:{PATH:process.env.PATH,PGPASSWORD:'postgres',PGCONNECT_TIMEOUT:'5'},stdio:['pipe','pipe','pipe']});
 let pending,seq=0,stderr='';
 const fail=e=>{if(pending){const q=pending;pending=null;clearTimeout(q.timer);q.reject(e);}};
 p.stderr.on('data',s=>{stderr=(stderr+s).slice(-2000);});
 p.on('error',fail);p.on('exit',code=>fail(Error('local psql exited '+code+' '+stderr)));
 createInterface({input:p.stdout}).on('line',line=>{
   if(!pending)return;
   if(line===pending.marker){const q=pending;pending=null;clearTimeout(q.timer);q.resolve(q.lines);}
   else pending.lines.push(line);
 });
 const query=sql=>new Promise((resolve,reject)=>{
   assert(!pending);const marker='GMAIL_INSTALLED_'+(++seq);
   const timer=setTimeout(()=>{fail(Error('local SQL timeout'));p.kill();},12000);
   pending={marker,timer,lines:[],resolve,reject};p.stdin.write(sql+'\n\\echo '+marker+'\n');
 });
 const scalar=async sql=>{const rows=await query(sql);assert.equal(rows.length,1);return rows[0];};
 const calls=[];let reads=0,loseCommit=false;
 const rpc=async(name,args)=>{
   assert(Object.hasOwn(specs,name));const fields=specs[name];
   assert.deepEqual(Object.keys(args).sort(),fields.map(x=>x[0]).sort());
   calls.push(name);
   const values=fields.map(([k,t])=>literal(t==='jsonb'?JSON.stringify(args[k]):args[k])+'::'+t);
   const value=await scalar(`set local role service_role; select public.${name}(${values.join(',')}); reset role;`);
   if(loseCommit&&name==='service_finish_muse_gmail_page'){loseCommit=false;throw Error('synthetic lost receipt');}
   return name==='service_claim_muse_gmail_page'?JSON.parse(value):value;
 };
 const added=(id,msg)=>({id,messagesAdded:[{message:{id:msg,threadId:'thread1'}}]});
 const page=(historyId,nextPageToken,history)=>({historyId,...(nextPageToken===null?{}:{nextPageToken}),history});
 const tick=async(start,token,response,override=env)=>runScheduledGmailInboundCapture({env:override,mailbox,stored,profile:{emailAddress:email},accessToken:'synthetic-token',remaining:3,rpc,fetchImpl:async(url,init)=>{
   reads++;assert(response,'unexpected provider read');const u=new URL(url);
   assert.equal(u.origin,'https://gmail.googleapis.com');assert.equal(u.pathname,'/gmail/v1/users/me/history');
   assert.equal(u.searchParams.get('startHistoryId'),start);assert.equal(u.searchParams.get('pageToken'),token);assert.equal(init.method,'GET');
   return response instanceof Response?response:Response.json(response);
 }});
 const state=async()=>JSON.parse(await scalar(`select jsonb_build_object('cursor',cursor,'page',page,'revision',revision,'gap',gap,'digests',cardinality(history_token_digests),'messages',(select count(*) from muse_inbound.messages where account_id='${account}')) from muse_inbound.bindings where id='${binding}';`));
 try{
   assert.equal(await scalar("select current_database()||':'||current_user;"),'postgres:postgres');
   await query(`begin; set local statement_timeout=8000; set local request.jwt.claims='{"role":"service_role"}';
   insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values ('${integration}','${artist}','email','google','${key}','{}',true,'${email}');
   insert into muse_inbound.accounts values ('${account}','${artist}','gmail','synthetic-${account}');
   insert into muse_inbound.bindings(id,account_id,active,cursor,lease_epoch,lease_until) values ('${binding}','${account}',true,'100',1,clock_timestamp()-interval '1 second');
   insert into muse_inbound.gmail_routes values ('${binding}','${integration}','${email}');`);
   assert.equal(await scalar("select (not has_function_privilege('authenticated','public.service_claim_muse_gmail_page(uuid,text,text)','execute') and not has_function_privilege('anon','public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','execute') and not has_table_privilege('service_role','muse_inbound.bindings','UPDATE'))::text;"),'true');
   assert.deepEqual(await tick(null,null,null,{...env,GMAIL_INBOUND_CAPTURE_ENABLED:'false'}),{state:'disabled'});assert.equal(calls.length,0);assert.equal(reads,0);
   assert.deepEqual(await tick('100',null,page('200','A',[added('150','msg1')])),{state:'committed',more:true,candidate_count:1});
   assert.deepEqual(await tick('100','A',page('200','B',[added('151','msg1')])),{state:'committed',more:true,candidate_count:1});
   assert.deepEqual(await tick('100','B',page('200','A',[added('152','msg2')])),{state:'review_required',reason:'continuation_held'});
   assert.deepEqual(await state(),{cursor:'100',page:'B',revision:3,gap:true,digests:2,messages:1});
   const before=reads;
   assert.deepEqual(await tick(null,null,null),{state:'review_required',reason:'reconciliation_required'});assert.equal(reads,before);
   assert.equal(calls.filter(x=>x==='service_record_muse_gmail_gap').length,0,'hold must not write a second gap');
   // Reset ONLY the fixture inside the rolled-back transaction, not a recovery API.
   await query(`update muse_inbound.bindings set gap=false,page='',history_token_digests='{}',lease_until=clock_timestamp()-interval '1 second' where id='${binding}';`);
   loseCommit=true;
   assert.deepEqual(await tick('100',null,page('300',null,[added('250','msg3')])),{state:'review_required',reason:'commit_unconfirmed'});
   assert.deepEqual(await state(),{cursor:'300',page:'',revision:4,gap:false,digests:0,messages:2});
   assert.deepEqual(await tick('300',null,new Response('{}',{status:404})),{state:'review_required',reason:'history_expired'});
   assert.deepEqual(await state(),{cursor:'300',page:'',revision:5,gap:true,digests:0,messages:2});
   assert.equal(calls.filter(x=>x==='service_record_muse_gmail_gap').length,1);
   await query('rollback;');
   console.log('Installed current Gmail Worker/RPC PASS: default-off, durable cycle hold, deduplication, lost receipt, expiry and ACL');
 }finally{
   p.stdin.end('\\q\n');const timer=setTimeout(()=>p.kill(),2000);timer.unref();
 }
});
