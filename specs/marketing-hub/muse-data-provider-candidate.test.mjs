import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMuseBatch } from './muse-data-provider-candidate.mjs';
const fixture = {
  "policy": {
    "account_ref": "pilot-ig",
    "period_start": "2026-11-29",
    "period_end": "2026-12-06",
    "period_end_at": "2026-12-06T00:00:00.000Z",
    "timezone": "Europe/London",
    "source_surface": "instagram_insights",
    "coverage": "all_distribution",
    "definitions": {
      "views": "views-v1",
      "accounts_reached": "accounts-reached-v1"
    }
  },
  "nowMs": 1796580000000,
  "batch": {
    "v": 1,
    "batch_id": "muse-batch-11111111-1111-4111-8111-111111111111",
    "account_ref": "pilot-ig",
    "period_start": "2026-11-29",
    "period_end": "2026-12-06",
    "timezone": "Europe/London",
    "source_surface": "instagram_insights",
    "coverage": "all_distribution",
    "observed_at": "2026-12-06T17:00:00.000Z",
    "observations": [
      {
        "metric": "views",
        "definition_id": "views-v1",
        "unit": "count",
        "status": "observed",
        "value": 100,
        "reason": null,
        "evidence_ref": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      },
      {
        "metric": "accounts_reached",
        "definition_id": "accounts-reached-v1",
        "unit": "count",
        "status": "unavailable",
        "value": null,
        "reason": "not_shown",
        "evidence_ref": null
      }
    ]
  }
};
function exercise(validate, f, check) {
  const copy=()=>JSON.parse(JSON.stringify(f.batch));
  const run=(b)=>validate(b,f.policy,f.nowMs);
  const good=run(copy());
  check("valid batch",good.ok===true);
  check("unknown remains null",good.normalized.observations[0].value===null);
  const order=copy();order.observations.reverse();
  check("stable canonical order",run(order).canonical===good.canonical);
  const zero=copy();zero.observations[0].value=0;
  check("zero is observed",run(zero).ok&&run(zero).normalized.observations[1].value===0);
  const cases=[
    ["extra field",b=>{b.client_name="synthetic";},"batch-shape"],
    ["foreign account",b=>{b.account_ref="other";},"scope-mismatch"],
    ["wrong period",b=>{b.period_end="2026-12-07";},"scope-mismatch"],
    ["wrong distribution",b=>{b.coverage="organic_only";},"scope-mismatch"],
    ["future observation",b=>{b.observed_at="2026-12-07T00:00:00.000Z";},"observation-time"],
    ["invalid calendar date",b=>{b.observed_at="2026-02-30T00:00:00.000Z";},"observation-time"],
    ["observation before window end",b=>{b.observed_at="2026-12-05T00:00:00.000Z";},"observation-time"],
    ["bad batch identity",b=>{b.batch_id="not-an-id";},"batch-identity"],
    ["missing metric",b=>{b.observations.pop();},"metric-set"],
    ["duplicate metric",b=>{b.observations[1]=b.observations[0];},"duplicate-metric"],
    ["unknown metric",b=>{b.observations[0].metric="paid_spend";},"metric-definition"],
    ["definition mismatch",b=>{b.observations[0].definition_id="different";},"metric-definition"],
    ["negative count",b=>{b.observations[0].value=-1;},"observed-value"],
    ["fractional count",b=>{b.observations[0].value=1.5;},"observed-value"],
    ["unsafe count",b=>{b.observations[0].value=Number.MAX_SAFE_INTEGER+1;},"observed-value"],
    ["absent evidence",b=>{b.observations[0].evidence_ref=null;},"observed-value"],
    ["unknown is not zero",b=>{b.observations[1].value=0;},"unavailable-value"],
    ["unapproved unknown reason",b=>{b.observations[1].reason="free text";},"unavailable-value"],
    ["freeform observation field",b=>{b.observations[0].note="synthetic";},"observation-shape"]
  ];
  for(const [name,mutate,code] of cases){const b=copy();mutate(b);const r=run(b);check(name,!r.ok&&r.code===code);}
}
test('M08 synthetic validation contract',()=>exercise(validateMuseBatch,fixture,(name,pass)=>assert.ok(pass,name)));

// The policy is rejected even if an untrusted batch matches its invalid values.
test('M08 server policy and civil-time boundaries',()=>{
 const f=structuredClone(fixture);
 for(const change of [null,{}, {...f.policy,timezone:"GB"}, {...f.policy,timezone:"Europe/London "},
   {...f.policy,period_start:"2026-11-30"}, {...f.policy,period_end:"2026-02-30"},
   {...f.policy,period_end_at:"2026-12-06T01:00:00.000Z"},
   {...f.policy,definitions:{Views:"views-v1"}},
   {...f.policy,source_surface:"unknown"}]){
   assert.deepEqual(validateMuseBatch(f.batch,change,f.nowMs),{ok:false,code:"policy"});
 }
 const start={...f.batch,observed_at:f.policy.period_end_at};
 assert.equal(validateMuseBatch(start,f.policy,f.nowMs).ok,true);
 const end={...f.batch,observed_at:new Date(f.nowMs).toISOString()};
 assert.equal(validateMuseBatch(end,f.policy,f.nowMs).ok,true);
 for(const observed_at of [new Date(Date.parse(f.policy.period_end_at)-1).toISOString(),new Date(f.nowMs+1).toISOString()]){
   assert.equal(validateMuseBatch({...f.batch,observed_at},f.policy,f.nowMs).code,"observation-time");
 }
 // Summer local midnight is 23:00 UTC on the preceding civil date.
 const p={...f.policy,period_start:"2026-07-01",period_end:"2026-07-08",period_end_at:"2026-07-07T23:00:00.000Z"};
 const b={...f.batch,period_start:p.period_start,period_end:p.period_end,observed_at:p.period_end_at};
 assert.equal(validateMuseBatch(b,p,f.nowMs).ok,true);
 assert.equal(validateMuseBatch(b,{...p,period_end_at:"2026-07-08T00:00:00.000Z"},f.nowMs).code,"policy");
});
