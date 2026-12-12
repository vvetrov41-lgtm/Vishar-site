import test from 'node:test';
import assert from 'node:assert/strict';
import { admitMuseBatch, INSERT, READ } from './muse-admission-adapter-candidate.mjs';
import { validateMuseBatch } from './muse-data-provider-candidate.mjs';
const nowMs = Date.parse('2026-12-06T18:00:00.000Z');
const credential = 'synthetic-opaque-token-for-admission-test';
const policy = {account_ref:'pilot-ig',period_start:'2026-11-29',period_end:'2026-12-06',period_end_at:'2026-12-06T00:00:00.000Z',timezone:'Europe/London',source_surface:'instagram_insights',coverage:'all_distribution',definitions:{views:'views-v1',accounts_reached:'reach-v1'}};
const grant = {provider:'muse',artist:'synthetic-artist',account:'synthetic-account',active:true,permission:'muse:admit',expires_at:nowMs+1,policy};
const input = {v:1,batch_id:'muse-batch-11111111-1111-4111-8111-111111111111',account_ref:policy.account_ref,period_start:policy.period_start,period_end:policy.period_end,timezone:policy.timezone,source_surface:policy.source_surface,coverage:policy.coverage,observed_at:'2026-12-06T17:00:00.000Z',observations:[
{metric:'views',definition_id:'views-v1',unit:'count',status:'observed',value:0,reason:null,evidence_ref:'sha256:'+'a'.repeat(64)},
{metric:'accounts_reached',definition_id:'reach-v1',unit:'count',status:'unavailable',value:null,reason:'not_shown',evidence_ref:null}]};
const rid = '11111111-1111-4111-8111-111111111111';
const next = '22222222-2222-4222-8222-222222222222';
const canonical = validateMuseBatch(input,policy,nowMs).canonical;
const mock = (outcome) => {
 const calls=[];
 return {calls,db:{prepare(sql){return {bind(...params){return {sql,params}}}},async batch(statements){calls.push(statements);return typeof outcome==='function'?outcome(statements):outcome;}}};
};
const response = (created=true,saved=rid) => [{success:true,results:created?[{receipt_id:rid}]:[]},{success:true,results:[{receipt_id:saved,canonical}]}];
const opts = m => ({credential,input,resolveGrant:async token=>token===credential?grant:null,db:m.db,nowMs,readNowMs:()=>nowMs,newReceiptId:()=>rid});
test('admission binds only server scope and canonical bytes; replay retains receipt',async()=>{
 const m=mock(response());
 assert.deepEqual(await admitMuseBatch(opts(m)),{status:201,body:{receipt_id:rid}});
 assert.deepEqual(m.calls,[[{sql:INSERT,params:['muse',grant.artist,grant.account,input.batch_id,rid,canonical]},{sql:READ,params:['muse',grant.artist,grant.account,input.batch_id]}]]);
 const replay=mock(response(false));
 const reversed={...input,observations:[...input.observations].reverse()};
 assert.deepEqual(await admitMuseBatch({...opts(replay),input:reversed,newReceiptId:()=>next}),{status:200,body:{receipt_id:rid}});
 assert.equal(replay.calls[0][0].params[5],canonical);
});
test('authentication, scope, expiry and payload failures never reach D1',async()=>{
 const m=mock(response());const base=opts(m);
 for(const [patch,status] of [
 [{credential:null},401],[{credential:'x'.repeat(513)},401],[{credential:'wrong-token-that-is-long-enough-but-not-valid'},401],
 [{resolveGrant:async()=>null},401],[{resolveGrant:async()=>({...grant,active:false})},403],
 [{resolveGrant:async()=>({...grant,expires_at:nowMs})},403],[{resolveGrant:async()=>({...grant,permission:'read'})},403],
 [{resolveGrant:async()=>({...grant,provider:'other'})},403],[{resolveGrant:async()=>({...grant,artist:'bad scope'})},403],
 [{resolveGrant:async()=>({...grant,policy:{}})},503],
 [{resolveGrant:async()=>{throw Error('private resolver data')}},503],
 [{input:{...input,artist:'foreign'}},422],[{input:{...input,account_ref:'other'}},422],
 [{input:{...input,timezone:'UTC'}},422],[{input:{...input,observations:[]}},422],
 [{newReceiptId:()=> 'not-a-uuid'},503]
 ]) { const got=await admitMuseBatch({...base,...patch});assert.equal(got.status,status);assert.ok(!JSON.stringify(got).includes('private resolver data')); }
 assert.equal(m.calls.length,0);
});
test('conflict and uncertain outcomes expose only fixed responses, no invented receipt',async()=>{
 for (const message of ['muse_batch_conflict','muse_observation_conflict','D1_ERROR: muse_batch_conflict: SQLITE_CONSTRAINT','D1_ERROR: muse_observation_conflict: SQLITE_CONSTRAINT',
 'D1_ERROR: muse_batch_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)',
 'D1_ERROR: muse_observation_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)']){
 const m=mock(()=>{throw Error(message)});assert.deepEqual(await admitMuseBatch(opts(m)),{status:409,body:{code:'conflict'}});
 }
 for (const output of [null,[],[{success:false,results:[]}],response(true,next),
 [{success:true,results:[]},{success:true,results:[]}],
 [{success:true,results:[]},{success:true,results:[{receipt_id:rid,canonical:'changed'}]}],
 [{success:true,results:[]},{success:true,results:[{receipt_id:'invalid',canonical}]}],
 ()=>{throw Error('private token or SQL error')},
 ()=>{throw Error('D1_ERROR: muse_batch_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)')},
 ()=>{throw Error('D1_ERROR: muse_observation_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER) extra')},
 ()=>{throw Error('timeout: commit may already have happened')}]) {
 const m=mock(output);assert.deepEqual(await admitMuseBatch(opts(m)),{status:503,body:{code:'unavailable'}});
 }
});

test('fresh server clock rejects expiry during resolution or immediately before dispatch',async()=>{
 const cases=[
  ['missing clock',undefined,503],
  ['expired during resolver',()=>nowMs+1,403],
  ['clock rollback',()=>nowMs-1,503],
  ['invalid clock',()=>NaN,503],
  ['throws',()=>{throw Error('clock failure')},503],
 ];
 for(const [label,readNowMs,status] of cases){
  const m=mock(response());assert.equal((await admitMuseBatch({...opts(m),readNowMs})).status,status,label);assert.equal(m.calls.length,0,label);
 }
 for(const [dispatchAt,status] of [[nowMs+1,403],[nowMs-1,503],[NaN,503]]){
  const m=mock(response());let reads=0;
  assert.equal((await admitMuseBatch({...opts(m),readNowMs:()=>reads++===0?nowMs:dispatchAt})).status,status);
  assert.equal(m.calls.length,0);
 }
 const m=mock(response());let reads=0;
 assert.equal((await admitMuseBatch({...opts(m),resolveGrant:async()=>({...grant,expires_at:nowMs+3}),readNowMs:()=>nowMs+(++reads)})).status,201);
 assert.equal(m.calls.length,1);assert.equal(reads,2);
 const prep=mock(response());
 assert.deepEqual(await admitMuseBatch({...opts(prep),newReceiptId:()=>{throw Error('muse_batch_conflict')}}),{status:503,body:{code:'unavailable'}});
 assert.equal(prep.calls.length,0);
});
