import assert from 'node:assert/strict';
import {evaluateCreativePilotAcceptance as evaluate} from './creative-observation-pilot-acceptance.mjs';
import {WORKER} from './observe-backend-auth.mjs';
const slot=Date.parse('2026-12-05T01:05:00Z'),version='12345678-abcd-4abc-8abc-123456789012';
const scope={account_id:'act_123',artist_id:version,verified_at:'2026-12-01T00:00:00.000000Z',timezone:'UTC',ad_ids:['123456789012345678901','456789012345678901234'],producer_version:version,receiver_version:version,scheduler_version:version,slot,producer_scope_verified:true,receiver_enabled:true,producer_enabled:true,scheduler_ordinary_disabled:true};
const rec={event:'creative_observation_pilot_v1',slot,expected:2,outcome:'accepted',accepted:2,throttled:0,failed:0,worker:WORKER,worker_version:version};
const beforeFacts=scope.ad_ids.map(ad_id=>({ad_id,fact_count:0,latest_observed_at:null}));
const afterFacts=scope.ad_ids.map(ad_id=>({ad_id,fact_count:1,latest_observed_at:new Date(slot+1000).toISOString()}));
const participant=worker=>({worker,version,deployment:version,source_sha:'a'.repeat(40),configuration_verified:true});
const participants={producer:participant('vishar-meta-analytics'),receiver:participant('tattooai')};
const capture={event:'creative_observation_pilot_v1',slot,worker_version:version,capture_complete:true,stop_reason:'window_complete',tail_error:'unknown',outcome:'accepted',records:[rec],participants};
const result=(outcome,records)=>({...capture,outcome,records});
const fixture={slot,version,before:scope,after:{...scope,ad_ids:[...scope.ad_ids].reverse()},capture,beforeFacts,afterFacts};
assert.deepEqual(evaluate(fixture),{accepted:true,reason:'both_ads_confirmed'});
for(const [patch,reason] of [
 [{capture:result('unobserved',[])},'unobserved'],
 [{capture:result('ambiguous',[rec,rec])},'ambiguous'],
 [{capture:result('limited',[{...rec,outcome:'limited',accepted:1,throttled:1}])},'limited'],
 [{capture:result('limited',[{...rec,outcome:'limited',accepted:0,throttled:2}])},'limited'],
 [{capture:result('skipped',[{...rec,outcome:'skipped',accepted:null,throttled:null,failed:null}])},'skipped'],
 [{capture:result('error',[{...rec,outcome:'error',accepted:null,throttled:null,failed:null}])},'error'],
 [{capture:{...capture,capture_complete:false}},'capture_unverified'],
 [{capture:{...capture,stop_reason:'tail_closed'}},'capture_unverified'],
 [{capture:{...capture,tail_error:'connection'}},'capture_unverified'],
 [{capture:{...capture,slot:slot+300000}},'capture_unverified'],
 [{capture:{...capture,outcome:'limited'}},'capture_unverified'],
 [{capture:{...capture,participants:undefined}},'scope_unverified'],
 [{capture:{...capture,participants:{...participants,producer:{...participants.producer,configuration_verified:false}}}},'scope_unverified'],
 [{capture:{...capture,participants:{...participants,receiver:{...participants.receiver,version:'22345678-abcd-4abc-8abc-123456789012'}}}},'scope_unverified'],
 [{after:{...scope,producer_scope_verified:false}},'scope_unverified'],
 [{after:{...scope,producer_version:'22345678-abcd-4abc-8abc-123456789012'}},'scope_unverified'],
 [{after:{...scope,verified_at:'2026-12-02T00:00:00.000000Z'}},'scope_unverified'],
 [{after:{...scope,ad_ids:[scope.ad_ids[0],scope.ad_ids[0]]}},'scope_unverified'],
 [{after:{...scope,ad_ids:[scope.ad_ids[0],123]}},'scope_unverified'],
 [{beforeFacts:[afterFacts[0],beforeFacts[1]]},'fact_readback_invalid'],
 [{afterFacts:[afterFacts[0],beforeFacts[1]]},'per_ad_facts_missing'],
 [{afterFacts:[afterFacts[0],afterFacts[0]]},'fact_readback_invalid'],
 [{afterFacts:[afterFacts[0],{...afterFacts[1],ad_id:'999'}]},'fact_readback_invalid'],
 [{afterFacts:[afterFacts[0],{...afterFacts[1],latest_observed_at:new Date(slot+300000).toISOString()}]},'fact_readback_invalid'],
 [{afterFacts:[afterFacts[0],{...afterFacts[1],latest_observed_at:new Date(slot-1).toISOString()}]},'fact_readback_invalid'],
])assert.deepEqual(evaluate({...fixture,...patch}),{accepted:false,reason});
console.log('Creative pilot acceptance: both exact scoped ads, fresh facts and unchanged version/scope required');
