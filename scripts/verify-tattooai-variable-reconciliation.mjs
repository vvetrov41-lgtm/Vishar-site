// Fail-closed source-of-truth check for the one-time DeepSeek env-var cleanup.
// Reads only Cloudflare binding metadata; never prints values or secret payloads.
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Treat unknown deployment inventory as a release blocker, never as an equal snapshot.
export function deploymentIdentity(snapshot) {
  const rows = Array.isArray(snapshot?.result) ? snapshot.result : snapshot?.result?.deployments;
  const active = Array.isArray(rows) ? rows[0] : null;
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  if (snapshot?.success !== true || !nonempty(active?.id) ||
      !Array.isArray(active.versions) || active.versions.length === 0 ||
      !active.versions.every(v => nonempty(v?.version_id) &&
        typeof v.percentage === 'number' && Number.isFinite(v.percentage) &&
        v.percentage >= 0 && v.percentage <= 100)) {
    throw new Error('Cloudflare active deployment inventory unavailable or invalid');
  }
  if (new Set(active.versions.map(v => v.version_id)).size !== active.versions.length) {
    throw new Error('Cloudflare active deployment inventory contains duplicate versions');
  }
  // Allow floating-point representation noise, not a partial or excess traffic allocation.
  const total = active.versions.reduce((sum, v) => sum + v.percentage, 0);
  if (Math.abs(total - 100) > 1e-8) {
    throw new Error('Cloudflare active deployment inventory weights must total 100');
  }
  return {id: active.id, versions: active.versions.map(v => ({
    version_id: v.version_id, percentage: v.percentage
  })).sort((a,b) => a.version_id.localeCompare(b.version_id))};
}

export function soleServingVersion(snapshot) {
  const active = deploymentIdentity(snapshot);
  if (active.versions.length !== 1 || active.versions[0].percentage !== 100) {
    throw new Error('Expected exactly one active Cloudflare version serving 100 percent');
  }
  return active.versions[0].version_id;
}

export function verifyUnchangedDeployment(before, fresh) {
  assert.deepEqual(deploymentIdentity(before), deploymentIdentity(fresh),
    'Cloudflare active deployment changed before release');
}

export function trackedVars(toml) {
  const marker = /^\[vars\]\s*$/m.exec(toml);
  if (!marker) throw new Error('TattooAI production [vars] section missing');
  const rest = toml.slice(marker.index + marker[0].length);
  const next = /^\[[^\]\n]+\]\s*$/m.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;
  const values = new Map();
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)\s*=\s*("(?:\\.|[^"\\])*")\s*$/.exec(line);
    if (!match) throw new Error('Unrecognized TattooAI production variable declaration');
    if (values.has(match[1])) throw new Error('Duplicate TattooAI variable: ' + match[1]);
    const value = JSON.parse(match[2]);
    if (typeof value !== 'string') throw new Error('Non-string TattooAI variable: ' + match[1]);
    values.set(match[1], value);
  }
  if (values.size < 30 || values.get('VISHAR_ENVIRONMENT') !== 'production'
    || values.get('CRM_AGENT_ENABLED') !== 'true'
    || values.get('CRM_AI_INTAKE_ENABLED') !== 'false'
    || values.get('OUTGOING_AI_REVIEW_ENABLED') !== 'true'
    || values.has('AI_MODEL_DEEPSEEK_TEXT')) {
    throw new Error('TattooAI tracked variable contract changed');
  }
  for(const name of DORMANT_DIAGNOSTIC_FLAGS){
    if(values.get(name)!=='false')throw new Error('Diagnostic flag must remain disabled: '+name);
  }
  return values;
}

// Reviewed route changes this release applies. Before the deploy only, the
// live value may still be the previous one listed here; after the deploy the
// strict check (without the flag) requires the tracked value. Each entry names
// the exact previous value, so any other drift still aborts the release.
const DORMANT_DIAGNOSTIC_FLAGS=Object.freeze([
  'META_BOOKING_DIAGNOSTICS_ENABLED',
  'META_BOOKING_DIAGNOSTICS_CHATGPT_ENABLED',
  'META_DIAGNOSTIC_PROVIDER_SEND_ENABLED',
]);
export const PENDING_CHANGES = Object.freeze(new Map([
  // First dormant release only: absence is permitted before deployment.
  // Neither a true live flag nor a true tracked flag may pass this release.
  ...DORMANT_DIAGNOSTIC_FLAGS.map(name=>[name,null]),
  // 2026-11-17 AI eval (run 44054777839), approved by the owner 2026-11-18.
  ['AI_ROUTE_CRM_CLIENT_STATE', 'workers_ai,qwen'],
  ['AI_ROUTE_VISION_REFERENCE_EXTRACTION', 'qwen,workers_ai'],
  // Reply drafts (specs/reply-drafts), approved by the owner 2026-11-20.
  // null: the variable did not exist before this release.
  ['REPLY_DRAFTS_ENABLED', null],
  // Messages translation (CRM Messages redesign): new route flag.
  // null: the variable did not exist before this release.
  ['MESSAGE_TRANSLATION_ENABLED', null],
  // Dormant lead-magnet routes: accept absence only on the pre-release snapshot.
  ['LEAD_MAGNET_INTAKE_ENABLED', 'false'],
  ['LEAD_MAGNET_UNSUBSCRIBE_ENABLED', 'false'],
  ['LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED', null],
  ['LEAD_MAGNET_PUBLIC_ENABLED', null],
  ['LEAD_MAGNET_PDF_TRACKING_ENABLED', null],
  // First reviewed incident receiver release, after the outage RPC is live.
  ['MARKETING_SPEND_OUTAGE_ALERTS_ENABLED', null],
]));

function bindingsFrom(snapshot) {
  if (!snapshot || snapshot.success !== true || !Array.isArray(snapshot.result?.bindings)) {
    throw new Error('Cloudflare Worker settings unavailable');
  }
  const seen = new Set();
  for (const item of snapshot.result.bindings) {
    if (!item || typeof item.name !== 'string' || typeof item.type !== 'string'
      || seen.has(item.name)) throw new Error('Cloudflare binding inventory invalid');
    seen.add(item.name);
  }
  if (!snapshot.result.bindings.some(item => item.name === 'AI' && item.type === 'ai')) {
    throw new Error('Workers AI binding missing');
  }
  return snapshot.result.bindings;
}

const HISTORY_FLAG='MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED';
const HISTORY_KEY='MARKETING_CREATIVE_OBSERVATION_BINDINGS';

// Only the existing protected TattooAI release may generate this one setting.
// The tracked template must never grant permission to activate collection.
export function prepareHistoryRelease(source,snapshot,{ref,actor,owner,deployEnabled}={}){
  if(!/^release\/private-crm-rc[^/]+-tattooai-worker$/.test(ref||''))throw Error('invalid history release ref');
  const intent=/^release\/private-crm-rc[0-9]+-creative-history-(enable|disable)-tattooai-worker$/.exec(ref)?.[1]||'preserve';
  if(intent==='preserve'&&ref.includes('creative-history-'))throw Error('invalid history release intent');
  if(intent!=='preserve'&&(!owner||actor!==owner||deployEnabled!=='true'))throw Error('history activation requires protected owner release');
  if(trackedVars(source).has(HISTORY_FLAG))throw Error('history flag must not be pinned in the code template');
  const bindings=bindingsFrom(snapshot);
  const current=bindings.find(b=>b.name===HISTORY_FLAG);
  const secret=bindings.find(b=>b.name===HISTORY_KEY);
  if(current&&(current.type!=='plain_text'||!['true','false'].includes(current.text)))throw Error('invalid live history flag');
  if(secret&&secret.type!=='secret_text')throw Error('invalid live history secret type');
  const prior=current?.text??null;
  if(intent==='enable'&&prior==='true')throw Error('history receiver already enabled');
  if(intent==='disable'&&prior!=='true')throw Error('history receiver not enabled');
  const desired=intent==='enable'?'true':intent==='disable'?'false':prior;
  if(desired==='true'&&secret?.type!=='secret_text')throw Error('Creative observation receiver requires its dedicated secret');
  const config=desired===null?source:source.replace(/^\[vars\]\s*$/m,()=> '[vars]\n'+HISTORY_FLAG+' = "'+desired+'"');
  const pending=new Map(PENDING_CHANGES);
  if(intent!=='preserve')pending.set(HISTORY_FLAG,prior);
  verifySnapshot(snapshot,trackedVars(config),{allowLegacyDeepseek:true,pendingChanges:pending});
  return {config,intent,prior,desired};
}

export function verifySnapshot(snapshot, tracked, {
  allowLegacyDeepseek = false, before = null, pendingChanges = null,
} = {}) {
  const bindings = bindingsFrom(snapshot);
  if (tracked.get('MARKETING_SPEND_RECEIVE_ENABLED') === 'true'
      && !bindings.some(item => item.name === 'MARKETING_SPEND_KEYS' && item.type === 'secret_text')) {
    throw new Error('Marketing spend receiver requires its dedicated secret');
  }
  if (tracked.get('MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED') === 'true' &&
      !bindings.some(item => item.name === 'MARKETING_CREATIVE_OBSERVATION_BINDINGS' && item.type === 'secret_text')) {
    throw new Error('Creative observation receiver requires its dedicated secret');
  }
  if (tracked.has('MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED') && !['true','false'].includes(tracked.get('MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED'))) {
    throw new Error('Invalid creative observation receiver flag');
  }
  const historyBinding=bindings.find(item=>item.name===HISTORY_FLAG);
  if(historyBinding&&historyBinding.type!=='plain_text')throw Error('invalid live history flag type');
  const historySecret=bindings.find(item=>item.name===HISTORY_KEY);
  if(historySecret&&historySecret.type!=='secret_text')throw Error('invalid live history secret type');
  const replayFlag = bindings.find(item => item.name === 'BOOKING_GUARDED_LEGACY_EMAIL_REPLAY');
  if (replayFlag && replayFlag.type !== 'plain_text') {
    throw new Error('Unsafe booking legacy replay binding type');
  }
  const remote = new Map(bindings.filter(item => item.type === 'plain_text')
    .map(item => [item.name, item.text]));
  for (const [name, value] of tracked) {
    if (!remote.has(name)) {
      if (pendingChanges?.has(name) && pendingChanges.get(name) === null) continue;
      throw new Error('Tracked Cloudflare variable missing: ' + name);
    }
    if (remote.get(name) !== value
      && !(pendingChanges?.has(name) && remote.get(name) === pendingChanges.get(name))) {
      throw new Error('Tracked Cloudflare variable drift: ' + name);
    }
  }
  const remoteOnly = [...remote.keys()].filter(name => !tracked.has(name)).sort();
  if (!(remoteOnly.length === 0
    || (allowLegacyDeepseek && remoteOnly.length === 1 && remoteOnly[0] === 'AI_MODEL_DEEPSEEK_TEXT'))) {
    throw new Error('Unexpected Cloudflare variable inventory: ' + remoteOnly.join(','));
  }
  if (before) {
    const types = items => items.filter(item => item.type !== 'plain_text')
      .map(item => item.type + ':' + item.name).sort();
    assert.deepEqual(types(bindings), types(bindingsFrom(before)),
      'Non-plaintext bindings (including secrets) must remain unchanged');
  }
  return { trackedVariables: tracked.size, legacyVariablePresent: remoteOnly.length === 1 };
}

function selfTest() {
  const deployment = {id:'deploy-a',versions:[{version_id:'v1',percentage:75},{version_id:'v2',percentage:25}]};
  const inventory = {success:true,result:{deployments:[deployment]}};
  const arrayInventory = {success:true,result:[{...deployment,versions:[...deployment.versions].reverse()}]};
  assert.doesNotThrow(()=>verifyUnchangedDeployment(inventory,arrayInventory));
  const split = (weights) => ({success:true,result:[{...deployment,versions:weights.map((percentage,i)=>({version_id:'v'+(i+1),percentage}))}]});
  assert.doesNotThrow(()=>verifyUnchangedDeployment(split([12.34,87.66]),split([12.34,87.66])));
  assert.doesNotThrow(()=>deploymentIdentity(split([33.33,33.33,33.34])));
  assert.doesNotThrow(()=>deploymentIdentity(split([0,100])));
  assert.equal(soleServingVersion(split([100])),'v1');
  assert.throws(()=>soleServingVersion(split([5,95])),/exactly one/);
  assert.throws(()=>soleServingVersion(split([0,100])),/exactly one/);
  assert.throws(()=>soleServingVersion({success:true,result:[]}),/inventory/);
  const invalidInventories = [
    split([50,40]), split([50,51]), split([99.99]), split([0,0]),
    {success:true,result:[]}, {success:true,result:{deployments:[]}},
    {success:false,result:[deployment]}, {success:true,result:null},
    ...[{id:null},{id:' '},{versions:[]},{versions:null},
      {versions:[{version_id:'',percentage:100}]},
      {versions:[{version_id:'v1',percentage:'100'}]},
      {versions:[{version_id:'v1',percentage:101}]},
      {versions:[{version_id:'v1',percentage:50},{version_id:'v1',percentage:50}]}
    ].map(change=>({success:true,result:[{...deployment,...change}]}))
  ];
  for(const invalid of invalidInventories){
    assert.throws(()=>verifyUnchangedDeployment(invalid,invalid),/inventory/);
    assert.throws(()=>verifyUnchangedDeployment(inventory,invalid),/inventory/);
    assert.throws(()=>verifyUnchangedDeployment(invalid,inventory),/inventory/);
  }
  for(const change of [{id:'deploy-b'},{versions:[{version_id:'v3',percentage:100}]},
    {versions:[{version_id:'v1',percentage:60},{version_id:'v2',percentage:40}]}]){
    assert.throws(()=>verifyUnchangedDeployment(inventory,{success:true,result:[{...deployment,...change}]}),/changed before release/);
  }

  const vars = trackedVars(fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'));
  const base = { success: true, result: { bindings: [
    { name: 'AI', type: 'ai' },
    { name: 'SERVICE_KEY', type: 'secret_text' },
    { name: 'MARKETING_SPEND_KEYS', type: 'secret_text' },
    ...[...vars].map(([name, text]) => ({ name, text, type: 'plain_text' })),
  ] } };
  assert.equal(verifySnapshot(base, vars).legacyVariablePresent, false);
  const receiverSecretMissing = structuredClone(base);
  receiverSecretMissing.result.bindings = receiverSecretMissing.result.bindings.filter(item => item.name !== 'MARKETING_SPEND_KEYS');
  assert.throws(() => verifySnapshot(receiverSecretMissing, vars), /dedicated secret/);
  const template=fs.readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
  const ordinary={ref:'release/private-crm-rc1510-tattooai-worker'};
  const enable={ref:'release/private-crm-rc1510-creative-history-enable-tattooai-worker',actor:'owner',owner:'owner',deployEnabled:'true'};
  const disable={...enable,ref:'release/private-crm-rc1510-creative-history-disable-tattooai-worker'};
  const withHistory=(value,secret=true)=>{
    const result=structuredClone(base);
    if(value!==null)result.result.bindings.push({name:HISTORY_FLAG,type:'plain_text',text:value});
    if(secret)result.result.bindings.push({name:HISTORY_KEY,type:'secret_text'});
    return result;
  };
  for(const value of [null,'false','true']){
    const snapshot=withHistory(value,value==='true');
    const result=prepareHistoryRelease(template,snapshot,ordinary);
    assert.equal(result.desired,value);
    assert.equal(trackedVars(result.config).get(HISTORY_FLAG),value??undefined);
    assert.doesNotThrow(()=>verifySnapshot(snapshot,trackedVars(result.config)));
  }
  const preparedDormant=withHistory(null,true);
  assert.equal(prepareHistoryRelease(template,preparedDormant,ordinary).desired,null);
  for(const value of [null,'false']){
    const result=prepareHistoryRelease(template,withHistory(value),enable);
    assert.equal(result.desired,'true');
    assert.equal(trackedVars(result.config).get(HISTORY_FLAG),'true');
    assert.throws(()=>verifySnapshot(withHistory(value),trackedVars(result.config),{pendingChanges:PENDING_CHANGES}),/missing|drift/);
    assert.doesNotThrow(()=>verifySnapshot(withHistory('true'),trackedVars(result.config)));
  }
  assert.equal(prepareHistoryRelease(template,withHistory('true'),disable).desired,'false');
  assert.throws(()=>prepareHistoryRelease(template,withHistory(null,false),enable),/dedicated secret/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory('true',false),ordinary),/dedicated secret/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory(null),{...enable,actor:'other'}),/protected owner/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory(null),{...enable,deployEnabled:'false'}),/protected owner/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory('maybe'),ordinary),/invalid live history flag/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory('true'),enable),/already enabled/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory(null),disable),/not enabled/);
  assert.throws(()=>prepareHistoryRelease(template,withHistory(null),{ref:'release/private-crm-rc1510-creative-history-typo-tattooai-worker'}),/invalid history release intent/);
  assert.throws(()=>prepareHistoryRelease(template.replace('[vars]','[vars]\n'+HISTORY_FLAG+' = "true"'),withHistory('true'),ordinary),/must not be pinned/);
  const invalidSecret=withHistory(null);
  invalidSecret.result.bindings.find(item=>item.name===HISTORY_KEY).type='plain_text';
  assert.throws(()=>prepareHistoryRelease(template,invalidSecret,ordinary),/invalid live history secret type/);
  const receiverPaused = structuredClone(base);
  receiverPaused.result.bindings.find(item => item.name === 'MARKETING_SPEND_RECEIVE_ENABLED').text = 'false';
  assert.throws(() => verifySnapshot(receiverPaused, vars, {pendingChanges:PENDING_CHANGES}), /drift/);
  const legacy = structuredClone(base);
  legacy.result.bindings.push({ name: 'AI_MODEL_DEEPSEEK_TEXT', text: 'retired', type: 'plain_text' });
  assert.equal(verifySnapshot(legacy, vars, { allowLegacyDeepseek: true }).legacyVariablePresent, true);
  assert.throws(() => verifySnapshot(legacy, vars), /Unexpected Cloudflare/);
  const drift = structuredClone(base);
  drift.result.bindings.find(item => item.name === 'CRM_AI_INTAKE_ENABLED').text = 'true';
  assert.throws(() => verifySnapshot(drift, vars), /drift/);
  const missing = structuredClone(base);
  missing.result.bindings = missing.result.bindings.filter(item => item.name !== 'AI');
  assert.throws(() => verifySnapshot(missing, vars), /Workers AI binding missing/);
  const extra = structuredClone(base);
  extra.result.bindings.push({ name: 'NOT_TRACKED', type: 'plain_text', text: 'unexpected' });
  assert.throws(() => verifySnapshot(extra, vars, { allowLegacyDeepseek: true }), /Unexpected Cloudflare/);
  const replayFlag = 'BOOKING_GUARDED_LEGACY_EMAIL_REPLAY';
  for (const type of ['secret_text', 'json']) {
    const sameName = structuredClone(base);
    sameName.result.bindings.push({ name: replayFlag, type });
    assert.throws(() => verifySnapshot(sameName, vars), /Unsafe booking legacy replay binding type/);
    assert.throws(() => verifySnapshot(sameName, vars, { before: sameName }), /Unsafe booking legacy replay binding type/);
  }
  const replayOff = structuredClone(base);
  replayOff.result.bindings.push({ name: replayFlag, type: 'plain_text', text: 'false' });
  assert.throws(() => verifySnapshot(replayOff, vars), /Unexpected Cloudflare/);
  const pinnedOff = new Map([...vars, [replayFlag, 'false']]);
  assert.equal(verifySnapshot(replayOff, pinnedOff).trackedVariables, pinnedOff.size);
  const replayOn = structuredClone(replayOff);
  replayOn.result.bindings.find(item => item.name === replayFlag).text = 'true';
  assert.throws(() => verifySnapshot(replayOn, pinnedOff), /Tracked Cloudflare variable drift/);
  assert.throws(() => verifySnapshot(base, pinnedOff), /Tracked Cloudflare variable missing/);

  const secretLoss = structuredClone(base);
  secretLoss.result.bindings = secretLoss.result.bindings.filter(item => item.name !== 'SERVICE_KEY');
  assert.throws(() => verifySnapshot(secretLoss, vars, { before: base }), /Non-plaintext bindings/);
  for (const name of PENDING_CHANGES.keys()) assert.ok(vars.has(name), 'pending change is tracked: ' + name);
  const pending = structuredClone(base);
  for (const [name, previous] of PENDING_CHANGES) {
    if (previous === null) {
      pending.result.bindings = pending.result.bindings.filter(item => item.name !== name);
    } else {
      pending.result.bindings.find(item => item.name === name).text = previous;
    }
  }
  assert.equal(verifySnapshot(pending, vars, { pendingChanges: PENDING_CHANGES }).legacyVariablePresent, false);
  assert.throws(() => verifySnapshot(pending, vars), /drift|missing/);
  const otherValue = structuredClone(base);
  otherValue.result.bindings.find(item => item.name === 'AI_ROUTE_CRM_CLIENT_STATE').text = 'qwen';
  assert.throws(() => verifySnapshot(otherValue, vars, { pendingChanges: PENDING_CHANGES }), /drift/);
  // A pending new variable may be absent before, never present with another value.
  const wrongNew = structuredClone(base);
  wrongNew.result.bindings.find(item => item.name === 'REPLY_DRAFTS_ENABLED').text = 'maybe';
  assert.throws(() => verifySnapshot(wrongNew, vars, { pendingChanges: PENDING_CHANGES }), /drift/);
  const otherName = structuredClone(drift);
  assert.throws(() => verifySnapshot(otherName, vars, { pendingChanges: PENDING_CHANGES }), /drift/);
  const source=fs.readFileSync(new URL('../wrangler.toml', import.meta.url),'utf8');
  for(const name of DORMANT_DIAGNOSTIC_FLAGS){
    assert.throws(()=>trackedVars(source.replace(name+' = "false"',name+' = "true"')),/Diagnostic flag must remain disabled/);
    const active=structuredClone(base);
    active.result.bindings.find(item=>item.name===name).text='true';
    assert.throws(()=>verifySnapshot(active,vars,{pendingChanges:PENDING_CHANGES}),/drift/);
    const absent=structuredClone(base);
    absent.result.bindings=absent.result.bindings.filter(item=>item.name!==name);
    assert.throws(()=>verifySnapshot(absent,vars),/missing/);
    assert.doesNotThrow(()=>verifySnapshot(absent,vars,{pendingChanges:PENDING_CHANGES}));
  }
  console.log('TattooAI variable reconciliation self-test: dormant diagnostic flags and existing safety checks passed.');
}

const argv = process.argv.slice(2);
if (argv[0] === '--self-test') {
  selfTest();
} else if (argv[0] === '--verify-deployments') {
  if (argv.length !== 2 && argv.length !== 3) throw Error('One or two deployment snapshots required');
  const before = JSON.parse(fs.readFileSync(argv[1], 'utf8'));
  if (argv.length === 3) verifyUnchangedDeployment(before, JSON.parse(fs.readFileSync(argv[2], 'utf8')));
  else deploymentIdentity(before);
  console.log('Cloudflare active deployment inventory verified.');
} else if (argv[0] === '--sole-serving-version') {
  if (argv.length !== 2) throw Error('One deployment snapshot required');
  console.log(soleServingVersion(JSON.parse(fs.readFileSync(argv[1], 'utf8'))));
} else if (argv[0] === '--prepare-history') {
  const file=argv[1];
  if(!file||argv.length!==2)throw Error('Cloudflare settings snapshot path is required');
  const template=new URL('../wrangler.toml',import.meta.url);
  const result=prepareHistoryRelease(fs.readFileSync(template,'utf8'),JSON.parse(fs.readFileSync(file,'utf8')),{
    ref:process.env.GITHUB_REF_NAME,actor:process.env.GITHUB_ACTOR,owner:process.env.GITHUB_REPOSITORY_OWNER,
    deployEnabled:process.env.CRM_PRODUCTION_DEPLOY_ENABLED
  });
  fs.writeFileSync(template,result.config);
  console.log('Creative observation receiver intent: '+result.intent+'; desired state: '+(result.desired??'absent'));
} else if (argv[0] === '--check') {
  const file = argv[1];
  if (!file) throw new Error('Cloudflare settings snapshot path is required');
  const beforeAt = argv.indexOf('--compare-before');
  const before = beforeAt >= 0
    ? JSON.parse(fs.readFileSync(argv[beforeAt + 1], 'utf8')) : null;
  const tracked = trackedVars(fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'));
  const result = verifySnapshot(JSON.parse(fs.readFileSync(file, 'utf8')), tracked, {
    allowLegacyDeepseek: argv.includes('--allow-legacy-deepseek'),
    pendingChanges: argv.includes('--allow-pending-changes') ? PENDING_CHANGES : null,
    before,
  });
  console.log('Cloudflare AI bindings verified: ' + result.trackedVariables
    + ' tracked variables; DeepSeek orphan ' + (result.legacyVariablePresent ? 'present before cleanup' : 'absent') + '.');
} else {
  throw new Error('Usage: --self-test or --check settings.json [--allow-legacy-deepseek] [--allow-pending-changes] [--compare-before before.json]');
}
