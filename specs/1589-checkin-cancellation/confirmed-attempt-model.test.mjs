import test from 'node:test';
import assert from 'node:assert/strict';
import {runConfirmedAttempt} from './confirmed-attempt-model.mjs';
const c={actorId:'actor-a',artistId:'artist-a',sessionId:'session-a',jobId:'job-a',operationId:'attempt-a',revision:'rev-a',admissionChallenge:'challenge-a',generation:1,validUntil:100,epoch:5};
const setup=()=>{let view={...c,eligible:true,clockFresh:true,serverNow:10};const calls=[];const ports={current:()=>view,reserve:async a=>{calls.push('reserve');return {state:'stored',attempt:a};},prepare:async a=>{calls.push('prepare');return {...a,outcome:'prepared'};},cancel:async a=>{calls.push('cancel');return {...a,outcome:'cancelled'};}};return {ports,calls,set:patch=>{view={...view,...patch};}};};
const check=async(s,expected)=>{assert.deepEqual(await runConfirmedAttempt(c,s.ports),{outcome:'still_uncertain'});assert.deepEqual(s.calls,expected);};
test('durable reservation completes before prepare, then exact cancel',async()=>{const s=setup();assert.deepEqual(await runConfirmedAttempt(c,s.ports),{outcome:'cancelled'});assert.deepEqual(s.calls,['reserve','prepare','cancel']);});
test('no initial valid confirmation: no mutation',async()=>{const s=setup();s.set({eligible:false});await check(s,[]);});
test('no prepare until durable promise settles',async()=>{const s=setup();let release;const barrier=new Promise(r=>release=r);s.ports.reserve=async a=>{s.calls.push('reserve');await barrier;return {state:'stored',attempt:a};};const running=runConfirmedAttempt(c,s.ports);assert.deepEqual(s.calls,['reserve']);release();await running;assert.deepEqual(s.calls,['reserve','prepare','cancel']);});
for(const state of ['conflict','unavailable','missing'])test(`storage ${state}: no prepare`,async()=>{const s=setup();s.ports.reserve=async()=>{s.calls.push('reserve');return {state};};await check(s,['reserve']);});
test('storage receipt mismatch cannot start prepare',async()=>{const s=setup();s.ports.reserve=async a=>{s.calls.push('reserve');return {state:'stored',attempt:{...a,generation:2}};};await check(s,['reserve']);});
test('actor changes while persisting: no prepare',async()=>{const s=setup();s.ports.reserve=async a=>{s.calls.push('reserve');s.set({actorId:'actor-b',epoch:6});return {state:'stored',attempt:a};};await check(s,['reserve']);});
test('observation ABA during prepare invalidates old confirmation',async()=>{const s=setup();s.ports.prepare=async a=>{s.calls.push('prepare');s.set({revision:'rev-b',epoch:6});s.set({revision:'rev-a',epoch:7});return {...a,outcome:'prepared'};};await check(s,['reserve','prepare']);});
test('prepare reply loss: never auto-retry or cancel',async()=>{const s=setup();s.ports.prepare=async()=>{s.calls.push('prepare');throw Error('synthetic network failure');};await check(s,['reserve','prepare']);});
for(const patch of [{operationId:'other'},{admissionChallenge:'other'},{jobId:'other'},{actorId:'other'},{outcome:'still_uncertain'}])test(`unmatched prepare ${Object.keys(patch)[0]}`,async()=>{const s=setup();s.ports.prepare=async a=>{s.calls.push('prepare');return {...a,outcome:'prepared',...patch};};await check(s,['reserve','prepare']);});
test('cancel reply lost: exactly one cancel call, outcome uncertain',async()=>{const s=setup();s.ports.cancel=async()=>{s.calls.push('cancel');throw Error('synthetic lost response');};await check(s,['reserve','prepare','cancel']);});
test('wrong terminal receipt never claims cancelled',async()=>{const s=setup();s.ports.cancel=async a=>{s.calls.push('cancel');return {...a,outcome:'cancelled',generation:2};};await check(s,['reserve','prepare','cancel']);});
test('late terminal receipt after actor change cannot claim current UI success',async()=>{const s=setup();s.ports.cancel=async a=>{s.calls.push('cancel');s.set({actorId:'actor-b',epoch:6});return {...a,outcome:'cancelled'};};await check(s,['reserve','prepare','cancel']);});

test('two invocations on one confirmation reserve at most once',async()=>{const s=setup();let occupied=false;s.ports.reserve=async a=>{s.calls.push('reserve');if(occupied)return {state:'conflict'};occupied=true;return {state:'stored',attempt:a};};const result=await Promise.all([runConfirmedAttempt(c,s.ports),runConfirmedAttempt(c,s.ports)]);assert.deepEqual(result.map(r=>r.outcome).sort(),['cancelled','still_uncertain']);assert.equal(s.calls.filter(x=>x==='prepare').length,1);assert.equal(s.calls.filter(x=>x==='cancel').length,1);});

test('expired or stale host clock prevents creating a pending record',async()=>{
 for(const patch of [{serverNow:100},{clockFresh:false},{serverNow:undefined}]){const s=setup();s.set(patch);await check(s,[]);}
});
test('expiry during durable storage preserves record and never transmits prepare',async()=>{
 const s=setup();s.ports.reserve=async a=>{s.calls.push('reserve');s.set({serverNow:100});return {state:'stored',attempt:a};};await check(s,['reserve']);
});
test('mismatched expiry in prepared receipt never starts cancel',async()=>{
 const s=setup();s.ports.prepare=async a=>{s.calls.push('prepare');return {...a,validUntil:101,outcome:'prepared'};};await check(s,['reserve','prepare']);
});
