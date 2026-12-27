import assert from 'node:assert/strict';
import {compareConversionAggregates} from './geo-conversion-reconciliation-candidate.mjs';
// One focused pure contract fixture. Synthetic values only; no database/provider.
const scope={property:'fixture',ga4_property_id:'123',origin:'https://example.test',source_selector_sha256:'a'.repeat(64),
  mapping_observed_at:'2026-12-20T12:00:00Z',start:'2026-12-21',end:'2026-12-27',timezone:'Europe/London',
  from_utc:'2026-12-21T00:00:00Z',until_utc:'2026-12-28T00:00:00Z'};
const ga={schema:'geo-ga4-conversion-v1',property_id:'123',start:scope.start,end:scope.end,timezone:scope.timezone,
  event_name:'generate_lead',scope:'property_events',origin:null,status:'observed',event_count:4,total_users:3,reason:null};
const crm={schema:'geo-crm-conversion-v1',property:scope.property,start:scope.start,end:scope.end,timezone:scope.timezone,
  from_utc:scope.from_utc,until_utc:scope.until_utc,observed_at:'2026-12-29T12:00:00Z',origin:scope.origin,
  source_selector_sha256:scope.source_selector_sha256,mapping_observed_at:scope.mapping_observed_at,
  scope:'selected_website_source',status:'observed',reason:null,
  counts:{enquiries:6,distinct_clients:4,enquiries_without_client:1,cohort_enquiries_with_tattoo_booking:2}};
const r=compareConversionAggregates(scope,ga,crm);
assert.equal(r.ga4.event_count,4);assert.equal(r.crm.counts.enquiries,6);assert.equal(r.crm.counts.distinct_clients,4);
assert.equal(r.ga4.duplicate_events,null);assert.equal(r.ga4.test_events,null);assert.equal(r.ga4.consent_gap,null);
assert.equal(r.event_identity_join,false);assert.equal(r.causal_attribution,false);
assert.equal(r.relationship,'same_period_separate_sources');
const later={...scope,mapping_observed_at:'2026-12-25T12:00:00Z'};
const unknown={...crm,mapping_observed_at:later.mapping_observed_at,status:'unknown',reason:'source_mapping_not_valid_for_period',counts:null};
const gap=compareConversionAggregates(later,ga,unknown);
assert.equal(gap.crm.counts,null);assert.equal(gap.relationship,'incomplete_evidence');
assert.throws(()=>compareConversionAggregates(later,ga,{...crm,mapping_observed_at:later.mapping_observed_at}));
assert.throws(()=>compareConversionAggregates(scope,{...ga,property_id:'456'},crm));
assert.throws(()=>compareConversionAggregates(scope,ga,{...crm,source_selector_sha256:'b'.repeat(64)}));
assert.equal(compareConversionAggregates(scope,{...ga,event_count:0,total_users:0},null).ga4.event_count,0);
const summer={...scope,start:'2026-06-01',end:'2026-06-07',mapping_observed_at:'2026-05-31T10:00:00Z',
  from_utc:'2026-05-31T23:00:00Z',until_utc:'2026-06-07T23:00:00Z'};
assert.equal(compareConversionAggregates(summer,null,null).relationship,'incomplete_evidence');
assert.throws(()=>compareConversionAggregates({...summer,from_utc:'2026-06-01T00:00:00Z'},null,null));
console.log('PASS exact period/source scope, unknown mapping, DST and independent aggregates');
