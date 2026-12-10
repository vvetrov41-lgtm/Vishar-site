// Candidate contract for a single selected ad. No RPC or active screen wiring.
// Never render a report for a different account, ad, timezone or period.
export interface CreativeObservationScope {
  account_id: string; ad_id: string; timezone: string; since: string; until: string;
}
export interface CreativeObservation {
  source: 'meta_activity' | 'approved_operation_readback';
  event_type: 'create_ad' | 'update_ad_creative' | 'edit_and_update_ad_creative' | 'creative_readback';
  at: string; attempt_started_at: string | null;
  detail: string; old_creative_id: string | null; new_creative_id: string | null;
  first_observed_at: string; last_observed_at: string;
}
export interface CreativeObservationReport extends CreativeObservationScope {
  version: 1; status: 'observations_present' | 'no_observations';
  history_complete: false; truncated: boolean; observations: CreativeObservation[];
}
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{1,24}$/.test(v);
const timestamp = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) return false;
  const time = Date.parse(v);
  return Number.isFinite(time) && new Date(time).toISOString() === v;
};
const unknownDetails = new Set(['missing', 'unsupported', 'oversized', 'malformed', 'conflicting_or_invalid', 'untyped_scalar', 'unrecognized']);
const metaEvents = new Set(['create_ad', 'update_ad_creative', 'edit_and_update_ad_creative']);
function validFact(v: unknown): v is CreativeObservation {
  if (!exact(v, ['source','event_type','at','attempt_started_at','detail','old_creative_id','new_creative_id','first_observed_at','last_observed_at']) ||
      !timestamp(v.at) || !timestamp(v.first_observed_at) || !timestamp(v.last_observed_at) ||
      v.first_observed_at > v.last_observed_at || Date.parse(v.at) > Date.parse(v.first_observed_at) + 60000 ||
      typeof v.detail !== 'string' || typeof v.event_type !== 'string') return false;
  const a = v.old_creative_id, b = v.new_creative_id;
  if ((a !== null && !id(a)) || (b !== null && !id(b))) return false;
  if (v.source === 'approved_operation_readback') {
    return v.event_type === 'creative_readback' && timestamp(v.attempt_started_at) &&
      v.attempt_started_at <= v.at && v.detail === 'pair' && id(a) && id(b) && a !== b;
  }
  if (v.source !== 'meta_activity' || !metaEvents.has(v.event_type) || v.attempt_started_at !== null) return false;
  if (v.detail === 'pair') return id(a) && id(b);
  if (v.detail === 'one_sided') return (a === null) !== (b === null);
  return unknownDetails.has(v.detail) && a === null && b === null;
}
// Identity of an observation as represented on the wire, within one report.
export function creativeObservationRowKey(event: CreativeObservation): string {
  return JSON.stringify([event.at,event.source,event.event_type,event.attempt_started_at,event.detail,event.old_creative_id,event.new_creative_id]);
}
export function parseCreativeObservationReport(value: unknown, scope: CreativeObservationScope): CreativeObservationReport | null {
  if (!exact(value, ['version','account_id','ad_id','timezone','since','until','status','history_complete','truncated','observations']) ||
      value.version !== 1 || value.history_complete !== false || typeof value.truncated !== 'boolean' ||
      value.account_id !== scope.account_id || value.ad_id !== scope.ad_id || value.timezone !== scope.timezone ||
      value.since !== scope.since || value.until !== scope.until || !Array.isArray(value.observations) ||
      value.observations.length > 100 || !value.observations.every(validFact) ||
      value.status !== (value.observations.length ? 'observations_present' : 'no_observations') ||
      (value.truncated && value.observations.length !== 100)) return null;
  try {
    const localDate = new Intl.DateTimeFormat('en-CA', {timeZone: scope.timezone, year:'numeric', month:'2-digit', day:'2-digit'});
    const observationKeys = new Set<string>();
    for (let i = 0; i < value.observations.length; i++) {
      const row = value.observations[i] as CreativeObservation;
      const rowKey = creativeObservationRowKey(row);
      if (observationKeys.has(rowKey)) return null;
      observationKeys.add(rowKey);
      const parts = localDate.formatToParts(new Date(row.at));
      const part = (type: string) => parts.find(p => p.type === type)?.value;
      const day = [part('year'),part('month'),part('day')].join('-');
      if (day < scope.since || day > scope.until || (i > 0 && row.at > value.observations[i-1].at)) return null;
    }
  } catch { return null; }
  return value as unknown as CreativeObservationReport;
}
