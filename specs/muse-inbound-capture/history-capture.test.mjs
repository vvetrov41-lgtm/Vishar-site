import test from 'node:test';
import assert from 'node:assert/strict';
import {planHistoryPage,captureOnePage} from './history-capture.mjs';
const start = {start:'90071992547409930',page:null};
const record = (id,message='msg_1',thread='thr_1') => ({id,messagesAdded:[{message:{id:message,threadId:thread}}]});
const page = (overrides={})=>({historyId:'90071992547409999',history:[record('90071992547409931')],...overrides});
test('continuation retains original history ID; terminal advances without numeric precision loss',()=>{
  const a=planHistoryPage(start,page({nextPageToken:'token-2'}));
  assert.deepEqual(a.next,{start:start.start,page:'token-2'});
  const b=planHistoryPage(a.next,page({history:[record('90071992547409932','msg_2')]}));
  assert.deepEqual(b.next,{start:'90071992547409999',page:null});
});
test('deduplicates messageAdded; generic history messages do not create candidates',()=>{
  const a=planHistoryPage(start,page({history:[record('90071992547409931'),record('90071992547409932'),{id:'90071992547409933',messages:[{id:'msg_9',threadId:'thr_9'}]}]}));
  assert.deepEqual(a.candidates,[{message_id:'msg_1',thread_id:'thr_1'}]);
});
test('empty terminal history advances safely',()=>{
  const a=planHistoryPage(start,{historyId:'90071992547409931'});
  assert.deepEqual(a.candidates,[]);assert.equal(a.next.start,'90071992547409931');
});
test('invalid or conflicting history cannot produce a checkpoint plan',()=>{
  for(const response of [null,page({historyId:'1'}),page({historyId:123}),page({nextPageToken:''}),page({history:null}),page({history:[record('90071992547409931','msg_1','thr_1'),record('90071992547409932','msg_1','thr_2')]}),page({history:[record('90071992547409932'),record('90071992547409931')]}),page({history:[record('90071992547409931','bad id')]}),page({history:[record('90071992547410000')]})]) assert.equal(planHistoryPage(start,response).state,'review_required');
  assert.equal(planHistoryPage({...start,page:'token-2'},page({nextPageToken:'token-2'})).reason,'continuation_repeated');
});
test('provider 404 and temporary failure do not commit or reset',async()=>{
  let writes=0;
  for(const status of [404,503]){
    const out=await captureOnePage(start,{readPage:async()=>{throw Object.assign(new Error(),{status})},commitPage:async()=>{writes++;return 'committed'}});
    assert.equal(out.reason,status===404?'history_expired':'provider_unavailable');
  }
  assert.equal(writes,0);
});
test('unconfirmed commit cannot advance caller state; replay is safe with atomic store',async()=>{
  let checkpoint=start;const rows=new Map();let failOnce=true;
  const commitPage=async plan=>{
    if (JSON.stringify(checkpoint)!==JSON.stringify(plan.expected))return 'stale';
    for(const item of plan.candidates)rows.set(item.message_id,item.thread_id);
    checkpoint=plan.next;
    if(failOnce){failOnce=false;throw new Error('lost ack')}
    return 'committed';
  };
  const readPage=async()=>page();
  assert.equal((await captureOnePage(start,{readPage,commitPage})).reason,'commit_unconfirmed');
  assert.equal((await captureOnePage(start,{readPage,commitPage})).reason,'commit_unconfirmed');
  assert.equal(rows.size,1);
  assert.equal(checkpoint.start,'90071992547409999');
});
test('one invocation commits only one page',async()=>{
  let calls=0;const result=await captureOnePage(start,{readPage:async()=>{calls++;return page({nextPageToken:'token-2'})},commitPage:async()=> 'committed'});
  assert.deepEqual(result,{state:'committed',more:true,candidate_count:1});assert.equal(calls,1);
});
