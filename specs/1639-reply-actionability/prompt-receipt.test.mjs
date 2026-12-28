import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {projectClientStateInput} from '../../workers/lib/crm-agent.js';
import {projectedTimelineReceipt,captureReplyEvent,recordReplyEvent} from './prompt-receipt.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const time='2026-12-13T09:00:00+00:00';
const row=(text,direction='inbound',source='communication')=>({source,direction,text,occurred_at:time});
const input=(timeline,extra={})=>({client:{full_name:'Synthetic'},artist:{display_name:'Synthetic'},timeline,crm_facts:{},...extra});
const projected=x=>projectClientStateInput(x);
test('actual projection receipt matches whole Unicode text without disclosing it',async()=>{
  const text='Fine thanks 👍🏽',p=projected(input([row(text),row('How is it healing?','outbound')]));
  const receipt=await projectedTimelineReceipt(p);
  assert.equal(receipt[0].sha256,hash(text));assert.equal(receipt[1].position,2);
  assert.equal(JSON.stringify(receipt).includes(text),false);
});
test('real projection truncation cannot match full source digest',async()=>{
  const text='a'.repeat(1000)+'?';
  const receipt=await projectedTimelineReceipt(projected(input([row(text)])));
  assert.equal(receipt[0].sha256,hash(text.slice(0,1000)));
  assert.notEqual(receipt[0].sha256,hash(text));
});
test('actual budget trimming is reflected in receipt, no invented old turn',async()=>{
  const timeline=Array.from({length:20},(_,i)=>row(String(i).padEnd(1000,'x')));
  const p=projected(input(timeline));
  const receipt=await projectedTimelineReceipt(p);
  assert.ok(receipt.length<20);
  const items=JSON.parse(p).untrusted_crm_data.timeline;
  assert.equal(receipt.length,items.length);
  assert.equal(receipt[0].sha256,hash(items[0].text));
  assert.notEqual(receipt[0].sha256,hash(timeline[0].text));
});
test('metadata-only or missing text is never falsely hashed as complete',async()=>{
  const receipt=await projectedTimelineReceipt(projected(input([{source:'gmail_thread',occurred_at:time}])));
  assert.equal(receipt[0].sha256,null);
});
test('malformed envelope rejected',async()=>{
  for (const x of [null,'no','{}','{"untrusted_crm_data":{"timeline":[]}}',JSON.stringify({untrusted_crm_data:{timeline:[{source:'communication',direction:'other',occurred_at:time,text:'a'}]}})]) assert.equal(await projectedTimelineReceipt(x),null);
});
test('duplicate-looking messages keep separate positions for server identity check',async()=>{
  const receipt=await projectedTimelineReceipt(projected(input([row('Same'),row('Same')])));
  assert.equal(receipt[0].sha256,receipt[1].sha256);assert.notEqual(receipt[0].position,receipt[1].position);
});
test('capture receives only digest receipt, job and lease',async()=>{
  const calls=[];const rpc=async(n,a)=>{calls.push([n,a]);return {status:'captured',capture_id:'receipt'}};
  const result=await captureReplyEvent(rpc,{job_id:'job',lease_token:'lease'},projected(input([row('Private synthetic text')])));
  assert.equal(result,'receipt');assert.equal(calls[0][0],'service_capture_reply_event_v1');
  assert.equal(JSON.stringify(calls).includes('Private synthetic text'),false);
});
test('failed capture leaves no authority',async()=>{
  const job={job_id:'job',lease_token:'lease'},p=projected(input([row('Text')]));
  assert.equal(await captureReplyEvent(async()=>({status:'not_admitted'}),job,p),null);
  assert.equal(await captureReplyEvent(async()=>{throw Error('unavailable')},job,p),null);
});
test('record requires explicit successful completion, capture and known classification',async()=>{
  let calls=0;const rpc=async()=>{calls++;return {status:'recorded'}};
  for(const [id,status,state] of [[null,'succeeded','no_reply_needed'],['r','stale','no_reply_needed'],['r',undefined,'no_reply_needed'],['r','succeeded','unclear']]) {
    assert.equal((await recordReplyEvent(rpc,{job_id:'j'},id,{status},state)).status,'not_admitted');
  }
  assert.equal(calls,0);
  assert.equal((await recordReplyEvent(rpc,{job_id:'j'},'r',{status:'succeeded'},'no_reply_needed')).status,'recorded');
  assert.equal(calls,1);
});
