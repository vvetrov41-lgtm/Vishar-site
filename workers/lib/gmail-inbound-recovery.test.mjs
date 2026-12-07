import test from 'node:test';
import assert from 'node:assert/strict';
import {planRecoveryInventory as plan,readRecoveryInventory as read,captureRecoveryInventoryPage as capture} from './gmail-inbound-recovery.js';
const cp={generation:'recovery-1',anchor:'90071992547409931',page:null,phase:'inventory'};
const row={id:'msg1',threadId:'thr1'};
test('inventory includes all labels and spam/trash, no mutable query filter',async()=>{
 const r=await read('synthetic-token',cp,async(url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://gmail.googleapis.com');assert.equal(u.pathname,'/gmail/v1/users/me/messages');
  assert.equal(u.searchParams.get('includeSpamTrash'),'true');assert.equal(u.searchParams.get('maxResults'),'100');assert.equal(u.searchParams.has('q'),false);
  assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');return new Response(JSON.stringify({messages:[row]}));
 });
 assert.deepEqual(r,{messages:[row]});
});
test('continuation holds original anchor and deduplicates references',()=>{
 const p=plan(cp,{messages:[row,row],nextPageToken:'next'});
 assert.deepEqual(p.next,{...cp,page:'next'});assert.deepEqual(p.candidates,[{message_id:'msg1',thread_id:'thr1'}]);
 assert.equal(plan(p.next,{nextPageToken:'next'}).state,'review_required');
});
test('empty terminal page is NOT reconciliation success or a cursor reset',async()=>{
 let committed;
 const result=await capture(cp,{readPage:async()=>({}),commitPage:async p=>{committed=p;return 'committed';}});
 assert.equal(result.reason,'inventory_exhausted_not_reconciled');
 assert.deepEqual(committed.next,{...cp,phase:'inventory_exhausted'});
 assert.equal(plan(committed.next,{}).state,'review_required');
});
test('bad references, conflicting thread, oversized page and invalid anchor cannot advance',()=>{
 for(const r of [{messages:[{id:'x'}]},{messages:[row,{...row,threadId:'thr2'}]},{messages:Array(101).fill(row)},{nextPageToken:''}])assert.equal(plan(cp,r).state,'review_required');
 assert.equal(plan({...cp,anchor:1},{}).state,'review_required');
});
test('lost commit receipt or provider failure remains reviewable',async()=>{
 assert.equal((await capture(cp,{readPage:async()=>({messages:[row]}),commitPage:async()=>{throw Error('lost');}})).reason,'inventory_commit_unconfirmed');
 assert.equal((await capture(cp,{readPage:async()=>{throw Error('provider');},commitPage:async()=>{throw Error('unexpected');}})).reason,'inventory_unavailable');
});
