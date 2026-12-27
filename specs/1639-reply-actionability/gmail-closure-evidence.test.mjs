import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildGmailReplyEvidence,gmailClosureEligible} from './gmail-closure-evidence.mjs';
const scope={artist:'artist-a',client:'client-a',integration:'gmail-a',binding:'binding-v1'};
const mailbox='studio@example.test',clientEmail='client@example.test',threadId='thread0001';
const mk=(id,direction,text,time)=>({id,threadId,internalDate:String(time),labelIds:direction==='outbound'?['SENT']:['INBOX'],
  payload:{mimeType:'text/plain',headers:[{name:'From',value:direction==='outbound'?mailbox:clientEmail},
    {name:'To',value:direction==='outbound'?clientEmail:mailbox},{name:'Content-Type',value:'text/plain; charset=UTF-8'}],
    body:{size:Buffer.byteLength(text),data:Buffer.from(text).toString('base64url')}}});
const fixture=()=>({scope,mailbox,clientEmail,thread:{id:threadId,messages:[
  mk('message0001','outbound','See you next week.',1760000000000),mk('message0002','inbound','Thank you 👍🏽',1760000001000)]}});
const proof=async()=>{const evidence=await buildGmailReplyEvidence(fixture());assert.ok(evidence);
  return {evidence,snapshot:{...evidence,committed:true,direction:'inbound'},
    decision:{...evidence,state:'no_reply_needed',source:'classifier'},
    promptReceipt:{message:evidence.message,prior:evidence.prior,messageDigest:evidence.messageDigest,priorDigest:evidence.priorDigest},
    operatorRequiresReply:false};};
test('exact bilateral plain message produces private digest-only receipt',async()=>{const x=await proof();
  assert.ok(gmailClosureEligible(x));assert.equal(x.evidence.message,'message0002');
  assert.equal(JSON.stringify(x.evidence).includes('Thank you'),false);});
for(const [label,mutate] of [
 ['truncated inline bytes',x=>x.thread.messages[1].payload.body.size++],
 ['long message',x=>{x.thread.messages[1]=mk('message0002','inbound','x'.repeat(1001),1760000001000)}],
 ['attachment',x=>x.thread.messages[1].payload.body.attachmentId='attachment'],
 ['multipart',x=>x.thread.messages[1].payload.parts=[{mimeType:'text/html'}]],
 ['quoted reply',x=>{x.thread.messages[1]=mk('message0002','inbound','Thanks\n> Can you move it?',1760000001000)}],
 ['group recipient',x=>x.thread.messages[1].payload.headers.push({name:'Cc',value:'other@example.test'})],
 ['mismatched thread',x=>x.thread.messages[1].threadId='otherthread'],
 ['wrong mailbox',x=>x.mailbox='other@example.test'],
 ['equal timestamps',x=>x.thread.messages[1].internalDate=x.thread.messages[0].internalDate],
 ['duplicate message',x=>x.thread.messages[1].id=x.thread.messages[0].id],
 ['draft',x=>x.thread.messages[1].labelIds.push('DRAFT')],
 ['unresolved second inbound',x=>x.thread.messages.push(mk('message0003','inbound','Can you move Friday?',1760000002000))],
 ['latest outbound',x=>x.thread.messages.push(mk('message0003','outbound','Yes.',1760000002000))],
 ['unknown binding',x=>x.scope={...scope,binding:null}],
])test('reject '+label,async()=>{const x=fixture();mutate(x);assert.equal(await buildGmailReplyEvidence(x),null);});
for(const [label,mutate] of [
 ['old binding',x=>x.snapshot.binding='binding-v2'],
 ['other thread',x=>x.snapshot.thread='thread0002'],
 ['other message same timestamp',x=>x.snapshot.message='message0003'],
 ['uncommitted snapshot',x=>x.snapshot.committed=false],
 ['timestamp-only legacy snapshot',x=>x.snapshot={occurredAt:x.evidence.occurredAt,direction:'inbound'}],
 ['changed context',x=>x.snapshot.revision='0'.repeat(64)],
 ['wrong artist',x=>x.decision.artist='artist-b'],
 ['truncated model prompt',x=>x.promptReceipt.messageDigest='0'.repeat(64)],
 ['prior absent from prompt',x=>x.promptReceipt.prior=null],
 ['unknown classifier state',x=>x.decision.state='unclear'],
 ['operator requires reply',x=>x.operatorRequiresReply=true],
 ['operator evidence unknown',x=>x.operatorRequiresReply=null],
])test('closure not eligible: '+label,async()=>{const x=await proof();mutate(x);assert.equal(gmailClosureEligible(x),false);});
