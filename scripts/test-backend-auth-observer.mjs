import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTailErrorClassifier, classifyTailError, assertDiscardLogSink, operationFromRef, extractDiagnostics, extractGmailDiagnostics, extractCreativePilotEvidence, summarizeCreativePilotEvidence, creativePilotTailArguments, creativePilotObserverSlot, creativePilotCaptureWindow, assertCreativePilotObserverBindings, snapshotCreativePilotParticipants, jsonFrames, hasMixed401, snapshot, tailArguments, WORKER, OBSERVE_MS } from './observe-backend-auth.mjs';
const version = '12345678-abcd-4abc-8abc-123456789012';
const sha = 'a'.repeat(40);
const pii = 'private-customer@example.test';
const row = { event: 'supabase_backend_response', schema_version: 1, rpc: 'claim_telegram_outbox',
  client: 'shared_backend', key_kind: 'secret', status: 401, attempt: 1, supabase_code: 'PGRST303',
  auth_reason: 'jwt_expired', received_at: '2026-08-27T13:00:00.000Z', body_state: 'parsed', private: pii };
const envelope = { scriptName: WORKER, scriptVersion: { id: version },
  event: { cron: '*/5 * * * *', scheduledTime: Date.parse(row.received_at), request: { authorization: pii } },
  exceptions: [{ message: pii }], logs: [{ message: [JSON.stringify(row)] }, { message: [pii] },
    { message: [JSON.stringify({ ...row, status: 200, attempt: 2 })] }] };
const frames = [];
const parse = jsonFrames(x => frames.push(x));
const input = 'Wrangler preface\n' + JSON.stringify(envelope, null, 2);
for (let i = 0; i < input.length; i += 7) parse(input.slice(i, i + 7));
assert.equal(frames.length, 1);
const rows = extractDiagnostics(frames[0], version);
assert.equal(rows.length, 2);
assert.ok(!JSON.stringify(rows).includes(pii));
assert.ok(hasMixed401(rows));
assert.ok(!hasMixed401([rows[0], { ...rows[1], scheduled_at: 'different' }]));
assert.ok(!hasMixed401([rows[0], { ...rows[1], key_kind: 'legacy_service_role' }]));
assert.equal(extractDiagnostics({ ...envelope, event: { request: {} } }, version).length, 0);
assert.equal(extractDiagnostics({ ...envelope, scriptName: 'another-worker' }, version).length, 0);
assert.equal(extractDiagnostics({ ...envelope, scriptVersion: { id: 'different' } }, version).length, 0);
const gmailEnvelope = { ...envelope, logs: [
  { message: ['gmail outbox shared drain', JSON.stringify({ skipped: false, processed: 2, sent: 1, deduplicated: 0, failed: 1, private: pii })] },
  { message: ['gmail outbox shared drain failed', JSON.stringify({ code: 'gmail_service_binding_unavailable', private: pii })] },
  { message: ['gmail outbox shared drain failed', JSON.stringify({ code: pii })] },
  { message: ['arbitrary', JSON.stringify({ code: 'gmail_rpc_failed' })] },
], exceptions: [{ message: 'Error: gmail_supabase_publishable_unavailable', stack: pii },
  { message: `Error: gmail_rpc_failed ${pii}` }, { message: pii }] };
const gmailRows = extractGmailDiagnostics(gmailEnvelope, version);
assert.equal(gmailRows.length, 3);
assert.equal(gmailRows[0].processed, 2);
assert.equal(gmailRows[1].code, 'gmail_service_binding_unavailable');
assert.equal(gmailRows[2].code, 'gmail_supabase_publishable_unavailable');
assert.ok(!JSON.stringify(gmailRows).includes(pii));
assert.equal(extractGmailDiagnostics({ ...gmailEnvelope, scriptVersion: { id: 'different' } }, version).length, 0);
assert.equal(extractGmailDiagnostics({ ...gmailEnvelope, scriptName: 'another-worker' }, version).length, 0);
assert.equal(extractGmailDiagnostics({ ...gmailEnvelope, event: { request: {} } }, version).length, 0);
for (const counts of [{ processed: -1, sent: 0, deduplicated: 0, failed: 0 },
  { processed: 1, sent: 1, deduplicated: 1, failed: 0 },
  { processed: 21, sent: 0, deduplicated: 0, failed: 0 }]) {
  assert.equal(extractGmailDiagnostics({ ...envelope, logs: [{ message: ['gmail outbox shared drain',
    JSON.stringify({ skipped: false, ...counts })] }] }, version).length, 0);
}
assert.throws(() => jsonFrames(() => {})('{' + ' '.repeat(1024 * 1024)), /frame_limit/);
assert.equal(OBSERVE_MS, 1200000);
assert.ok(tailArguments(version).includes(version));
assert.ok(tailArguments(version).includes('supabase_backend_response'));
const secrets = ['ARTIST_TELEGRAM_KRISTINA_HPRODUCTION', 'ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION',
  'META_ADS_VLADIMIR_ACCESS_TOKEN', 'SUPABASE_SECRET_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'].map(name => ({ name, value: pii }));
const values = {
  '/settings': { bindings: [
    { name: 'SUPABASE_URL', text: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co' },
    ...['AUTOMATION_TICK_ENABLED', 'TELEGRAM_DRAIN_ENABLED', 'GMAIL_SHARED_DRAIN_ENABLED', 'META_ADS_DRAIN_ENABLED'].map(name => ({ name, text: 'true' })),
    { name: 'GMAIL_SERVICE', service: 'vishar-gmail-production' } ] },
  '/secrets': secrets, '/deployments': { deployments: [{ versions: [{ version_id: version, percentage: 100 }] }] },
  '/schedules': { schedules: [{ cron: '*/5 * * * *' }] }, '/subdomain': { enabled: false, previews_enabled: false },
  [`/versions/${version}`]: { annotations: { 'workers/tag': sha }, private: pii },
};
const env = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-cf-token' };
let calls = 0;
const mockFetch = async (url, init) => {
  calls++;
  assert.equal(init.method, undefined, 'all snapshot requests must be GET');
  const prefix = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${WORKER}`;
  assert.ok(url.startsWith(prefix));
  return Response.json({ success: true, result: values[url.slice(prefix.length)] });
};
const state = await snapshot(env, mockFetch);
assert.equal(calls, 6);
assert.equal(state.source_sha, sha);
assert.ok(!JSON.stringify(state).includes(pii));
// The observer must fail closed if another deploy removes the Meta token or switches the drain off.
values['/secrets'] = secrets.filter(item => item.name !== 'META_ADS_VLADIMIR_ACCESS_TOKEN');
await assert.rejects(snapshot(env, mockFetch), /observer_contract/);
values['/secrets'] = secrets;
const metaBinding = values['/settings'].bindings.find(item => item.name === 'META_ADS_DRAIN_ENABLED');
metaBinding.text = 'false';
await assert.rejects(snapshot(env, mockFetch), /observer_contract/);
metaBinding.text = 'true';
values['/subdomain'].enabled = true;
await assert.rejects(snapshot(env, mockFetch), /observer_contract/);
const workflow = readFileSync('.github/workflows/backend-auth-scheduler-release.yml', 'utf8');
for (const boundary of ['github.actor == github.repository_owner', 'github.event.before !=', 'crm-production',
  'git rev-parse "$GITHUB_SHA^{tree}"', 'refs/heads/agent/platform-telegram-self-service',
  'CRM and booking validation', 'retention-days: 7', '--tag "$APPROVED_SHA"', 'release/private-crm-rc*-backend-auth-release-']) assert.ok(workflow.includes(boundary), boundary);
for (const forbidden of ['supabase db push', 'pages deploy', 'secrets.SUPABASE', 'secret put', 'workflow_dispatch']) assert.ok(!workflow.includes(forbidden), forbidden);
const observer = readFileSync('scripts/observe-backend-auth.mjs', 'utf8');
assert.ok(observer.includes('tailError = classifyStderr(chunk)'));
const splitClassifier = createTailErrorClassifier();
assert.equal(splitClassifier('private-user@example.test Authenti'), 'unknown');
assert.equal(splitClassifier('cation error'), 'authentication');
assert.equal(splitClassifier('private trailing body'), 'authentication');
const boundedClassifier = createTailErrorClassifier();
assert.equal(boundedClassifier('private'.repeat(10000)), 'unknown');
assert.equal(boundedClassifier('A sampling rate must be '), 'unknown');
assert.equal(boundedClassifier('between 0 and 1'), 'invalid_sampling_rate');
assert.equal(classifyTailError('Authentication error secret@example.test'), 'authentication');
assert.equal(classifyTailError('private response body'), 'unknown');
assert.equal(classifyTailError('A sampling rate must be between 0 and 1'), 'invalid_sampling_rate');
assert.ok(observer.includes('await assertDiscardLogSink(env.WRANGLER_LOG_PATH)'));
assert.ok(!tailArguments(version).includes('--sampling-rate'), 'Wrangler rejects 1; omission means full stream');
assert.ok(observer.includes('JSON.stringify(before) !== JSON.stringify(after)'));
console.log('Backend auth observer privacy and release boundaries passed.');

for (const path of ['.github/workflows/private-production-release.yml', '.github/workflows/private-production-release-observer.yml']) {
  const source = readFileSync(path, 'utf8');
  assert.ok(source.includes("- '!release/private-crm-rc*-backend-auth-*'"));
  assert.ok(source.includes("release/private-crm-rc*-backend-auth*) echo 'Backend auth refs must use the scheduler-only workflow.' >&2; exit 1 ;;"));
}

assert.equal(operationFromRef('release/private-crm-rc123-backend-auth-release-diagnostic'), 'release');
assert.equal(operationFromRef('release/private-crm-rc123-backend-auth-observe-diagnostic'), 'observe');
assert.equal(operationFromRef('release/private-crm-rc122-backend-auth-observe-retry-backend-auth-release-check'), 'observe');
assert.equal(operationFromRef('release/private-crm-rc122-backend-auth-release-retry-backend-auth-observe-check'), 'release');
for (const invalid of ['ops/backend-auth-release-test', 'release/private-crm-rc123-other-backend-auth-release-test', 'release/private-crm-rc123-backend-auth-unknown-test']) {
  assert.throws(() => operationFromRef(invalid), /backend_auth_ref_invalid/);
}
assert.equal(workflow.match(/if: env.BACKEND_AUTH_OPERATION == 'release'/g)?.length, 2);
assert.ok(!workflow.includes('contains(github.ref_name'));
assert.ok(workflow.includes("operationFromRef(process.env.GITHUB_REF_NAME)"));

const { mkdtemp, symlink, writeFile, readFile, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const sinkDir = await mkdtemp(join(tmpdir(), 'auth-sink-test-'));
try {
  const sink = join(sinkDir, 'discard.log');
  await symlink('/dev/null', sink);
  await assertDiscardLogSink(sink);
  await writeFile(sink, 'synthetic-private-text');
  assert.equal(await readFile(sink, 'utf8'), '');
  await assert.rejects(assertDiscardLogSink('/dev/null'), /observer_log_sink_invalid/);
  const normal = join(sinkDir, 'normal.log');
  await writeFile(normal, '');
  await assert.rejects(assertDiscardLogSink(normal), /observer_log_sink_invalid/);
} finally { await rm(sinkDir, { recursive: true, force: true }); }
assert.ok(workflow.includes('ln -s /dev/null "$WRANGLER_LOG_PATH"'));
assert.ok(workflow.includes("['merge-base', '--is-ancestor', state.source_sha, process.env.APPROVED_SHA]"));
assert.ok(workflow.includes("['diff', '--quiet', state.source_sha, process.env.APPROVED_SHA"));
assert.ok(observer.includes('source_sha: deployedSource, observer_source_sha: env.APPROVED_SHA'));

assert.ok(!workflow.split('    steps:')[0].includes('runner.temp'), 'runner context is unavailable in job-level env');
assert.ok(workflow.includes('echo "WRANGLER_LOG_PATH=$WRANGLER_LOG_PATH" >> "$GITHUB_ENV"'));

const slot=Date.parse('2026-12-05T01:05:00Z');
const pilotLog={event:'creative_observation_pilot_v1',slot,expected:2,outcome:'accepted',accepted:2,throttled:0,failed:0};
const pilotFrame={scriptName:WORKER,scriptVersion:{id:version},event:{cron:'*/5 * * * *',scheduledTime:slot,private:pii},logs:[{message:[JSON.stringify(pilotLog)]}],exceptions:[{message:pii}]};
const acceptedRows=extractCreativePilotEvidence(pilotFrame,version,slot);
assert.equal(acceptedRows.length,1);
for(const offset of [10000,29999]){
 const delayed={...pilotFrame,event:{...pilotFrame.event,scheduledTime:slot+offset}};
 assert.deepEqual(extractCreativePilotEvidence(delayed,version,slot),acceptedRows);
}
for(const offset of [-1,30000,299999,300000,310000]){
 const wrong={...pilotFrame,event:{...pilotFrame.event,scheduledTime:slot+offset}};
 assert.deepEqual(extractCreativePilotEvidence(wrong,version,slot),[]);
}
assert.equal(summarizeCreativePilotEvidence(acceptedRows,version,slot).outcome,'accepted');
assert.ok(!JSON.stringify(acceptedRows).includes(pii));
for(const [outcome,accepted,throttled,failed] of [['limited',1,1,0],['limited',0,2,0],['skipped',null,null,null],['error',null,null,null],['error',1,0,1]]){
 const frame={...pilotFrame,logs:[{message:[JSON.stringify({...pilotLog,outcome,accepted,throttled,failed})]}]};
 assert.equal(summarizeCreativePilotEvidence(extractCreativePilotEvidence(frame,version,slot),version,slot).outcome,outcome);
}
for(const frame of [
 {...pilotFrame,scriptName:undefined}, {...pilotFrame,scriptVersion:undefined},
 {...pilotFrame,scriptName:'other'}, {...pilotFrame,scriptVersion:{id:'different'}},
 {...pilotFrame,event:{cron:'*/5 * * * *',scheduledTime:slot+300000}},
 {...pilotFrame,event:{cron:'* * * * *',scheduledTime:slot}},
 {...pilotFrame,logs:[{message:[JSON.stringify({...pilotLog,slot:slot+300000})]}]},
 {...pilotFrame,logs:[{message:[JSON.stringify({...pilotLog,private:pii})]}]},
 {...pilotFrame,logs:[{message:[JSON.stringify({...pilotLog,accepted:3})]}]},
 {...pilotFrame,logs:[{message:[JSON.stringify({...pilotLog,accepted:1,throttled:1})]}]},
 {...pilotFrame,logs:[{message:['creative observation refresh',JSON.stringify({accepted:2,throttled:0})]}]},
])assert.deepEqual(extractCreativePilotEvidence(frame,version,slot),[]);
assert.equal(summarizeCreativePilotEvidence([],version,slot).outcome,'unobserved');
assert.equal(summarizeCreativePilotEvidence([...acceptedRows,...acceptedRows],version,slot).outcome,'ambiguous');
assert.equal(summarizeCreativePilotEvidence(acceptedRows,version,slot+300000).outcome,'unobserved');
assert.ok(creativePilotTailArguments(version).includes('creative_observation_pilot_v1'));
assert.ok(creativePilotTailArguments(version).includes(version));
assert.ok(!creativePilotTailArguments(version).includes('supabase_backend_response'));
console.log('Creative pilot observer: exact version/slot, sanitized outcomes, absent and duplicate frames verified.');

assert.equal(creativePilotObserverSlot({}),null);
assert.equal(creativePilotObserverSlot({CREATIVE_OBSERVATION_EVIDENCE_SLOT:String(slot)}),slot);
for(const bad of [slot,'',String(slot+1),'0'+slot,'1e12'])assert.throws(()=>creativePilotObserverSlot({CREATIVE_OBSERVATION_EVIDENCE_SLOT:bad}),/pilot_observer_slot/);
assert.equal(creativePilotCaptureWindow(slot,slot-120000),true);
assert.equal(creativePilotCaptureWindow(slot,slot-600000),true);
for(const now of [slot-119999,slot-600001,slot,slot+1,NaN])assert.equal(creativePilotCaptureWindow(slot,now),false);
const pilotBindings=[
 {name:'MARKETING_CREATIVE_OBSERVATION_PILOT_AT',type:'plain_text',text:String(slot)},
 {name:'MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED',type:'plain_text',text:'false'},
 {name:'META_ANALYTICS_SERVICE',type:'service',service:'vishar-meta-analytics'},
];
assert.doesNotThrow(()=>assertCreativePilotObserverBindings(pilotBindings,slot));
for(const bad of [pilotBindings.slice(1),[...pilotBindings,pilotBindings[0]],pilotBindings.map(b=>b.name===pilotBindings[1].name?{...b,text:'true'}:b),pilotBindings.map(b=>b.name===pilotBindings[2].name?{...b,service:'wrong'}:b)])
 assert.throws(()=>assertCreativePilotObserverBindings(bad,slot),/pilot_observer_bindings/);
values['/subdomain'].enabled=false;
values['/settings'].bindings.push(...pilotBindings);
const pilotObserverEnv={...env,CREATIVE_OBSERVATION_EVIDENCE_SLOT:String(slot),CREATIVE_OBSERVATION_EVIDENCE_VERSION:version};
const pilotState=await snapshot(pilotObserverEnv,mockFetch);
assert.equal(pilotState.pilot_slot,slot);
assert.equal(pilotState.pilot_ordinary_disabled,true);
await assert.rejects(snapshot({...pilotObserverEnv,CREATIVE_OBSERVATION_EVIDENCE_VERSION:'22345678-abcd-4abc-8abc-123456789012'},mockFetch),/pilot_observer_version/);
assert.ok(observer.includes('pilotSlot===null?tailArguments(before.version):creativePilotTailArguments(before.version)'));
assert.ok(observer.includes('captureComplete?pilotRecords:[]'));
console.log('Dedicated observation-only mode: pinned version, slot, complete capture and closed metadata validated.');

const participantEnv={...pilotObserverEnv,CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION:version,CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION:version};
const producerBindings=[
 {name:'CRM_MARKETING_CREATIVE_OBSERVATION_BINDINGS',type:'secret_text',value:pii},
 ...['CRM_MARKETING_CREATIVE_HISTORY_PROBE_ENABLED','CRM_MARKETING_CREATIVE_OBSERVATION_SEND_ENABLED','CRM_MARKETING_CREATIVE_OBSERVATION_REFRESH_ENABLED'].map(name=>({name,type:'plain_text',text:'true'})),
 {name:'CRM_MARKETING_CREATIVE_OBSERVATION_URL',type:'plain_text',text:'https://api.vishartattoo.com/internal/marketing-creative-observations/v1'},
];
const receiverBindings=[
 {name:'MARKETING_CREATIVE_OBSERVATION_BINDINGS',type:'secret_text',value:pii},
 {name:'MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED',type:'plain_text',text:'true'},
];
const participantFixtures=Object.fromEntries([['vishar-meta-analytics',producerBindings],['tattooai',receiverBindings]].map(([name,bindings])=>[name,{
 '/deployments':{deployments:[{id:version,versions:[{version_id:version,percentage:100}]}]},
 '/versions':{items:[{id:version}]},
 '/settings':{bindings},
 ['/versions/'+version]:{id:version,annotations:{'workers/tag':sha},resources:{bindings}},
}]));
const participantFetch=async (url,init)=>{
 assert.equal(init.method,undefined);
 assert.equal(init.redirect,'error');
 const [name,...rest]=url.split('/workers/scripts/')[1].split('/');
 return Response.json({success:true,result:participantFixtures[name]['/'+rest.join('/')]});
};
const participants=await snapshotCreativePilotParticipants(participantEnv,participantFetch);
assert.equal(participants.producer.configuration_verified,true);
assert.equal(participants.receiver.version,version);
assert.ok(!JSON.stringify(participants).includes(pii));
const pf=participantFixtures['vishar-meta-analytics'];
const oldSettings=pf['/settings'];
for(const bindings of [producerBindings.slice(1),[...producerBindings,producerBindings[0]],producerBindings.map(b=>b.name.endsWith('REFRESH_ENABLED')?{...b,text:'false'}:b)]){
 pf['/settings']={bindings};
 await assert.rejects(snapshotCreativePilotParticipants(participantEnv,participantFetch),/pilot_participants_drift/);
}
pf['/settings']=oldSettings;
pf['/versions']={items:[{id:'different'}]};
await assert.rejects(snapshotCreativePilotParticipants(participantEnv,participantFetch),/pilot_participants_drift/);
pf['/versions']={items:[{id:version}]};
pf['/deployments'].deployments[0].versions[0].percentage=50;
await assert.rejects(snapshotCreativePilotParticipants(participantEnv,participantFetch),/pilot_participants_drift/);
console.log('Pilot participant readback: exact active/latest versions, required bindings, unchanged code tags, no secret material.');
