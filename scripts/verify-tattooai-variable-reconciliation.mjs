// Fail-closed source-of-truth check for the one-time DeepSeek env-var cleanup.
// Reads only Cloudflare binding metadata; never prints values or secret payloads.
import assert from 'node:assert/strict';
import fs from 'node:fs';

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
  // First deliberate history receiver activation. No other prior value is admitted.
  ['MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED', null],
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
  const vars = trackedVars(fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'));
  const base = { success: true, result: { bindings: [
    { name: 'AI', type: 'ai' },
    { name: 'SERVICE_KEY', type: 'secret_text' },
    { name: 'MARKETING_SPEND_KEYS', type: 'secret_text' },
    { name: 'MARKETING_CREATIVE_OBSERVATION_BINDINGS', type: 'secret_text' },
    ...[...vars].map(([name, text]) => ({ name, text, type: 'plain_text' })),
  ] } };
  assert.equal(verifySnapshot(base, vars).legacyVariablePresent, false);
  const receiverSecretMissing = structuredClone(base);
  receiverSecretMissing.result.bindings = receiverSecretMissing.result.bindings.filter(item => item.name !== 'MARKETING_SPEND_KEYS');
  assert.throws(() => verifySnapshot(receiverSecretMissing, vars), /dedicated secret/);
  const historySecretMissing = structuredClone(base);
  historySecretMissing.result.bindings = historySecretMissing.result.bindings.filter(item => item.name !== 'MARKETING_CREATIVE_OBSERVATION_BINDINGS');
  assert.throws(() => verifySnapshot(historySecretMissing, vars, { pendingChanges: PENDING_CHANGES }), /Creative observation receiver requires/);
  const historyAbsent = structuredClone(base);
  historyAbsent.result.bindings = historyAbsent.result.bindings.filter(item => item.name !== 'MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED');
  assert.doesNotThrow(() => verifySnapshot(historyAbsent, vars, { pendingChanges: PENDING_CHANGES }));
  assert.throws(() => verifySnapshot(historyAbsent, vars), /missing/);
  const historyWrong = structuredClone(base);
  historyWrong.result.bindings.find(item=>item.name==='MARKETING_CREATIVE_OBSERVATION_RECEIVE_ENABLED').text='false';
  assert.throws(() => verifySnapshot(historyWrong, vars, { pendingChanges:PENDING_CHANGES }), /drift/);
  const historyWrongSecretType = structuredClone(base);
  historyWrongSecretType.result.bindings.find(item=>item.name==='MARKETING_CREATIVE_OBSERVATION_BINDINGS').type='plain_text';
  assert.throws(() => verifySnapshot(historyWrongSecretType, vars), /Creative observation receiver requires/);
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
