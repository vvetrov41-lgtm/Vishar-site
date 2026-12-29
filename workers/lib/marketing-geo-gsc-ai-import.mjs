// Marketing Hub consumer of the offline `geo-hub-gsc-ai-export` v1/v2 file: Search
// Console generative AI totals for one project and one Monday-to-Sunday Pacific
// week. Contract and reference check/merge: Vishar-GEO-Operations
// `import-contract.md` and `geo_gsc_ai_export.py`.
//
// Pure and unmounted: no route, flag, network or storage. It shares only the
// strict JSON reader and the digest with the WebSearch importer; neither parser
// accepts the other's file. Nothing in the file is verified: the answers were
// saved and described by a person.

import { GeoImportError, geoDigest, parseStrict } from './marketing-geo-import.mjs';

// The one accepted `period.timezone` of each schema. v1 wrote "UTC" over Pacific
// date labels; v2 says Pacific. Dates are read as they are, never converted.
const CURRENT = 'geo-hub-gsc-ai-export-v2';
const PERIOD_ZONE = Object.freeze({
  'geo-hub-gsc-ai-export-v1': 'UTC', [CURRENT]: 'America/Los_Angeles',
});
const MAX_BYTES = 20_000;
const FIXED_VALUES = Object.freeze({
  source: 'gsc', surface: 'generative_ai', timezone: 'America/Los_Angeles',
  provenance: 'owner_saved_connector_reply', data_state: 'final_requested_and_declared_not_verified',
});
// Nothing that was saved establishes any of these.
const ALWAYS_NULL = ['final_through', 'period_complete', 'position', 'brand_classification', 'ai_mode_vs_ai_overviews'];
const SCOPES = ['worldwide', 'gbr'];
const BASES = { worldwide: ['request_totals'], gbr: ['request_totals', 'country_row_of_unfiltered_request'] };
const REASONS = ['source_disabled', 'missing', 'no_totals', 'no_gbr_row'];
const FILE = [...Object.keys(FIXED_VALUES), ...ALWAYS_NULL,
  'schema', 'property', 'profile', 'gsc_property', 'period', 'records', 'unknown', 'not_measured', 'digest'];
const RECORD = ['run_id', 'revision', 'supersedes', 'scope', 'basis', 'clicks', 'impressions', 'country_rows',
  'evidence', 'digest'];
const SHORT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAIN_PROPERTY = /^sc-domain:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/;
const PREFIX_PROPERTY = /^https?:\/\/[a-z0-9.-]+\/(?:[A-Za-z0-9._~%-]+\/)*$/;

const need = (good, code) => { if (!good) throw new GeoImportError(code); };
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const text = (value, pattern = SHORT_ID) => typeof value === 'string' && pattern.test(value);
const count = (value, most) => Number.isSafeInteger(value) && value >= 0 && value <= most;
const day = (value) => text(value, /^\d{4}-\d{2}-\d{2}$/)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const runId = (start, scope, revision) => `${start}.${scope}${revision > 1 ? `.r${revision}` : ''}`;
const notAbove = (records) => {
  const by = Object.fromEntries(records.map((record) => [record.scope, record]));
  need(!by.gbr || !by.worldwide
    || (by.gbr.clicks <= by.worldwide.clicks && by.gbr.impressions <= by.worldwide.impressions), 'gbr_above_worldwide');
};

async function checkRecord(record, start) {
  need(exact(record, RECORD) && record.digest === await geoDigest(record), 'record_altered');
  need(SCOPES.includes(record.scope) && BASES[record.scope].includes(record.basis)
    && text(record.evidence, /^e-[0-9a-f]{32}$/), 'record_scope');
  need(count(record.impressions, Number.MAX_SAFE_INTEGER) && count(record.clicks, record.impressions)
    && (record.country_rows === null || (record.scope === 'worldwide' && count(record.country_rows, 400))),
  'record_counts');
  const { revision, scope } = record;
  need(count(revision, 1000) && revision > 0 && record.run_id === runId(start, scope, revision)
    && record.supersedes === (revision === 1 ? null : runId(start, scope, revision - 1)), 'record_revision');
}

/** Strict: a field the contract does not name is refused. */
export async function checkGeoGscAiExport(document) {
  need(exact(document, FILE) && typeof document.schema === 'string' && Object.hasOwn(PERIOD_ZONE, document.schema)
    && document.digest === await geoDigest(document), 'file_altered');
  need(Object.entries(FIXED_VALUES).every(([key, value]) => document[key] === value)
    && ALWAYS_NULL.every((key) => document[key] === null)
    && text(document.property) && text(document.profile) && !document.profile.toLowerCase().startsWith('audit-')
    && (text(document.gsc_property, DOMAIN_PROPERTY) || text(document.gsc_property, PREFIX_PROPERTY))
    && Array.isArray(document.not_measured) && document.not_measured.length === 2
    && document.not_measured[0] === 'pages' && document.not_measured[1] === 'queries'
    && Array.isArray(document.records) && document.records.length <= SCOPES.length, 'file_shape');
  const period = document.period;
  need(exact(period, ['start', 'end', 'timezone', 'days']) && period.timezone === PERIOD_ZONE[document.schema] && period.days === 7
    && day(period.start) && day(period.end) && new Date(`${period.start}T00:00:00Z`).getUTCDay() === 1
    && Date.parse(period.end) - Date.parse(period.start) === 6 * 86_400_000, 'file_period');
  for (const record of document.records) await checkRecord(record, period.start);
  const unknown = document.unknown;
  need(unknown !== null && typeof unknown === 'object' && !Array.isArray(unknown)
    && Object.entries(unknown).every(([scope, reason]) => SCOPES.includes(scope) && REASONS.includes(reason)),
  'file_scopes');
  // Each scope exactly once: measured or unknown, compared one by one.
  const covered = [...document.records.map((record) => record.scope), ...Object.keys(unknown)];
  need(covered.length === SCOPES.length && SCOPES.every((scope) => covered.includes(scope)), 'file_scopes');
  notAbove(document.records);
  return document;
}

export async function parseGeoGscAiExport(input) {
  need(typeof input === 'string' && new TextEncoder().encode(input).length <= MAX_BYTES, 'file_size');
  return checkGeoGscAiExport(parseStrict(input));
}

// The file's claim against what the server holds, Search Console property included.
const needAdmission = (document, artistId, admission) =>
  need(text(artistId, UUID) && admission && admission.property === document.property
    && admission.project === document.profile && admission.gsc_property === document.gsc_property
    && admission.artist_id === artistId, 'not_admitted');

/**
 * Held is a Map of entries; it is never changed, and an entry only ever gains its
 * successor or the v2 mark. All of a file or nothing. The store must pass in
 * every entry under this property and every entry with one of the file's
 * evidence references.
 */
export async function mergeGeoGscAiExport(held, document, { artistId, admission }) {
  await checkGeoGscAiExport(document);
  needAdmission(document, artistId, admission);
  const { property, profile, gsc_property: gscProperty, source, surface } = document;
  const week = { start: document.period.start, end: document.period.end, timezone: document.timezone };
  const sameProperty = (entry) => entry.property === property;
  for (const entry of held.values()) {
    need(!sameProperty(entry) || (entry.artist_id === artistId && entry.profile === profile
      && entry.gsc_property === gscProperty), 'property_of_another_project');
  }
  const out = new Map(held);
  const done = { added: 0, same: 0, replaced: 0 };
  const inWeek = (entry) => sameProperty(entry) && entry.period.start === week.start;
  const v2 = document.schema === CURRENT;
  // Once a week and scope has been seen in v2, a v1 file can no longer change it.
  const currentKey = (scope) => [...out].find(([, entry]) => inWeek(entry)
    && entry.record.scope === scope && entry.replaced_by === null)?.[0];
  for (const record of document.records) {
    need([...out.values()].every((entry) => entry.record.evidence !== record.evidence || inWeek(entry)),
      'evidence_of_another_scope');
    const key = JSON.stringify([property, source, surface, record.run_id]);
    if (out.has(key)) {
      need(out.get(key).record.digest === record.digest, 'changed_without_revision');
      if (v2) {
        const latest = currentKey(record.scope);
        out.set(latest, { ...out.get(latest), seen_v2: true });
      }
      done.same += 1;
      continue;
    }
    let seenV2 = v2;
    if (record.revision > 1) {
      const oldKey = JSON.stringify([property, source, surface, record.supersedes]);
      const old = out.get(oldKey);
      need(old && old.replaced_by === null, 'missing_lineage');
      need(v2 || !old.seen_v2, 'legacy_after_v2');
      seenV2 = v2 || old.seen_v2;
      out.set(oldKey, { ...old, replaced_by: record.run_id });
      done.replaced += 1;
    } else {
      done.added += 1;
    }
    out.set(key, {
      artist_id: artistId, property, profile, gsc_property: gscProperty, source, surface, period: week,
      record, file_digest: document.digest, replaced_by: null, seen_v2: seenV2,
    });
  }
  if (done.added + done.replaced > 0) {
    // A number held before and unknown now is a contradiction, not a correction.
    const measured = new Set(document.records.map((record) => record.scope));
    const current = [...out.values()].filter((entry) => inWeek(entry) && entry.replaced_by === null)
      .map((entry) => entry.record);
    need(current.every((record) => measured.has(record.scope)), 'held_scope_now_unknown');
    notAbove(current);
  }
  return { held: out, ...done };
}

/** Current records of one property, one per week and scope. Scopes are never added together. */
export function currentGeoGscAiRecords(held, { artistId, property }) {
  return [...held.values()]
    .filter((entry) => entry.artist_id === artistId && entry.property === property && entry.replaced_by === null)
    .sort((a, b) => a.record.run_id.localeCompare(b.record.run_id));
}
