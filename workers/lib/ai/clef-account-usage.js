// The shared Cloudflare account's Workers AI usage, as the Clef shadow needs it.
//
// HOLD: the reader below can only produce an estimate, which the guard refuses.
// Checked 2026-12-28: events datasets of the Analytics SQL API are adaptively
// sampled and nothing documents a completeness watermark, so the reading says
// sampling 'adaptive' and completeThrough null. The column name `neurons` is not
// in the public docs (the catalog needs a token to list) and is unverified; a
// wrong name throws, which is also no call.
//   https://developers.cloudflare.com/analytics/sql-api/workers-binding/
//   https://developers.cloudflare.com/analytics/sql-api/datasets/
export const ACCOUNT_USAGE_HOLD = 'no_documented_exact_neuron_aggregate';
export const ACCOUNT_USAGE_SQL = 'SELECT SUM(neurons) AS neurons FROM events.aiInference WHERE timestamp >= $dayStart';
const QUERY_TIMEOUT_MS = 2000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The native binding, account-scoped by the platform: one aggregate, no rows,
// no token. Absent unless an owner adds `[analytics]` to the Worker.
export const accountNeuronReader = (env, now = Date.now) => async () => {
  if (typeof env?.ANALYTICS_SQL?.query !== 'function') return undefined;
  const utcDate = day(now());
  let timer;
  try {
    const result = await Promise.race([
      env.ANALYTICS_SQL.query({ query: ACCOUNT_USAGE_SQL, params: { dayStart: `${utcDate}T00:00:00.000Z` } }),
      new Promise((resolve) => { timer = setTimeout(resolve, QUERY_TIMEOUT_MS, null); }),
    ]);
    const used = result?.data?.length === 1 ? Number(result.data[0].neurons ?? NaN) : NaN;
    if (!Number.isFinite(used) || used < 0) return undefined;
    return { source: 'cloudflare_account_usage', aggregate: 'account_utc_day', utcDate, usedNeurons: used,
      sampling: 'adaptive', completeThrough: null, observedAt: now() };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

const FREE_DAILY_NEURONS = 10000;
// Left for the other Workers AI users of the same account.
export const OTHER_TRAFFIC_RESERVE = 5000;
const MAX_LAG_MS = 60_000;

const recent = (at, now) => Number.isFinite(at) && at <= now && now - at <= MAX_LAG_MS && day(at) === day(now);

// Absent, sampled, another day, lagging or short of room: no call.
export const hasNeuronHeadroom = (snapshot, neurons, now) => snapshot?.source === 'cloudflare_account_usage'
  && snapshot.aggregate === 'account_utc_day' && snapshot.utcDate === day(now) && snapshot.sampling === 'none'
  && Number.isFinite(snapshot.usedNeurons) && snapshot.usedNeurons >= 0
  && recent(snapshot.observedAt, now) && recent(snapshot.completeThrough, now)
  && snapshot.completeThrough <= snapshot.observedAt
  && snapshot.usedNeurons + neurons + OTHER_TRAFFIC_RESERVE <= FREE_DAILY_NEURONS;
