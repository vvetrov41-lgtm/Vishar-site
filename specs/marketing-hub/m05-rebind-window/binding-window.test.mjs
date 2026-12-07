import test from 'node:test';
import assert from 'node:assert/strict';
import {checkReboundCreativeWindow as check} from './binding-window.mjs';

const epoch = '2026-12-07T12:05:00.000001Z';
const floor = Date.parse('2026-12-07T12:05:00.000Z') / 1000;
const at = '2026-12-07T12:05:01.000Z';
const registry = {history_mode:'since-rebind',account_id:'act_101',timezone:'Europe/London',verified_at:epoch};
const meta = {source:'meta_activity',at,attempt_started_at:null};
const envelope = {account_id:'act_101',timezone:'Europe/London',since:floor+1,until:floor+60,
 observed_at:'2026-12-07T12:06:00.000Z',facts:[meta]};
const reject = {ok:false,code:'outside-binding-window'};

test('rounds the registry boundary upwards to the next source second without rounding an aligned boundary', () => {
 assert.deepEqual(check(envelope,registry),{ok:true,earliestSince:floor+1});
 assert.deepEqual(check({...envelope,since:floor},registry),reject);
 assert.deepEqual(check({...envelope,since:floor},{...registry,verified_at:'2026-12-07T12:05:00.000000Z'}),{ok:true,earliestSince:floor});
});

test('rejects a mixed batch instead of silently reporting a shortened history', () => {
 const mixed = {...envelope,facts:[meta,{...meta,at:'2026-12-07T12:04:59.999Z'}]};
 assert.deepEqual(check(mixed,registry),reject);
 assert.equal(mixed.facts.length,2);
});

test('rejects a readback whose originating operation began in the previous binding', () => {
 const readback = {source:'approved_operation_readback',at,attempt_started_at:'2026-12-07T12:05:00.000Z'};
 assert.deepEqual(check({...envelope,facts:[readback]},registry),reject);
 assert.equal(check({...envelope,facts:[{...readback,attempt_started_at:at}]},registry).ok,true);
});

test('requires a current explicit registry account, timezone and canonical timestamp', () => {
 for (const b of [null,{...registry,history_mode:undefined},{...registry,timezone:'UTC'},
  {...registry,account_id:'act_102'},{...registry,verified_at:'2026-11-31T16:06:00.000000Z'},
  {...registry,verified_at:'2026-12-07T12:06:00.000001Z'}])
  assert.deepEqual(check(envelope,b),{ok:false,code:'unverified-binding'});
});

test('permits an empty bounded result without manufacturing complete history or amounts', () => {
 const snap={...envelope,facts:[],history_complete:false};
 assert.deepEqual(check(snap,registry),{ok:true,earliestSince:floor+1});
 assert.equal(snap.history_complete,false);
});
