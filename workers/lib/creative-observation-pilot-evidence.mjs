// Closed, sanitized evidence for the two-ad acceptance pilot. Not ordinary collection.
export const PILOT_EVENT='creative_observation_pilot_v1';
export const PILOT_EXPECTED=2;
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
export const validPilotSlot=n=>Number.isSafeInteger(n)&&/^[1-9][0-9]{12}$/.test(String(n))&&n%300000===0;
// Cloudflare natural cron events can carry scheduledTime slightly after the
// UTC boundary (production readback RC1517: +10 seconds). Keep the configured
// slot canonical and accept only a narrow, forward offset; never an adjacent tick.
export const PILOT_SCHEDULE_OFFSET_MS=30000;
export const matchesPilotScheduledTime=(slot,scheduledTime)=>validPilotSlot(slot)&&
  Number.isSafeInteger(scheduledTime)&&scheduledTime>=slot&&scheduledTime-slot<PILOT_SCHEDULE_OFFSET_MS;
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=PILOT_EXPECTED;
export function pilotSummary(value) {
  if(!exact(value,['status','accepted','failed','throttled'])||
     !['accepted','failed','throttled'].every(k=>count(value[k]))||
     value.accepted+value.failed+value.throttled!==PILOT_EXPECTED||
     (value.failed===0?value.status!=='ok':value.status!=='partial_failure'))return null;
  return {accepted:value.accepted,failed:value.failed,throttled:value.throttled};
}
export function pilotRecord(slot,outcome,counts=null) {
  if(!validPilotSlot(slot))return null;
  const record={event:PILOT_EVENT,slot,expected:PILOT_EXPECTED,outcome,
    accepted:counts?.accepted??null,throttled:counts?.throttled??null,failed:counts?.failed??null};
  return sanitizePilotRecord(record);
}
export function sanitizePilotRecord(v) {
  if(!exact(v,['event','slot','expected','outcome','accepted','throttled','failed'])||
    v.event!==PILOT_EVENT||!validPilotSlot(v.slot)||v.expected!==PILOT_EXPECTED)return null;
  const {accepted,throttled,failed}=v;
  const empty=[accepted,throttled,failed].every(x=>x===null);
  const bounded=[accepted,throttled,failed].every(count)&&accepted+throttled+failed===PILOT_EXPECTED;
  if(v.outcome==='skipped'? !empty:
     v.outcome==='accepted'? !(bounded&&accepted===PILOT_EXPECTED&&throttled===0&&failed===0):
     v.outcome==='limited'? !(bounded&&throttled>0&&failed===0):
     v.outcome==='error'? !(empty||(bounded&&failed>0)):true)return null;
  return {event:PILOT_EVENT,slot:v.slot,expected:PILOT_EXPECTED,outcome:v.outcome,accepted,throttled,failed};
}
