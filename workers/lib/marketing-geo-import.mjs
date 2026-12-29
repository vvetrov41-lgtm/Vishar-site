// Marketing Hub consumer of the offline `geo-hub-export-v1` file.
// Contract and reference check/merge: Vishar-GEO-Operations `import-contract.md` and `geo_export.py`.
//
// Pure module: no route, no network, no storage. Only domain counts are accepted.
// `property` in the file is a claim. The server resolves it to an admission it
// owns ({ property, project, artist_id }) and states which artist is acting;
// neither is ever taken from the file. Digests detect damage, not authorship, so
// whoever accepts an upload must authenticate it first.

const SCHEMA = 'geo-hub-export-v1';
const MAX_BYTES = 1_000_000;
const CLASSES = ['branded', 'ambiguous', 'generic'];
const METRICS = ['retrieval_source', 'our_address', 'name_in_result_titles'];
const NOT_MEASURED = ['organic_rank', 'answer_citation', 'answer_mention', 'ai_visibility', 'competitor_share',
  'query_fanout', 'provider_spend', 'device'];
const FILE = ['schema', 'property', 'profile', 'period', 'source', 'surface', 'records', 'rotation', 'not_measured', 'digest'];
// One measurement: a correction may change its counts, never these.
const FIXED = ['observed', 'collector', 'engine', 'region', 'locale', 'mode', 'cohort_kind', 'cohort', 'domains', 'evidence'];
const RECORD = ['run_id', 'revision', 'supersedes', 'coverage', 'classes', 'digest', ...FIXED];

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;
const SHORT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class GeoImportError extends Error {
  constructor(code) { super(code); this.name = 'GeoImportError'; this.code = code; }
}
const need = (good, code) => { if (!good) throw new GeoImportError(code); };

/** JSON as the exporter writes it: no duplicate keys, whole numbers only. */
export function parseStrict(text) {
  let at = 0;
  const space = () => { while (' \t\n\r'.includes(text[at]) && at < text.length) at += 1; };
  const token = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    need(found, 'invalid_json');
    at = pattern.lastIndex;
    return found[0];
  };
  const string = () => JSON.parse(token(/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y));
  const value = (depth) => {
    need(depth < 12, 'invalid_json');
    space();
    const first = text[at];
    if (first === '"') return string();
    if (first === '{' || first === '[') {
      const close = first === '{' ? '}' : ']';
      const out = first === '{' ? {} : [];
      at += 1;
      space();
      if (text[at] === close) { at += 1; return out; }
      for (;;) {
        if (close === ']') out.push(value(depth + 1));
        else {
          space();
          const key = string();
          need(!Object.hasOwn(out, key), 'duplicate_key');
          space();
          need(text[at] === ':', 'invalid_json');
          at += 1;
          // defineProperty, so that "__proto__" is an ordinary (refused) key.
          Object.defineProperty(out, key, { value: value(depth + 1), enumerable: true });
        }
        space();
        const next = text[at];
        at += 1;
        if (next === close) return out;
        need(next === ',', 'invalid_json');
      }
    }
    const word = token(/null|true|false|(?:0|-?[1-9][0-9]*)(?![0-9.eE])/y);
    const parsed = JSON.parse(word);
    need(typeof parsed !== 'number' || Number.isSafeInteger(parsed), 'invalid_json');
    return parsed;
  };
  const result = value(0);
  space();
  need(at === text.length, 'invalid_json');
  return result;
}

/** The producer's canonical form: sorted keys, no spaces, `digest` left out. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function geoDigest(document) {
  const { digest: _, ...body } = document;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(body)));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const text = (value, pattern = SHORT_ID) => typeof value === 'string' && pattern.test(value);
const count = (value, most) => Number.isSafeInteger(value) && value >= 0 && value <= most;
const day = (value) => text(value, /^\d{4}-\d{2}-\d{2}$/)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const same = (a, b) => canonical(a) === canonical(b);

const runId = (record, revision) =>
  `${record.observed}.${record.evidence.slice(2)}${revision > 1 ? `.r${revision}` : ''}`;

async function checkRecord(record, period) {
  need(exact(record, RECORD) && record.digest === await geoDigest(record), 'record_altered');
  need(day(record.observed) && record.observed >= period.start && record.observed <= period.end, 'run_outside_week');
  need(record.collector === 'claude-code' && record.engine === 'claude-websearch' && record.cohort_kind === 'fixed'
    && ['standard', 'extended'].includes(record.mode) && text(record.region) && text(record.locale)
    && text(record.cohort, /^c-[0-9a-f]{32}$/) && text(record.evidence, /^e-[0-9a-f]{32}$/), 'record_scope');
  const hosts = record.domains;
  need(Array.isArray(hosts) && hosts.length > 0 && hosts.every((host) => text(host, HOST))
    && same(hosts, [...new Set(hosts)].sort()), 'record_domains');
  const revision = record.revision;
  need(count(revision, 1000) && revision > 0 && record.run_id === runId(record, revision)
    && record.supersedes === (revision === 1 ? null : runId(record, revision - 1)), 'record_revision');

  need(exact(record.classes, CLASSES), 'record_classes');
  let listed = 0;
  let answered = 0;
  for (const block of Object.values(record.classes)) {
    need(exact(block, ['asked', 'answered', 'results']) && count(block.asked, 1000)
      && count(block.answered, block.asked) && exact(block.results, METRICS), 'record_classes');
    for (const result of Object.values(block.results)) {
      // Nothing measured is unknown (null), never zero.
      need(exact(result, ['yes', 'of']) && count(result.of, block.answered)
        && (result.of === 0 ? result.yes === null : count(result.yes, result.of)), 'record_denominator');
    }
    const cited = block.results.retrieval_source;
    const ours = block.results.our_address;
    need(cited.of === ours.of && (cited.yes === null || cited.yes <= ours.yes), 'record_denominator');
    listed += block.asked;
    answered += block.answered;
  }
  const coverage = record.coverage;
  need(exact(coverage, ['listed', 'attempted', 'answered', 'status']) && count(coverage.listed, 3000)
    && count(coverage.attempted, coverage.listed) && count(coverage.answered, coverage.attempted)
    && coverage.listed === listed && coverage.answered === answered
    && coverage.status === (answered === listed ? 'complete' : 'partial'), 'record_coverage');
}

/** Strict: a field the contract does not name is refused, so free text has nowhere to hide. */
export async function checkGeoHubExport(document) {
  need(exact(document, FILE) && document.schema === SCHEMA && document.digest === await geoDigest(document), 'file_altered');
  need(text(document.property) && text(document.profile) && !document.profile.toLowerCase().startsWith('audit-')
    && document.source === 'websearch' && document.surface === 'retrieval'
    && same(document.rotation, { status: 'unknown', reason: 'not_run' })
    && same(document.not_measured, NOT_MEASURED) && Array.isArray(document.records)
    && document.records.length <= 100, 'file_shape');
  const period = document.period;
  need(exact(period, ['start', 'end', 'timezone', 'days']) && period.timezone === 'UTC' && period.days === 7
    && day(period.start) && day(period.end) && new Date(`${period.start}T00:00:00Z`).getUTCDay() === 1
    && Date.parse(period.end) - Date.parse(period.start) === 6 * 86_400_000, 'file_period');
  for (const record of document.records) await checkRecord(record, period);
  need(new Set(document.records.map((record) => record.evidence)).size === document.records.length, 'run_twice');
  return document;
}

export async function parseGeoHubExport(input) {
  need(typeof input === 'string' && new TextEncoder().encode(input).length <= MAX_BYTES, 'file_size');
  return checkGeoHubExport(parseStrict(input));
}

// The file's claim against what the server holds.
const needAdmission = (document, artistId, admission) =>
  need(text(artistId, UUID) && admission && admission.property === document.property
    && admission.project === document.profile && admission.artist_id === artistId, 'not_admitted');

const keyOf = (property, source, id) => JSON.stringify([property, source, id]);

/**
 * Held is a Map of entries; it is never changed. Every record of the file is
 * accepted or none is: a refusal throws and there is no result to store.
 * The store must pass in every entry under this property and every entry with
 * one of the file's evidence references.
 */
export async function mergeGeoHubExport(held, document, { artistId, admission }) {
  await checkGeoHubExport(document);
  needAdmission(document, artistId, admission);
  const owner = (entry) => entry.artist_id === artistId && entry.property === document.property
    && entry.profile === document.profile;
  const out = new Map(held);
  const done = { added: 0, same: 0, replaced: 0 };
  for (const entry of held.values()) {
    need(entry.property !== document.property || owner(entry), 'property_of_another_project');
  }
  for (const record of document.records) {
    const known = [...out.values()].filter((entry) => entry.record.evidence === record.evidence);
    need(known.every((entry) => owner(entry) && entry.period.start === document.period.start),
      'evidence_of_another_scope');
    const key = keyOf(document.property, document.source, record.run_id);
    if (out.has(key)) {
      need(out.get(key).record.digest === record.digest, 'changed_without_revision');
      done.same += 1;
      continue;
    }
    if (record.revision > 1) {
      const oldKey = keyOf(document.property, document.source, record.supersedes);
      const old = out.get(oldKey);
      need(old && old.replaced_by === null && FIXED.every((field) => same(old.record[field], record[field])),
        'not_a_correction');
      out.set(oldKey, { ...old, replaced_by: record.run_id });
      done.replaced += 1;
    } else {
      need(known.length === 0, 'evidence_already_held');
      done.added += 1;
    }
    out.set(key, {
      artist_id: artistId, property: document.property, profile: document.profile,
      source: document.source, surface: document.surface, period: document.period, record, replaced_by: null,
    });
  }
  return { held: out, ...done };
}

/**
 * The seam for a real store, which does not exist yet (it needs an admitted
 * schema). `transact({ property, evidence }, apply)` must run `apply(held)` and
 * save the returned Map in one transaction serialised against other imports of
 * that property and those evidence references; a throw saves nothing.
 */
export async function importGeoHubExport(input, { artistId, admissionFor, transact }) {
  const document = await parseGeoHubExport(input);
  const admission = await admissionFor(document.property);
  // Refused here, so that an unadmitted file never reads or locks held entries.
  needAdmission(document, artistId, admission);
  let counts;
  await transact(
    { property: document.property, evidence: document.records.map((record) => record.evidence) },
    async (held) => {
      const { held: next, ...done } = await mergeGeoHubExport(held, document, { artistId, admission });
      counts = done;
      return next;
    },
  );
  return counts;
}

/**
 * Current records of one artist's property. Each keeps its own engine, region,
 * locale, mode, cohort and denominators; nothing here adds or averages them.
 */
export function currentGeoRecords(held, { artistId, property }) {
  return [...held.values()]
    .filter((entry) => entry.artist_id === artistId && entry.property === property && entry.replaced_by === null)
    .sort((a, b) => a.record.run_id.localeCompare(b.record.run_id));
}
