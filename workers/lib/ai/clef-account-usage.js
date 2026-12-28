// The shared Cloudflare account's Workers AI usage, as the Clef shadow needs it.
//
// HOLD: there is no reader. Checked 2026-12-28: the Analytics SQL API documents
// no Workers AI dataset (its catalog is per account and needs a token to list),
// its event datasets are often sampled, and Cloudflare says GraphQL analytics
// are not a billing measure. A later reader must return the shape below from an
// aggregate documented as unsampled and account-wide, under a separately
// approved read-only analytics grant. Even then the reading lags and other
// traffic runs in parallel, so on Workers Paid it cannot guarantee a zero bill.
//
//   { source: 'cloudflare_account_usage', aggregate: 'account_utc_day',
//     utcDate: 'YYYY-MM-DD', usedNeurons, sampling: 'none',
//     completeThrough: epoch ms the total includes everything up to,
//     observedAt: epoch ms of the query }
export const ACCOUNT_USAGE_HOLD = 'no_documented_exact_neuron_aggregate';
export const accountNeuronReader = () => undefined;

const FREE_DAILY_NEURONS = 10000;
// Left for the other Workers AI users of the same account.
export const OTHER_TRAFFIC_RESERVE = 5000;
const MAX_LAG_MS = 60_000;

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const recent = (at, now) => Number.isFinite(at) && at <= now && now - at <= MAX_LAG_MS && day(at) === day(now);

// Absent, sampled, another day, lagging or short of room: no call.
export const hasNeuronHeadroom = (snapshot, neurons, now) => snapshot?.source === 'cloudflare_account_usage'
  && snapshot.aggregate === 'account_utc_day' && snapshot.utcDate === day(now) && snapshot.sampling === 'none'
  && Number.isFinite(snapshot.usedNeurons) && snapshot.usedNeurons >= 0
  && recent(snapshot.observedAt, now) && recent(snapshot.completeThrough, now)
  && snapshot.completeThrough <= snapshot.observedAt
  && snapshot.usedNeurons + neurons + OTHER_TRAFFIC_RESERVE <= FREE_DAILY_NEURONS;
