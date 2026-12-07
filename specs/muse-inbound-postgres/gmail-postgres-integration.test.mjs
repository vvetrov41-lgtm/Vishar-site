// Integration test only. Runs against disposable CI Postgres, never hosted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const workerRoot=process.env.MUSE_GMAIL_CHECKOUT;
if(!workerRoot) throw new Error('pinned worker checkout required');
if(process.env.MUSE_INBOUND_LOCAL_CI!=='true') throw new Error('local CI only');
const {runGmailInboundCapture}=await import(pathToFileURL(resolve(workerRoot,'workers/lib/gmail-inbound-capture.js')).href);
const artist='20000000-0000-0000-0000-000000000001';
const account='10000000-0000-0000-0000-000000000001';
const binding='30000000-0000-0000-0000-000000000001';
const mailbox={artist_id:artist,integration_key:'google_gmail_synthetic',external_account_label:'studio@example.test'};
const scope={artist_id:artist,integration_key:mailbox.integration_key,mailbox_email:mailbox.external_account_label};

function sql(query,vars={}){
  const args=['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres'];
  for(const [k,v] of Object.entries(vars)) args.push('-v',k+'='+String(v));
  return execFileSync('psql',args,{input:query,encoding:'utf8',env:{PATH:process.env.PATH,PGPASSWORD:'postgres'},timeout:15000}).trim();
}
function setup(){
  sql(readFileSync(new URL('queue-candidate.sql',import.meta.url),'utf8'));
  sql(readFileSync(new URL('gmail-lease-candidate.sql',import.meta.url),'utf8'));
  sql("insert into muse_inbound_candidate.accounts values (:'account',:'artist','gmail','synthetic-account'); insert into muse_inbound_candidate.bindings(id,account_id,active,cursor,lease_epoch,lease_until) values (:'binding',:'account',true,'100',1,clock_timestamp()-interval '1 second');",{account,artist,binding});
}
function state(){
  return JSON.parse(sql("select jsonb_build_object('cursor',cursor,'page',page,'revision',revision,'gap',gap,'messages',(select count(*) from muse_inbound_candidate.messages)) from muse_inbound_candidate.bindings where id=:'binding';",{binding}));
}
function makeStore(){
  // This is a local psql harness, NOT the future runtime RPC or auth layer.
  // No OAuth token or message body is accepted by any store method.
  return {
    claim:async s=>{
      assert.deepEqual(s,scope);
      const result=JSON.parse(sql("select muse_inbound_candidate.claim_gmail_page(:'artist',:'account');",{artist,account}));
      return result.state==='claimed'?{...result,...scope}:result;
    },
    commit:async p=>sql("select muse_inbound_candidate.finish_gmail_page(:'binding',:'revision',:'epoch',:'cursor',:'page',:'next_cursor',:'next_page',:'refs'::jsonb);",
      {binding:p.binding_id,revision:p.revision,epoch:p.lease_epoch,cursor:p.expected.start,page:p.expected.page??'',next_cursor:p.next.start,next_page:p.next.page??'',refs:JSON.stringify(p.candidates)}),
    reportGap:async p=>{
      assert.equal(p.reason,'history_expired');
      return sql("select muse_inbound_candidate.record_gmail_gap(:'binding',:'revision',:'epoch',:'cursor',:'page');",
        {binding:p.binding_id,revision:p.revision,epoch:p.lease_epoch,cursor:p.expected.start,page:p.expected.page??''});
    }
  };
}
async function tick(fetchImpl,store=makeStore()){
  return runGmailInboundCapture({enabled:true,mailbox,stored:scope,
    profile:{emailAddress:scope.mailbox_email},accessToken:'synthetic-token',
    store,fetchImpl,now:Date.now()});
}
const page=(historyId,extra={})=>({historyId,...extra});
const added=(id,msg='msg1',thread='thr1')=>({id,messagesAdded:[{message:{id:msg,threadId:thread}}]});
const response=obj=>new Response(JSON.stringify(obj));

test('actual Worker capture + actual Postgres: continuation, replay, lost receipt, gap and fencing',async()=>{
  let installed=false;
  try{
    // Refuse a pre-existing schema instead of deleting arbitrary local data.
    assert.equal(sql("select count(*) from pg_namespace where nspname='muse_inbound_candidate';"),'0');
    installed=true;
    setup();
    const first=await tick(async(url,init)=>{
      const u=new URL(url);
      assert.equal(u.origin,'https://gmail.googleapis.com');
      assert.equal(u.searchParams.get('startHistoryId'),'100');
      assert.equal(init.method,'GET');
      return response(page('200',{history:[added('150')],nextPageToken:'next'}));
    });
    assert.deepEqual(first,{state:'committed',more:true,candidate_count:1});
    assert.deepEqual(state(),{cursor:'100',page:'next',revision:1,gap:false,messages:1});
    const next=await tick(async url=>{
      const u=new URL(url);
      assert.equal(u.searchParams.get('startHistoryId'),'100');
      assert.equal(u.searchParams.get('pageToken'),'next');
      return response(page('200',{history:[added('151')]}));
    });
    assert.deepEqual(next,{state:'committed',more:false,candidate_count:1});
    assert.deepEqual(state(),{cursor:'200',page:'',revision:2,gap:false,messages:1});
    const store=makeStore(),commit=store.commit;
    store.commit=async p=>{assert.equal(await commit(p),'committed');throw new Error('synthetic lost acknowledgement');};
    assert.deepEqual(await tick(async()=>response(page('300',{history:[added('250','msg2','thr2')]})),store),{state:'review_required',reason:'commit_unconfirmed'});
    assert.deepEqual(state(),{cursor:'300',page:'',revision:3,gap:false,messages:2});
    assert.deepEqual(await tick(async url=>{
      assert.equal(new URL(url).searchParams.get('startHistoryId'),'300');
      return new Response('{}',{status:404});
    }),{state:'review_required',reason:'history_expired'});
    assert.deepEqual(state(),{cursor:'300',page:'',revision:4,gap:true,messages:2});
    let called=false;
    assert.deepEqual(await tick(async()=>{called=true;throw new Error('must not fetch');}),{state:'review_required',reason:'reconciliation_required'});
    assert.equal(called,false);
  } finally {
    if(installed) sql('drop schema if exists muse_inbound_candidate cascade;');
  }
});
