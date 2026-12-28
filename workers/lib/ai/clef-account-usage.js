// The shared Cloudflare account's Workers AI usage, as the Clef shadow needs it.
//
// HOLD: the reader below can only produce an estimate, which the guard refuses.
// Checked 2026-12-28: events datasets of the Analytics SQL API are adaptively
// sampled and nothing documents a completeness watermark, so the reading says
// sampling 'adaptive' and completeThrough null. SUM is already sample-weighted;
// multiplying by sampleInterval would count it twice. Column names are not in
// the public docs. An authorized read-only listing of this account's catalog,
// relayed by the owner's coordinator, showed events.aiInference (adaptive) with
// neurons Float64, timestamp DateTime, sampleInterval Int64 and modelId: a fact
// about one account on that day, not a stable public schema.
//   https://developers.cloudflare.com/analytics/sql-api/workers-binding/
//   https://developers.cloudflare.com/analytics/sql-api/datasets/
export const ACCOUNT_USAGE_HOLD = 'no_documented_exact_neuron_aggregate';
export const ACCOUNT_USAGE_SQL = 'SELECT SUM(neurons) AS neurons FROM events.aiInference'
  + ' WHERE timestamp >= $dayStart AND timestamp < $observedAt';
const QUERY_TIMEOUT_MS = 2000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The native binding, account-scoped by the platform: one aggregate, no rows,
// no token. Absent unless an owner adds `[analytics]` to the Worker.
export const accountNeuronReader = (env, now = Date.now) => async () => {
  if (typeof env?.ANALYTICS_SQL?.query !== 'function') return undefined;
  const observedAt = now();
  const utcDate = day(observedAt);
  let timer;
  try {
    const result = await Promise.race([
      env.ANALYTICS_SQL.query({ query: ACCOUNT_USAGE_SQL, params: {
        dayStart: `${utcDate}T00:00:00.000Z`, observedAt: new Date(observedAt).toISOString(),
      } }),
      new Promise((resolve) => { timer = setTimeout(resolve, QUERY_TIMEOUT_MS, null); }),
    ]);
    // Exactly one row of exactly one finite number, on the day it was asked for.
    if (result?.rows !== 1 || !Array.isArray(result.data) || result.data.length !== 1) return undefined;
    const row = result.data[0];
    if (!row || Object.keys(row).join() !== 'neurons') return undefined;
    const used = row.neurons;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || day(now()) !== utcDate) return undefined;
    return { source: 'cloudflare_account_usage', aggregate: 'account_utc_day', utcDate, usedNeurons: used,
      sampling: 'adaptive', completeThrough: null, observedAt };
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
