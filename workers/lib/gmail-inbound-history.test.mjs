import test from 'node:test';
import assert from 'node:assert/strict';
import {readGmailHistoryPage} from './gmail-inbound-history.js';
const token = 'synthetic-token';
const checkpoint = {start:'90071992547409930',page:null};
const page = {historyId:'90071992547409931'};
const json = value => new Response(JSON.stringify(value));

test('fixed Gmail read-only endpoint with exact cursor and no label filter', async()=>{
  const result = await readGmailHistoryPage(token,checkpoint,async(url,init)=>{
    const parsed = new URL(url);
    assert.equal(parsed.origin,'https://gmail.googleapis.com');
    assert.equal(parsed.pathname,'/gmail/v1/users/me/history');
    assert.equal(parsed.searchParams.get('startHistoryId'),checkpoint.start);
    assert.equal(parsed.searchParams.get('historyTypes'),'messageAdded');
    assert.equal(parsed.searchParams.get('maxResults'),'50');
    assert.equal(parsed.searchParams.has('labelId'),false);
    assert.equal(parsed.searchParams.has('pageToken'),false);
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
    assert.equal(init.headers.authorization,`Bearer ${token}`);
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.body,undefined);
    return json(page);
  });
  assert.deepEqual(result,page);
});
test('continuation encoded as one opaque parameter',async()=>{
  await readGmailHistoryPage(token,{...checkpoint,page:'token&startHistoryId=1'},async(url)=>{
    const params = new URL(url).searchParams;
    assert.equal(params.get('pageToken'),'token&startHistoryId=1');
    assert.deepEqual(params.getAll('startHistoryId'),[checkpoint.start]);
    return json(page);
  });
});
test('malformed checkpoint and token rejected before network',async()=>{
  let calls = 0;
  const fake = async()=>{calls++;return json(page)};
  for (const invalid of [null,{}, {start:1,page:null},{start:'1&x=1',page:null},{...checkpoint,page:''},{...checkpoint,page:'x\n'}])
    await assert.rejects(readGmailHistoryPage(token,invalid,fake),/invalid_checkpoint/);
  await assert.rejects(readGmailHistoryPage('bad\nsecret',checkpoint,fake),/invalid_token/);
  assert.equal(calls,0);
});
test('expired cursor remains distinguishable and provider body stays private',async()=>{
  for (const status of [302,401,403,404,429,503]) {
    await assert.rejects(readGmailHistoryPage(token,checkpoint,async()=>new Response('private error details',{status})),
      e=>e.message==='gmail_history_provider_failed' && e.status===status);
  }
});
test('network failure sanitized',async()=>{
  await assert.rejects(readGmailHistoryPage(token,checkpoint,async()=>{throw new Error('private token')}),
    e=>e.message==='gmail_history_provider_unavailable');
});
test('malformed JSON and non-object responses rejected',async()=>{
  for(const body of ['not json','null','[]','123'])
    await assert.rejects(readGmailHistoryPage(token,checkpoint,async()=>new Response(body)),/invalid_response/);
});
test('response byte limit enforced even without Content-Length',async()=>{
  let canceled=false;
  const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(1024*1024+1))},cancel(){canceled=true}});
  await assert.rejects(readGmailHistoryPage(token,checkpoint,async()=>new Response(stream)),/response_too_large/);
  assert.equal(canceled,true);
});
