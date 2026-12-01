// Server-to-server Meta funnel aggregates for the Vishar Meta Analytics Worker.
//
//   GET /internal/meta-funnel?account_id=act_<digits>&since=YYYY-MM-DD&until=YYYY-MM-DD
//   x-vishar-timestamp: <unix seconds>
//   x-vishar-signature: hex HMAC-SHA256(key_for_account,
//     "vishar-crm-funnel\nv1\n<timestamp>\n<account_id>\n<since>\n<until>")
//
// Contract: docs/integrations/meta-crm-funnel.md. Aggregates only; the
// database function decides the artist from the verified ad account registry
// and suppresses small counts. Nothing here reads or returns personal data.
//
// Off unless META_FUNNEL_KEYS (secret JSON {"act_…": "<>=32 chars>"}) holds a
// key for the requested account. Unknown, disabled or unauthenticated requests
// all answer 404 with no body detail, the same as an unknown path, and no CORS.

import { createSupabaseClient } from '../lib/supabase.js';

const PATH = '/internal/meta-funnel';
const MAX_SKEW_SECONDS = 300;
const MIN_KEY_LENGTH = 32;
const ACCOUNT = /^act_[0-9]{5,30}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
});

export const signingInput = (ts, account, since, until) =>
  ['vishar-crm-funnel', 'v1', String(ts), account, since, until].join('\n');

export function isMetaFunnelPath(request) {
  try {
    return new URL(request.url).pathname === PATH;
  } catch {
    return false;
  }
}

function notFound() {
  return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
}

function keyFor(env, account) {
  let keys;
  try {
    keys = JSON.parse(typeof env?.META_FUNNEL_KEYS === 'string' ? env.META_FUNNEL_KEYS : '');
  } catch {
    keys = null;
  }
  const legacy = keys && typeof keys === 'object' && !Array.isArray(keys) ? keys[account] : undefined;
  // Kristina's HMAC credential is a separate secret binding, so provisioning
  // cannot replace Vladimir's existing JSON map. No other account may use it.
  const key = legacy ?? (account === 'act_899170029105750' ? env?.META_FUNNEL_KEY_KRISTINA : undefined);
  return typeof key === 'string' && key.length >= MIN_KEY_LENGTH ? key : '';
}

function validDay(value) {
  if (!DAY.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

async function hmacHex(key, input) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(input));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Length-independent comparison of two lowercase hex strings. */
function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// Only the fields of the contract leave the Worker, rebuilt one by one.
const ID = /^[0-9]{10,25}$/;
const METRICS = ['enquiries', 'consultations', 'confirmed_projects', 'deposits_count', 'deposits_minor'];
const BOOKED_METRIC = 'booked_tattoo_enquiries';
// Transitional compatibility: older database revisions omit the new field.
// Once present, the producer must return it consistently, including null.
function validBookedMetric(row) {
  const v = row[BOOKED_METRIC];
  return v === null || (Number.isSafeInteger(v) && (v === 0 || v >= 3)
    && Number.isSafeInteger(row.enquiries) && row.enquiries >= 3 && v <= row.enquiries);
}
// Only exact complete calendar months may carry additional campaign totals.
// The daily-ad values still use suppression and are never expanded or inferred.
function fullCalendarMonth(since, until) {
  if (!DAY.test(since || '') || !DAY.test(until || '') || !since.endsWith('-01')) return false;
  const year = Number(since.slice(0, 4)), month = Number(since.slice(5, 7));
  return Number.isInteger(year) && month >= 1 && month <= 12
    && new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) === until;
}
export function projectFunnel(payload, account, since, until) {
  if (!payload || payload.version !== 1 || payload.account_id !== account
      || !Array.isArray(payload.rows) || payload.rows.length > 5000) return null;
  const rows = [];
  const hasBookedMetric = payload.rows.some(r => r && Object.hasOwn(r, BOOKED_METRIC));
  for (const r of payload.rows) {
    if (!r || !DAY.test(r.date) || typeof r.ad_id !== 'string' || !ID.test(r.ad_id)) return null;
    const row = { date: r.date, ad_id: r.ad_id };
    if (typeof r.campaign_id === 'string' && ID.test(r.campaign_id)) row.campaign_id = r.campaign_id;
    for (const m of METRICS) {
      const v = r[m];
      if (v !== null && !(Number.isSafeInteger(v) && v >= 0)) return null;
      row[m] = v;
    }
    if (hasBookedMetric) {
      if (!Object.hasOwn(r, BOOKED_METRIC)) return null;
      row[BOOKED_METRIC] = r[BOOKED_METRIC];
      if (!validBookedMetric(row)) return null;
    }
    rows.push(row);
  }
  const result = { version: 1, account_id: account, currency: 'GBP', date_basis: 'meta_account_local', rows };
  if (Object.hasOwn(payload, 'campaign_totals')) {
    if (!fullCalendarMonth(since, until) || !Array.isArray(payload.campaign_totals)
        || payload.campaign_totals.length > 5000) return null;
    const seen = new Set(), totals = [];
    for (const r of payload.campaign_totals) {
      if (!r || typeof r.campaign_id !== 'string' || !ID.test(r.campaign_id)
          || seen.has(r.campaign_id)) return null;
      seen.add(r.campaign_id);
      const row = { campaign_id: r.campaign_id };
      for (const m of METRICS) {
        const v = r[m];
        if (v !== null && !(Number.isSafeInteger(v) && v >= 0)) return null;
        if (m !== 'deposits_minor' && (v === 1 || v === 2)) return null;
        row[m] = v;
      }
      if (row.deposits_count === null && row.deposits_minor !== null) return null;
      if (Object.hasOwn(r, BOOKED_METRIC) !== hasBookedMetric) return null;
      if (hasBookedMetric) {
        row[BOOKED_METRIC] = r[BOOKED_METRIC];
        if (!validBookedMetric(row)) return null;
      }
      // Defence in depth: even a signed backend must not disclose a monthly
      // secondary metric if an ad/day cell of the same campaign was hidden.
      // Their joint subset relationships could reconstruct hidden enquiries.
      const daily = rows.filter((d) => d.campaign_id === r.campaign_id);
      if (daily.length === 0) return null;
      for (const metric of ['consultations', 'confirmed_projects', 'deposits_count', 'deposits_minor']) {
        if (row[metric] !== null && daily.some((d) => d[metric] === null)) return null;
      }
      if (hasBookedMetric && row[BOOKED_METRIC] !== null) {
        if (daily.some(d => d[BOOKED_METRIC] === null || d.enquiries === null)
          || row[BOOKED_METRIC] !== daily.reduce((sum,d) => sum+d[BOOKED_METRIC],0)) return null;
      }
      totals.push(row);
    }
    result.campaign_totals = totals;
  }
  return result;
}

export async function handleMetaFunnelRequest(request, env, { fetchImpl = fetch, now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (request.method !== 'GET') return notFound();
  const url = new URL(request.url);
  const params = url.searchParams;
  const account = params.get('account_id') || '';
  const since = params.get('since') || '';
  const until = params.get('until') || '';
  if ([...params.keys()].some((k) => !['account_id', 'since', 'until'].includes(k))) return notFound();
  if (!ACCOUNT.test(account) || !validDay(since) || !validDay(until) || until < since) return notFound();
  if (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`) > 89 * 86400000) return notFound();

  const key = keyFor(env, account);
  if (!key) return notFound();
  const tsHeader = request.headers.get('x-vishar-timestamp') || '';
  const signature = (request.headers.get('x-vishar-signature') || '').toLowerCase();
  if (!/^\d{9,11}$/.test(tsHeader) || !HEX64.test(signature)) return notFound();
  if (Math.abs(now() - Number(tsHeader)) > MAX_SKEW_SECONDS) return notFound();
  const expected = await hmacHex(key, signingInput(tsHeader, account, since, until));
  if (!sameHex(signature, expected)) return notFound();

  let payload;
  try {
    const supabase = createSupabaseClient(env, fetchImpl);
    payload = await supabase.rpc('service_meta_crm_funnel', {
      p_ad_account_id: account.slice(4),
      p_since: since,
      p_until: until,
    });
  } catch {
    return new Response(JSON.stringify({ error: 'crm_unavailable' }), { status: 503, headers: HEADERS });
  }
  const body = projectFunnel(payload, account, since, until);
  if (!body) return new Response(JSON.stringify({ error: 'crm_invalid_response' }), { status: 502, headers: HEADERS });
  return new Response(JSON.stringify(body), { status: 200, headers: HEADERS });
}
