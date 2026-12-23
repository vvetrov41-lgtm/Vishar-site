import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReplyEvidence as evaluate } from './reply-evidence-model.mjs';
const occurrence={purpose:'post_session_checkin',state:'pending',attemptCount:0,finalCompleted:true,newerRelevantSession:false,canCancel:true,hasDeliveryArtifact:false,artistId:'a',clientId:'c',sessionId:'s',jobId:'j',revision:'v1',finishedAt:100};
const context={enabled:true,locked:true,revision:'v1',cutoffAt:200,coverageComplete:true};
const positive={channel:'whatsapp',providerId:'m1',artistId:'a',clientId:'c',conversationId:'conv',linkVerified:true,inboundContact:true,providerTimeVerified:true,bodyProvenanceVerified:true,providerAt:150,classifierVersion:'synthetic-v1',classification:'positive',currentSessionId:'s',quoted:false};
const run=(o={},e=[positive],c={})=>evaluate({...occurrence,...o},e,{...context,...c});
const keep=(r,reason)=>{assert.equal(r.outcome,'keep_scheduled');if(reason)assert.equal(r.reason,reason);};
test('eligible verified update yields only an internal candidate, no mutation',()=>{
 assert.deepEqual(run(),{outcome:'candidate_skip',reason:'client_already_updated',revision:'v1',evidence:{channel:'whatsapp',providerId:'m1',classifierVersion:'synthetic-v1'}});
});
test('default off',()=>keep(run({},[positive],{enabled:false}),'disabled'));
test('aftercare and other purposes unchanged',()=>keep(run({purpose:'post_session_aftercare'})));
test('final completed session and no newer session required',()=>{keep(run({finalCompleted:false}));keep(run({newerRelevantSession:true}));});
test('queued or attempted work is never claimed cancelled',()=>{keep(run({state:'queued'}));keep(run({attemptCount:1}));keep(run({hasDeliveryArtifact:true}));});
test('lock and current revision required',()=>{keep(run({},[positive],{locked:false}));keep(run({},[positive],{revision:'v2'}));});
test('incomplete and missing evidence cannot authorize suppression',()=>{keep(run({},[positive],{coverageComplete:false}));keep(run({},null));keep(run({},[]));});
test('artist, client and conversation provenance required',()=>{for(const patch of [{artistId:'b'},{clientId:'x'},{conversationId:''},{linkVerified:false}])keep(run({},[{...positive,...patch}]));});
test('outbound, local timestamp, metadata-only and unversioned evidence refused',()=>{for(const patch of [{inboundContact:false},{providerTimeVerified:false},{bodyProvenanceVerified:false},{classifierVersion:''}])keep(run({},[{...positive,...patch}]));});
test('earlier, equal-to-finish and future provider timestamps cannot suppress',()=>{for(const providerAt of [99,100,200,201])keep(run({},[{...positive,providerAt}]));});
test('concern or mixed reply overrides a positive update in either ordering',()=>{for(const classification of ['concern','mixed']){const other={...positive,providerId:'m2',providerAt:160,classification};keep(run({},[positive,other]),'human_followup');keep(run({},[other,positive]),'human_followup');}});
test('quoted, unclear or another-session positive update fails closed',()=>{keep(run({},[{...positive,quoted:true}]));keep(run({},[{...positive,classification:'unknown'}]));keep(run({},[{...positive,currentSessionId:'old'}]));});
test('unrelated verified reply alone is not enough',()=>keep(run({},[{...positive,classification:'unrelated'}])));
test('exact duplicates collapse; conflicting duplicates fail closed',()=>{assert.deepEqual(run({},[positive,positive]),run());keep(run({},[positive,{...positive,classification:'concern'}]),'conflicting_duplicate');});
test('most recent qualifying evidence selected, stable across input order',()=>{const p2={...positive,providerId:'m2',channel:'instagram',providerAt:160};assert.deepEqual(run({},[positive,p2]),run({},[p2,positive]));assert.equal(run({},[positive,p2]).evidence.providerId,'m2');});

test('future or cutoff-time evidence cannot be silently ignored alongside a positive reply',()=>{keep(run({},[positive,{...positive,providerId:'m2',providerAt:200,classification:'concern'}]),'evidence_unverified');});
