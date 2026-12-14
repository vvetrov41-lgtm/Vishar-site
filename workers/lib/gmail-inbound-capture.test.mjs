import test from 'node:test';
import assert from 'node:assert/strict';
import {runGmailInboundCapture} from './gmail-inbound-capture.js';
const artist = 'a1111111-1111-4111-8111-111111111111';
const binding = 'b1111111-1111-4111-8111-111111111111';
const key = 'google_gmail_synthetic';
const address = 'studio@example.test';
const now = Date.parse('2026-01-01T00:00:00Z');
const cp = {start:'100',page:null};
const scope = {artist_id:artist,integration_key:key,mailbox_email:address};
const identity = {binding_id:binding,revision:'0',lease_epoch:'1'};
const claim = {state:'claimed',...scope,...identity,lease_until:'2026-01-01T00:01:00Z',checkpoint:cp};
const page = {historyId:'200',history:[{id:'150',messagesAdded:[{message:{id:'msg1',threadId:'thr1'}}]}]};
function setup(overrides={}) {
  const calls = [];
  const args = {enabled:true,mailbox:{artist_id:artist,integration_key:key,external_account_label:address},
    stored:scope,profile:{emailAddress:address},accessToken:'synthetic-token',now,
    store:{
      claim:async input=>{calls.push(['claim',input]);return claim;},
      commit:async input=>{calls.push(['commit',input]);return 'committed';},
      reportGap:async input=>{calls.push(['gap',input]);return 'recorded';},
    },
    fetchImpl:async(url,init)=>{calls.push(['read',new URL(url).searchParams.get('startHistoryId'),init.method]);return new Response(JSON.stringify(page));},
    ...overrides};
  return {args,calls};
}
test('disabled does not touch store or provider',async()=>{
  const {args,calls}=setup({enabled:false});
  assert.deepEqual(await runGmailInboundCapture(args),{state:'disabled'});
  assert.deepEqual(calls,[]);
});
test('known mailbox and active lease traverse real page transport and planner',async()=>{
  const {args,calls}=setup();
  assert.deepEqual(await runGmailInboundCapture(args),{state:'committed',more:false,candidate_count:1});
  assert.deepEqual(calls,[['claim',scope],['read','100','GET'],['commit',{...identity,expected:cp,next:{start:'200',page:null},candidates:[{message_id:'msg1',thread_id:'thr1'}]}]]);
});
test('wrong artist, integration, profile or token rejects before store',async()=>{
  for(const overrides of [{stored:{...scope,artist_id:binding}},{stored:{...scope,integration_key:'google_gmail_other'}},{profile:{emailAddress:'other@example.test'}},{accessToken:'bad\nvalue'}]){
    const {args,calls}=setup(overrides);
    assert.equal((await runGmailInboundCapture(args)).reason,'mailbox_binding_unverified');
    assert.deepEqual(calls,[]);
  }
});
test('stale/mismatched lease or missing checkpoint cannot touch provider',async()=>{
  for(const overrides of [{artist_id:binding},{integration_key:'google_gmail_other'},{mailbox_email:'other@example.test'},{lease_until:'2025-12-31T23:00:00Z'},{revision:0},{lease_epoch:'0'},{checkpoint:null}]){
    const {args,calls}=setup();args.store.claim=async()=>({...claim,...overrides});
    assert.equal((await runGmailInboundCapture(args)).reason,'invalid_claim');
    assert.deepEqual(calls,[]);
  }
});
test('bootstrap and recovery never jump to profile history',async()=>{
  const {args,calls}=setup({profile:{emailAddress:address,historyId:'999'}});
  args.store.claim=async()=>({state:'reconciliation_required'});
  assert.equal((await runGmailInboundCapture(args)).reason,'reconciliation_required');
  assert.deepEqual(calls,[]);
});
test('expired history is recorded as a fenced gap, not a commit',async()=>{
  const {args,calls}=setup({fetchImpl:async()=>new Response('{}',{status:404})});
  assert.equal((await runGmailInboundCapture(args)).reason,'history_expired');
  assert.deepEqual(calls,[['claim',scope],['gap',{...identity,expected:cp,reason:'history_expired'}]]);
  args.store.reportGap=async()=>{throw new Error('lost receipt')};
  assert.equal((await runGmailInboundCapture(args)).reason,'gap_unconfirmed');
});
test('commit ambiguity stays reviewable and no external content leaks',async()=>{
  const {args,calls}=setup();
  args.store.commit=async()=>{throw new Error('private content')};
  assert.deepEqual(await runGmailInboundCapture(args),{state:'review_required',reason:'commit_unconfirmed'});
  assert.deepEqual(calls,[['claim',scope],['read','100','GET']]);
});

test('repeated provider cursor records one fenced gap and a restored hold performs no provider read',async()=>{
  const {args}=setup(); const active={...claim,checkpoint:{start:'100',page:'continuation_a'}};
  let paused=false,reads=0,gaps=0;
  args.store.claim=async()=>paused ? {state:'reconciliation_required'} : active;
  args.fetchImpl=async()=>{reads++;return Response.json({...page,nextPageToken:'continuation_a'});};
  args.store.commit=async()=>assert.fail('must not advance or save a repeated page');
  args.store.reportGap=async input=>{
    gaps++;
    assert.deepEqual(input,{...identity,expected:active.checkpoint,reason:'continuation_repeated'});
    paused=true;
    return 'recorded';
  };
  assert.equal((await runGmailInboundCapture(args)).reason,'continuation_repeated');
  assert.equal((await runGmailInboundCapture(args)).reason,'reconciliation_required');
  assert.deepEqual([reads,gaps],[1,1]);
});
test('unconfirmed gap, malformed token and temporary provider error never become a committed page',async()=>{
  const {args}=setup(); args.store.claim=async()=>({...claim,checkpoint:{start:'100',page:'continuation_a'}});
  args.store.commit=async()=>assert.fail('must not commit');
  let gaps=0;args.store.reportGap=async()=>{gaps++;throw Error('uncertain');};
  args.fetchImpl=async()=>Response.json({...page,nextPageToken:'continuation_a'});
  assert.equal((await runGmailInboundCapture(args)).reason,'gap_unconfirmed');
  args.fetchImpl=async()=>Response.json({...page,nextPageToken:'invalid whitespace'});
  assert.equal((await runGmailInboundCapture(args)).reason,'invalid_continuation');
  args.fetchImpl=async()=>new Response('{}',{status:503});
  assert.equal((await runGmailInboundCapture(args)).reason,'provider_unavailable');
  assert.equal(gaps,1);
});

test('database continuation hold is visible and does not send a second gap RPC',async()=>{
  const {args}=setup();
  let held=false,reads=0,commits=0;
  const active={...claim,checkpoint:{start:'100',page:'B'}};
  args.store.claim=async()=>held?{state:'reconciliation_required'}:active;
  args.fetchImpl=async()=>{reads++;return Response.json({...page,nextPageToken:'A'});};
  args.store.commit=async p=>{
    commits++;
    assert.deepEqual(p.expected,active.checkpoint);
    assert.deepEqual(p.next,{start:'100',page:'A'});
    held=true;
    return 'continuation_held';
  };
  args.store.reportGap=async()=>assert.fail('SQL already committed the hold');
  assert.deepEqual(await runGmailInboundCapture(args),{state:'review_required',reason:'continuation_held'});
  assert.deepEqual(await runGmailInboundCapture(args),{state:'review_required',reason:'reconciliation_required'});
  assert.deepEqual([reads,commits],[1,1]);
});
