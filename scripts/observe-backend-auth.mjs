import { spawn } from 'node:child_process';
import { writeFile, lstat, readlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DIAGNOSTIC_EVENT, sanitizeBackendDiagnostic } from '../workers/lib/supabase-diagnostics.js';
import { PILOT_EVENT, validPilotSlot, matchesPilotScheduledTime, sanitizePilotRecord } from '../workers/lib/creative-observation-pilot-evidence.mjs';

export const WORKER = 'vishar-telegram-drain-production';
export const OBSERVE_MS = 20 * 60 * 1000;
export const MAX_RECORDS = 250;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SECRET_NAMES = ['ARTIST_TELEGRAM_KRISTINA_HPRODUCTION', 'ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION',
  'META_ADS_VLADIMIR_ACCESS_TOKEN', 'SUPABASE_SECRET_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'].sort();

// The operation comes from the first, anchored subtype, never from its suffix.
export function operationFromRef(ref) {
  const match = /^release\/private-crm-rc[0-9]+-backend-auth-(release|observe)-[a-z0-9]+(?:-[a-z0-9]+)*$/.exec(ref || '');
  if (!match) throw new Error('backend_auth_ref_invalid');
  return match[1];
}

// Wrangler prints pretty JSON objects, not NDJSON. Raw frames never leave memory.
export function jsonFrames(accept) {
  let frame = '', depth = 0, quoted = false, escaped = false;
  return chunk => {
    for (const char of chunk) {
      if (!depth && char !== '{') continue;
      frame += char;
      if (frame.length > 1024 * 1024) throw new Error('observer_frame_limit');
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      if (!depth) {
        let value;
        try { value = JSON.parse(frame); } catch { /* discard malformed frame */ }
        frame = '';
        if (value) accept(value);
      }
    }
  };
}

function matchesCron(envelope, version) {
  return !(!UUID.test(version) || envelope?.event?.cron !== '*/5 * * * *'
    || !Number.isSafeInteger(envelope.event.scheduledTime) || envelope.event.scheduledTime < 0
    || envelope.event.scheduledTime > 8640000000000000
    || (envelope.scriptName && envelope.scriptName !== WORKER)
    || (envelope.scriptVersion?.id && envelope.scriptVersion.id !== version));
}

export function extractDiagnostics(envelope, version) {
  if (!matchesCron(envelope, version)) return [];
  const result = [];
  for (const entry of (Array.isArray(envelope.logs) ? envelope.logs : []).slice(0, 500)) {
    if (!Array.isArray(entry?.message) || entry.message.length !== 1
      || typeof entry.message[0] !== 'string' || entry.message[0].length > 4096) continue;
    let value;
    try { value = sanitizeBackendDiagnostic(JSON.parse(entry.message[0])); } catch { continue; }
    if (value) result.push({ ...value, worker: WORKER, worker_version: version,
      scheduled_at: new Date(envelope.event.scheduledTime).toISOString() });
  }
  return result;
}

const GMAIL_CODES = new Set(['gmail_service_binding_unavailable', 'gmail_shared_drain_summary_invalid',
  'gmail_shared_drain_error', 'gmail_supabase_url_invalid', 'gmail_supabase_secret_unavailable',
  'gmail_supabase_publishable_unavailable', 'gmail_rpc_forbidden', 'gmail_rpc_failed']);

// Only fixed labels, closed error codes and bounded counters survive. No job IDs,
// exception text, stack, customer payload, credentials or arbitrary log fields.
export function extractGmailDiagnostics(envelope, version) {
  if (!matchesCron(envelope, version)) return [];
  const common = { worker: WORKER, worker_version: version,
    scheduled_at: new Date(envelope.event.scheduledTime).toISOString() };
  const result = [];
  for (const entry of (Array.isArray(envelope.logs) ? envelope.logs : []).slice(0, 500)) {
    const message = entry?.message;
    if (!Array.isArray(message) || message.length !== 2 || typeof message[1] !== 'string'
      || message[1].length > 4096) continue;
    let value;
    try { value = JSON.parse(message[1]); } catch { continue; }
    if (message[0] === 'gmail outbox shared drain failed' && GMAIL_CODES.has(value?.code)) {
      result.push({ ...common, outcome: 'error', code: value.code });
    } else if (message[0] === 'gmail outbox shared drain' && typeof value?.skipped === 'boolean') {
      const keys = ['processed', 'sent', 'deduplicated', 'failed'];
      if (!keys.every(k => Number.isInteger(value[k]) && value[k] >= 0 && value[k] <= 20)
        || value.sent + value.deduplicated + value.failed > value.processed) continue;
      result.push({ ...common, outcome: 'summary', skipped: value.skipped,
        ...Object.fromEntries(keys.map(k => [k, value[k]])) });
    }
  }
  for (const entry of (Array.isArray(envelope.exceptions) ? envelope.exceptions : []).slice(0, 20)) {
    if (typeof entry?.message !== 'string' || entry.message.length > 4096) continue;
    for (const code of GMAIL_CODES) {
      if (entry.message === code || entry.message === `Error: ${code}`) {
        result.push({ ...common, outcome: 'exception_code', code });
        break;
      }
    }
  }
  return result;
}

// Separate pilot observer: no inference from a missing script name/version,
// an adjacent tick, or the outcome of an unrelated backend task.
export function extractCreativePilotEvidence(envelope,version,slot) {
  if(!validPilotSlot(slot)||!UUID.test(version)||envelope?.scriptName!==WORKER||
      envelope?.scriptVersion?.id!==version||envelope?.event?.cron!=='*/5 * * * *'||
      !matchesPilotScheduledTime(slot,envelope.event.scheduledTime))return [];
  const result=[];
  for(const entry of (Array.isArray(envelope.logs)?envelope.logs:[]).slice(0,500)){
    if(!Array.isArray(entry?.message)||entry.message.length!==1||
        typeof entry.message[0]!=='string'||entry.message[0].length>512)continue;
    let value;try{value=sanitizePilotRecord(JSON.parse(entry.message[0]));}catch{continue;}
    if(value?.slot===slot)result.push({...value,worker:WORKER,worker_version:version});
  }
  return result;
}
export function summarizeCreativePilotEvidence(records,version,slot) {
  if(!validPilotSlot(slot)||!UUID.test(version)||!Array.isArray(records))throw Error('pilot_evidence_invalid');
  if(records.length!==1)return {outcome:records.length?'ambiguous':'unobserved',record:null};
  const {worker,worker_version,...raw}=records[0]??{};
  const record=sanitizePilotRecord(raw);
  if(worker!==WORKER||worker_version!==version||record?.slot!==slot)return {outcome:'unobserved',record:null};
  return {outcome:record.outcome,record:{...record,worker,worker_version}};
}
export function hasMixed401(records) {
  return records.some(a => a.status === 401 && records.some(b => b.status === 200
    && a.scheduled_at === b.scheduled_at && a.worker_version === b.worker_version
    && a.key_kind === b.key_kind && a.client === b.client));
}

// Explicit observation-only mode; the ordinary backend-auth observer is unchanged.
export function creativePilotObserverSlot(env) {
  const value=env.CREATIVE_OBSERVATION_EVIDENCE_SLOT;
  if(value===undefined)return null;
  if(typeof value!=='string'||!/^[1-9][0-9]{12}$/.test(value)||!validPilotSlot(Number(value)))throw Error('pilot_observer_slot');
  return Number(value);
}
export function creativePilotCaptureWindow(slot,now) {
  // Start far enough before the slot to establish the tail, and retain
  // the entire five-minute window plus the 120-second RPC timeout.
  return validPilotSlot(slot)&&Number.isSafeInteger(now)&&slot-now>=120000&&slot-now<=600000;
}
export function assertCreativePilotObserverBindings(bindings,slot) {
  if(!Array.isArray(bindings)||!validPilotSlot(slot))throw Error('pilot_observer_bindings');
  const one=(name,type,field,value)=>{
    const matches=bindings.filter(b=>b?.name===name);
    return matches.length===1&&matches[0].type===type&&matches[0][field]===value;
  };
  if(!one('MARKETING_CREATIVE_OBSERVATION_PILOT_AT','plain_text','text',String(slot))||
     !one('MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED','plain_text','text','false')||
     !one('META_ANALYTICS_SERVICE','service','service','vishar-meta-analytics'))throw Error('pilot_observer_bindings');
}
// Read only immutable version/binding metadata. The operator must tie the
// pinned producer version to the private two-ad provisioning record: a
// Cloudflare secret's presence alone cannot establish its contents.
export async function snapshotCreativePilotParticipants(env,fetchImpl=fetch){
  if(!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID||'')||!env.CLOUDFLARE_API_TOKEN)throw Error('pilot_participants_config');
  const participants=[
    {role:'producer',worker:'vishar-meta-analytics',version:env.CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION,
      required:[
        ['CRM_MARKETING_CREATIVE_OBSERVATION_BINDINGS','secret_text'],
        ['CRM_MARKETING_CREATIVE_HISTORY_PROBE_ENABLED','plain_text','true'],
        ['CRM_MARKETING_CREATIVE_OBSERVATION_SEND_ENABLED','plain_text','true'],
        ['CRM_MARKETING_CREATIVE_OBSERVATION_REFRESH_ENABLED','plain_text','true'],
        ['CRM_MARKETING_CREATIVE_OBSERVATION_URL','plain_text','https://api.vishartattoo.com/internal/marketing-creative-observations/v1'],
      ]},
    {role:'receiver',worker:'tattooai',version:env.CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION,
      required:[
        ['MARKETING_CREATIVE_OBSERVATION_BINDINGS','secret_text'],
        ['MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED','plain_text','true'],
      ]},
  ];
  if(!participants.every(p=>typeof p.version==='string'&&UUID.test(p.version)))throw Error('pilot_participants_config');
  const validate=(bindings,required)=>{
    if(!Array.isArray(bindings))return false;
    return required.every(([name,type,value])=>{
      const matches=bindings.filter(b=>b?.name===name);
      return matches.length===1&&matches[0].type===type&&(type==='secret_text'||matches[0].text===value);
    });
  };
  return Object.fromEntries(await Promise.all(participants.map(async p=>{
    const root=`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${p.worker}`;
    const get=async path=>{
      const response=await fetchImpl(root+path,{headers:{Authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`},redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw Error('pilot_participants_readback');
      const body=await response.json();
      if(body?.success!==true)throw Error('pilot_participants_readback');
      return body.result;
    };
    const [d,list,settings,version]=await Promise.all([get('/deployments'),get('/versions'),get('/settings'),get('/versions/'+p.version)]);
    const active=(Array.isArray(d)?d:d?.deployments)?.[0];
    if(!UUID.test(active?.id||'')||active.versions?.length!==1||
       active.versions[0].percentage!==100||active.versions[0].version_id!==p.version||
       list?.items?.[0]?.id!==p.version||version?.id!==p.version||
       !/^[a-f0-9]{40}$/.test(version?.annotations?.['workers/tag']||'')||
       !validate(settings?.bindings,p.required)||!validate(version?.resources?.bindings,p.required))throw Error('pilot_participants_drift');
    return [p.role,{worker:p.worker,version:p.version,deployment:active.id,source_sha:version.annotations['workers/tag'],configuration_verified:true}];
  })));
}
export async function snapshot(env, fetchImpl = fetch) {
  if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID || '') || !env.CLOUDFLARE_API_TOKEN) throw new Error('observer_config');
  const root = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${WORKER}`;
  const get = async path => {
    const response = await fetchImpl(root + path, { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('observer_readback');
    const body = await response.json();
    if (body.success !== true) throw new Error('observer_readback');
    return body.result;
  };
  const [settings, secrets, deployments, schedules, subdomain] = await Promise.all([
    get('/settings'), get('/secrets'), get('/deployments'), get('/schedules'), get('/subdomain'),
  ]);
  const names = secrets.map(x => x.name).sort();
  const versions = deployments.deployments?.[0]?.versions;
  const crons = (Array.isArray(schedules) ? schedules : schedules.schedules)?.map(x => x.cron).sort();
  const binding = name => settings.bindings?.find(x => x.name === name);
  if (JSON.stringify(names) !== JSON.stringify(SECRET_NAMES)
    || versions?.length !== 1 || versions[0].percentage !== 100 || !UUID.test(versions[0].version_id)
    || JSON.stringify(crons) !== JSON.stringify(['*/5 * * * *'])
    || subdomain.enabled !== false || subdomain.previews_enabled !== false
    || binding('SUPABASE_URL')?.text !== 'https://vfjexhfdbrjmuxfdvbdx.supabase.co'
    || binding('AUTOMATION_TICK_ENABLED')?.text !== 'true'
    || binding('TELEGRAM_DRAIN_ENABLED')?.text !== 'true'
    || binding('GMAIL_SHARED_DRAIN_ENABLED')?.text !== 'true'
    || binding('META_ADS_DRAIN_ENABLED')?.text !== 'true'
    || binding('GMAIL_SERVICE')?.service !== 'vishar-gmail-production') throw new Error('observer_contract');
  const slot=creativePilotObserverSlot(env);
  if(slot!==null)assertCreativePilotObserverBindings(settings.bindings,slot);
  const version = versions[0].version_id;
  if(slot!==null&&(!UUID.test(env.CREATIVE_OBSERVATION_EVIDENCE_VERSION||'')||
      version!==env.CREATIVE_OBSERVATION_EVIDENCE_VERSION))throw Error('pilot_observer_version');
  const metadata = await get(`/versions/${version}`);
  const tag = metadata.annotations?.['workers/tag'];
  return { worker: WORKER, version, secret_names: names, crons, key_kind: 'secret',
    source_sha: /^[a-f0-9]{40}$/.test(tag || '') ? tag : null,
    ...(slot===null?{}:{pilot_slot:slot,pilot_ordinary_disabled:true}) };
}

export const tailArguments = version => ['node_modules/wrangler/bin/wrangler.js', 'tail', WORKER,
  '--config', 'wrangler.telegram-drain.production.toml', '--format', 'json', '--version-id', version,
  '--search', DIAGNOSTIC_EVENT];
export const creativePilotTailArguments = version => ['node_modules/wrangler/bin/wrangler.js', 'tail', WORKER,
  '--config', 'wrangler.telegram-drain.production.toml', '--format', 'json', '--version-id', version,
  '--search', PILOT_EVENT];

// CLI errors get only fixed categories; raw stderr is never forwarded or saved.
export function classifyTailError(chunk) {
  const text = String(chunk).slice(0, 4096);
  if (/A sampling rate must be between/.test(text)) return 'invalid_sampling_rate';
  if (/Failed to write to log file/.test(text)) return 'log_sink';
  if (/Authentication error|code: 10000/.test(text)) return 'authentication';
  if (/not authorized|not allowed|code: 10001/i.test(text)) return 'authorization';
  if (/ECONN|ETIMEDOUT|Could not connect|Network connection lost/.test(text)) return 'connection';
  return 'unknown';
}

export function createTailErrorClassifier() {
  let suffix = '', category = 'unknown';
  return chunk => {
    suffix = (suffix + String(chunk).slice(-4096)).slice(-4096);
    const next = classifyTailError(suffix);
    if (next !== 'unknown') category = next;
    return category;
  };
}

export async function assertDiscardLogSink(path) {
  if (typeof path !== 'string' || !path.endsWith('.log')
    || !(await lstat(path)).isSymbolicLink() || await readlink(path) !== '/dev/null') {
    throw new Error('observer_log_sink_invalid');
  }
}

export async function main(env = process.env, output = process.argv[2]) {
  if (!/^[a-f0-9]{40}$/.test(env.APPROVED_SHA || '') || !output) throw new Error('observer_source');
  const deployedSource = env.DEPLOYED_SOURCE_SHA || env.APPROVED_SHA;
  if (!/^[a-f0-9]{40}$/.test(deployedSource)) throw new Error('observer_source');
  await assertDiscardLogSink(env.WRANGLER_LOG_PATH);
  const before = await snapshot(env);
  if (before.source_sha !== deployedSource) throw new Error('observer_version_source');
  const pilotSlot=creativePilotObserverSlot(env);
  if(pilotSlot!==null&&!creativePilotCaptureWindow(pilotSlot,Date.now()))throw Error('pilot_observer_window');
  const participantsBefore=pilotSlot===null?null:await snapshotCreativePilotParticipants(env);
  if(pilotSlot!==null&&!creativePilotCaptureWindow(pilotSlot,Date.now()))throw Error('pilot_observer_window');
  const records = [], gmailRecords = [], pilotRecords=[];
  let reason = 'window_complete', stopRequested = false, force, tailExitCode = null, tailError = 'unknown';
  const child = spawn(process.execPath, pilotSlot===null?tailArguments(before.version):creativePilotTailArguments(before.version), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: env.WRANGLER_LOG_PATH },
  });
  const stop = why => {
    if (stopRequested) return;
    stopRequested = true; reason = why; child.kill('SIGINT');
    force = setTimeout(() => child.kill('SIGKILL'), 5000);
  };
  const deadline = setTimeout(() => stop('window_complete'), OBSERVE_MS);
  const consume = jsonFrames(envelope => {
    if(pilotSlot!==null){
      for(const record of extractCreativePilotEvidence(envelope,before.version,pilotSlot)){
        if(pilotRecords.length>=MAX_RECORDS){stop('record_limit');break;}
        pilotRecords.push(record);
      }
      // Keep the full bounded observation window; never stop on first
      // acknowledgement or an unrelated backend success.
      return;
    }
    for (const record of extractGmailDiagnostics(envelope, before.version)) {
      if (gmailRecords.length >= MAX_RECORDS) { stop('record_limit'); break; }
      gmailRecords.push(record);
      console.log(JSON.stringify({ event: 'gmail_shared_drain_observation', ...record }));
    }
    for (const record of extractDiagnostics(envelope, before.version)) {
      if (records.length >= MAX_RECORDS) { stop('record_limit'); break; }
      records.push(record);
      console.log(JSON.stringify(record));
    }
    if (hasMixed401(records)) stop('natural_401_with_neighbor_success');
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { try { consume(chunk); } catch { stop('frame_limit'); } });
  const classifyStderr = createTailErrorClassifier();
  child.stderr.on('data', chunk => { tailError = classifyStderr(chunk); }); // Raw stderr is discarded; only a closed enum survives.
  await new Promise(resolve => {
    child.on('error', () => { reason = 'tail_start_failed'; resolve(); });
    child.on('close', code => { tailExitCode = Number.isInteger(code) && code >= 0 && code <= 255 ? code : null; if (!stopRequested) reason = 'tail_closed'; resolve(); });
  });
  clearTimeout(deadline); clearTimeout(force);
  const after = await snapshot(env);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('observer_runtime_changed');
  if(pilotSlot!==null){
    const participantsAfter=await snapshotCreativePilotParticipants(env);
    if(JSON.stringify(participantsBefore)!==JSON.stringify(participantsAfter))throw Error('pilot_participants_drift');
    const captureComplete=reason==='window_complete'&&Date.now()>=pilotSlot+420000&&tailError==='unknown';
    const summary=captureComplete?summarizeCreativePilotEvidence(pilotRecords,before.version,pilotSlot):{outcome:'unobserved',record:null};
    await writeFile(output,JSON.stringify({schema_version:1,event:PILOT_EVENT,slot:pilotSlot,
      worker_version:before.version,source_sha:deployedSource,capture_complete:captureComplete,
      participants:participantsAfter,
      stop_reason:reason,tail_error:tailError,outcome:summary.outcome,records:captureComplete?pilotRecords:[]},null,2),{mode:0o600});
    console.log(JSON.stringify({event:PILOT_EVENT,slot:pilotSlot,outcome:summary.outcome,capture_complete:captureComplete}));
    if(!captureComplete)process.exitCode=1;
    return;
  }
  await writeFile(output, JSON.stringify({ schema_version: 1, source_sha: deployedSource, observer_source_sha: env.APPROVED_SHA, snapshot: after,
    stopped_at: new Date().toISOString(), stop_reason: reason, tail_exit_code: tailExitCode, tail_error: tailError, natural_401_captured: hasMixed401(records), records, gmail_records: gmailRecords }, null, 2), { mode: 0o600 });
  console.log(`Backend auth observer: ${reason}; safe_records=${records.length}`);
  if (['frame_limit', 'tail_start_failed', 'tail_closed'].includes(reason)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('backend_auth_observer_failed'); process.exitCode = 1; });
}
