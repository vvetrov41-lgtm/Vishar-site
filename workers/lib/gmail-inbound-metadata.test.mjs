import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateGmailInboundMetadata as evaluate,inspectGmailInboundReference as inspect} from './gmail-inbound-metadata.js';
const ref={message_id:'msg1',thread_id:'thr1'};
const mailbox='artist@example.test';
const head=(name,value)=>({name,value});
const msg=(headers=[head('From','New sender <new@example.test>'),head('To',mailbox)],labelIds=['INBOX'])=>
 ({id:ref.message_id,threadId:ref.thread_id,labelIds,payload:{headers}});
const check=(m)=>evaluate(m,ref,mailbox);
test('new and unknown sender is eligible without client match',()=>{
 assert.deepEqual(check(msg()),{state:'inbound_verified'});
 assert.deepEqual(check(msg([head('From','new@example.test'),head('Cc',mailbox)],[])),{state:'inbound_verified'});
});
test('verified own drafts/sent are non-inbound; self and conflicting labels remain reviewable',()=>{
 const headers=[head('From',mailbox),head('To','new@example.test')];
 assert.deepEqual(check(msg(headers,['SENT'])),{state:'not_inbound',reason:'verified_own_sent'});
 assert.deepEqual(check(msg(headers,['DRAFT'])),{state:'not_inbound',reason:'verified_own_draft'});
 assert.equal(check(msg([head('From',mailbox),head('To',mailbox)],['SENT'])).state,'review_required');
 assert.equal(check(msg(undefined,['SENT'])).state,'review_required');
});
test('spam/trash, duplicate headers, missing recipient and wrong thread never disappear',()=>{
 for(const m of [msg(undefined,['SPAM']),msg(undefined,['TRASH']),msg([head('From','new@example.test')]),msg([head('From','new@example.test'),head('From','other@example.test'),head('To',mailbox)]),{...msg(),threadId:'wrong'}, {...msg(),labelIds:undefined}])
  assert.equal(check(m).state,'review_required');
});
test('fixed metadata-only transport and no personal data returned',async()=>{
 const result=await inspect({accessToken:'synthetic-token',ref,mailboxEmail:mailbox,fetchImpl:async(url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://gmail.googleapis.com');assert.equal(u.pathname,'/gmail/v1/users/me/messages/msg1');
  assert.equal(u.searchParams.get('format'),'metadata');assert.deepEqual(u.searchParams.getAll('metadataHeaders'),['From','To','Cc','Bcc']);
  assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');return new Response(JSON.stringify(msg()));
 }});
 assert.deepEqual(result,{state:'inbound_verified'});
});
test('missing message, provider errors, malformed refs and oversized response stay reviewable',async()=>{
 for(const status of [404,401,429,503])assert.equal((await inspect({accessToken:'synthetic-token',ref,mailboxEmail:mailbox,fetchImpl:async()=>new Response('private',{status})})).state,'review_required');
 assert.equal((await inspect({accessToken:'synthetic-token',ref,mailboxEmail:mailbox,fetchImpl:async()=>new Response('x'.repeat(65537))})).state,'review_required');
 let called=false;assert.equal((await inspect({accessToken:'synthetic-token',ref:{message_id:'../x',thread_id:'thr1'},mailboxEmail:mailbox,fetchImpl:async()=>{called=true}})).state,'review_required');assert.equal(called,false);
});

test('display-name and comment addresses cannot establish mailbox ownership',()=>{
 for(const to of ['"artist@example.test" <other@example.test>','other@example.test (artist@example.test)','artist@example.test <other@example.test>','group: artist@example.test;']){
  assert.equal(check(msg([head('From','new@example.test'),head('To',to)])).state,'review_required');
 }
 assert.equal(check(msg([head('From','"artist@example.test" <other@example.test>'),head('To','new@example.test')],['SENT'])).state,'review_required');
 assert.equal(check(msg([head('From','"Doe, Jane" <new@example.test>'),head('To','"Studio, London" <artist@example.test>, other@example.test')])).state,'inbound_verified');
 assert.equal(check(msg([head('From','new@example.test'),head('To','artist@example.test,')])).state,'review_required');
});

test('own SENT without a proven external recipient remains reviewable',async()=>{
 for(const headers of [[head('From',mailbox)],[head('From',mailbox),head('To','   '),head('Cc','')],[head('From',mailbox),head('To','bad-address')]]){
  const message=msg(headers,['SENT']);
  assert.equal(check(message).state,'review_required');
  assert.equal((await inspect({accessToken:'synthetic-token',ref,mailboxEmail:mailbox,fetchImpl:async()=>new Response(JSON.stringify(message))})).state,'review_required');
 }
 assert.deepEqual(check(msg([head('From',mailbox),head('To','other@example.test')],['SENT'])),{state:'not_inbound',reason:'verified_own_sent'});
});
