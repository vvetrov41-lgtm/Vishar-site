// Disposable CI database only. Actual pinned Worker recovery transport,
// planner and orchestration; provider responses are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runRecoveryCatchupPage} from '../../workers/lib/gmail-recovery-catchup.js';
if(process.env.MUSE_INBOUND_LOCAL_CI!=='true'||!process.env.MUSE_GMAIL_CHECKOUT)throw Error('local CI only');
const {readRecoveryInventory,captureRecoveryInventoryPage}=await import(pathToFileURL(resolve(process.env.MUSE_GMAIL_CHECKOUT,'workers/lib/gmail-inbound-recovery.js')).href);
const binding='f1556000-0000-4000-8000-000000000003';
const generation='f1556000-0000-4000-8000-000000000004';
const account='f1556000-0000-4000-8000-000000000002';
const integration='f1556000-0000-4000-8000-000000000001';
function sql(query,vars={}){
 const args=['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres'];
 for(const [k,v] of Object.entries(vars))args.push('-v',k+'='+String(v));
 return execFileSync('psql',args,{input:query,encoding:'utf8',env:{PATH:process.env.PATH,PGPASSWORD:'postgres'},timeout:15000}).trim();
}
const args={binding,generation,account,integration};
function readState(){
 return JSON.parse(sql("select jsonb_build_object('normal_cursor',b.cursor,'normal_page',b.page,'gap',b.gap,'phase',r.phase,'revision',r.revision,'page',r.page,'count',(select count(*) from muse_inbound.messages where account_id=b.account_id)) from muse_inbound.bindings b join muse_inbound.recovery_inventory r on r.binding_id=b.id where b.id=:'binding';",args));
}
function claim(){
 return JSON.parse(sql("select muse_inbound.claim_recovery_inventory(:'binding');",args));
}
function commit(c,p){
 return sql("select muse_inbound.commit_recovery_inventory(:'binding',:'generation',:'revision',:'epoch',:'anchor',nullif(:'page',''),nullif(:'next',''),:'refs'::jsonb);",{...args,revision:c.revision,epoch:c.epoch,anchor:p.expected.anchor,page:p.expected.page??'',next:p.next.page??'',refs:JSON.stringify(p.candidates)});
}
async function tick(fetchImpl,loseReceipt=false){
 const c=claim();
 assert.equal(c.state,'claimed');
 return captureRecoveryInventoryPage(c.checkpoint,{
  readPage:checkpoint=>readRecoveryInventory('synthetic-token',checkpoint,fetchImpl),
  commitPage:async p=>{const result=commit(c,p);if(loseReceipt)throw Error('synthetic lost receipt');return result;}
 });
}
const page=(messages,nextPageToken)=>new Response(JSON.stringify({messages,...(nextPageToken?{nextPageToken}:{})}));
const ref=(id,threadId)=>({id,threadId});
test('pinned Worker inventory and installed PostgreSQL recover without resetting a gap',async()=>{
 assert.equal(sql("select count(*) from muse_inbound.accounts;"),'0');
 assert.equal(sql("select count(*) from muse_inbound.recovery_inventory;"),'0');
 // No hosted database or secrets. The enclosing workflow resets/discards the
 // entire local database after this test, including all synthetic fixtures.
 const fixture=readFileSync(new URL('recovery-inventory-test.sql',import.meta.url),'utf8');
 const setup=fixture.slice(fixture.indexOf("select set_config"),fixture.indexOf("do $$"));
 assert.ok(setup.includes('synthetic-recovery'));
 sql('begin;\n'+setup+'\ncommit;');
 assert.equal(sql("select muse_inbound.start_recovery_inventory(:'binding',:'generation','200');",args),'started');
 const first=await tick(async(url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://gmail.googleapis.com');
  assert.equal(u.searchParams.get('includeSpamTrash'),'true');assert.equal(u.searchParams.has('q'),false);
  assert.equal(u.searchParams.has('pageToken'),false);assert.equal(init.method,'GET');
  return page([ref('msg1','thr1')],'next-a');
 });
 assert.equal(first.state,'committed');assert.equal(first.more,true);
 assert.deepEqual(readState(),{normal_cursor:'100',normal_page:'old',gap:true,phase:'inventory',revision:1,page:'next-a',count:1});
 const lost=await tick(async url=>{
  assert.equal(new URL(url).searchParams.get('pageToken'),'next-a');
  return page([ref('msg1','thr1'),ref('msg2','thr2')],'next-b');
 },true);
 assert.equal(lost.reason,'inventory_commit_unconfirmed');
 assert.equal(readState().revision,2);assert.equal(readState().count,2);
 const terminal=await tick(async url=>{
  assert.equal(new URL(url).searchParams.get('pageToken'),'next-b');
  return page([ref('msg2','thr2')]);
 });
 assert.equal(terminal.reason,'inventory_exhausted_not_reconciled');
 assert.deepEqual(readState(),{normal_cursor:'100',normal_page:'old',gap:true,phase:'inventory_exhausted',revision:3,page:'',count:2});
 assert.equal(claim().reason,'inventory_exhausted_not_reconciled');
 const normal=JSON.parse(sql("select muse_inbound.claim_gmail_page('a1111111-1111-4111-8111-111111111111',:'account');",args));
 assert.equal(normal.state,'reconciliation_required');
 // Install private rollback-only catch-up candidate on this disposable DB.
 sql(readFileSync(new URL('recovery-catchup.sql',import.meta.url),'utf8'));
 const store={
  claim:async()=>JSON.parse(sql("select muse_inbound.claim_recovery_catchup(:'binding',:'generation');",args)),
  commit:async p=>sql("select muse_inbound.commit_recovery_catchup(:'binding',:'generation',:'revision',:'epoch',:'cursor',nullif(:'page',''),:'next_cursor',nullif(:'next_page',''),:'refs'::jsonb);",{...args,revision:p.revision,epoch:p.epoch,cursor:p.expected.start,page:p.expected.page??'',next_cursor:p.next.start,next_page:p.next.page??'',refs:JSON.stringify(p.candidates)}),
  expired:async p=>sql("select muse_inbound.record_recovery_catchup_expired(:'binding',:'generation',:'revision',:'epoch',:'cursor',nullif(:'page',''));",{...args,revision:p.revision,epoch:p.epoch,cursor:p.expected.start,page:p.expected.page??''})
 };
 const config={enabled:true,bindingId:binding,generation,accessToken:'synthetic-token',store};
 const changes=(historyId,history,nextPageToken)=>new Response(JSON.stringify({historyId,history,...(nextPageToken?{nextPageToken}:{})}));
 const c1=await runRecoveryCatchupPage({...config,fetchImpl:async url=>{
  const u=new URL(url);assert.equal(u.pathname,'/gmail/v1/users/me/history');assert.equal(u.searchParams.get('startHistoryId'),'200');assert.equal(u.searchParams.has('pageToken'),false);
  return changes('240',[{id:'210',messagesAdded:[{message:ref('msg2','thr2')},{message:ref('msg3','thr3')}]}],'catch-next');
 }});
 assert.equal(c1.state,'committed');assert.equal(c1.more,true);
 const c2=await runRecoveryCatchupPage({...config,fetchImpl:async url=>{
  const u=new URL(url);assert.equal(u.searchParams.get('startHistoryId'),'200');assert.equal(u.searchParams.get('pageToken'),'catch-next');
  return changes('240',[{id:'230',messagesAdded:[{message:ref('msg4','thr4')}]}]);
 }});
 assert.deepEqual(c2,{state:'review_required',reason:'awaiting_review'});
 assert.equal(readState().count,4);assert.equal(readState().normal_cursor,'100');assert.equal(readState().gap,true);
 assert.equal(sql("select cursor from muse_inbound.recovery_catchup where generation=:'generation';",args),'240');
 assert.equal((await runRecoveryCatchupPage({...config,fetchImpl:async()=>assert.fail('terminal page fetched again')})).reason,'awaiting_review');
 // Separate synthetic artist and generation: the canonical schema permits only
 // one enabled email integration per artist. Keep the first gap intact.
 const second={binding:'f1556000-0000-4000-8000-000000000014',generation:'f1556000-0000-4000-8000-000000000015',account:'f1556000-0000-4000-8000-000000000016',integration:'f1556000-0000-4000-8000-000000000017'};
 sql("insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values(:'integration','a2222222-2222-4222-8222-222222222222','email','google','google_gmail_expired_synthetic','{}',true,'expired@example.test'); select muse_inbound.enroll_gmail_initial('a2222222-2222-4222-8222-222222222222','google_gmail_expired_synthetic','expired@example.test','synthetic-expired-subject','300',:'account',:'binding',:'generation');",second);
 sql("select muse_inbound.claim_recovery_inventory(:'binding');",second);
 sql("select muse_inbound.commit_recovery_inventory(:'binding',:'generation',0,1,'300',null,null,'[]');",second);
 const expiredStore={
  claim:async()=>JSON.parse(sql("select muse_inbound.claim_recovery_catchup(:'binding',:'generation');",second)),
  commit:async()=>assert.fail('expired page committed'),
  expired:async p=>sql("select muse_inbound.record_recovery_catchup_expired(:'binding',:'generation',:'revision',:'epoch',:'cursor',nullif(:'page',''));",{...second,revision:p.revision,epoch:p.epoch,cursor:p.expected.start,page:p.expected.page??''})
 };
 const expiredConfig={...config,bindingId:second.binding,generation:second.generation,store:expiredStore};
 assert.equal((await runRecoveryCatchupPage({...expiredConfig,fetchImpl:async()=>new Response('synthetic expired',{status:404})})).reason,'history_expired');
 assert.equal(sql("select state from muse_inbound.recovery_catchup where generation=:'generation';",second),'history_expired');
 assert.equal((await runRecoveryCatchupPage({...expiredConfig,fetchImpl:async()=>assert.fail('expired history fetched again')})).reason,'history_expired');
 assert.equal(sql("select gap from muse_inbound.bindings where id=:'binding';",second),'t');
});
