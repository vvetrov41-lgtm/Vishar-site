// SOURCE CANDIDATE ONLY: no route, state, provider access or automatic import.
// A protected caller supplies the independently verified scope and aggregate-only
// producer receipts. No person/event identity joins, subtraction or conversion rate.
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const need=(v,msg)=>{if(!v)throw Error(msg);};
const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const instant=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)&&Number.isFinite(Date.parse(v));
const count=v=>Number.isSafeInteger(v)&&v>=0;
const samePeriod=(x,s)=>x.start===s.start&&x.end===s.end&&x.timezone===s.timezone;
const sameInstant=(a,b)=>instant(a)&&instant(b)&&Date.parse(a)===Date.parse(b);
const localMidnight=(date,value,zone)=>{
  if(!instant(value))return false;
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(value)).map(p=>[p.type,p.value]));
  return date===parts.year+'-'+parts.month+'-'+parts.day&&parts.hour==='00'&&parts.minute==='00'&&parts.second==='00'&&new Date(value).getUTCMilliseconds()===0;
};
export function compareConversionAggregates(scope,ga4,crm){
  need(exact(scope,['property','ga4_property_id','origin','source_selector_sha256','mapping_observed_at','start','end','timezone','from_utc','until_utc'])
    &&typeof scope.property==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(scope.property)
    &&typeof scope.ga4_property_id==='string'&&/^[1-9][0-9]{0,19}$/.test(scope.ga4_property_id)
    &&typeof scope.origin==='string'&&/^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(scope.origin)
    &&typeof scope.source_selector_sha256==='string'&&/^[0-9a-f]{64}$/.test(scope.source_selector_sha256)&&instant(scope.mapping_observed_at)
    &&scope.timezone==='Europe/London'&&day(scope.start)&&day(scope.end)&&scope.start<=scope.end
    &&Date.parse(scope.end)-Date.parse(scope.start)<=92*86400000
    &&localMidnight(scope.start,scope.from_utc,scope.timezone)
    &&localMidnight(new Date(Date.parse(scope.end)+86400000).toISOString().slice(0,10),scope.until_utc,scope.timezone),'invalid_protected_scope');
  let ga={status:'unknown',reason:'report_unavailable',event_count:null,ga_users:null,scope:null};
  let cr={status:'unknown',reason:'report_unavailable',counts:null,observed_at:null};
  if(ga4!==null){
    need(exact(ga4,['schema','property_id','start','end','timezone','event_name','scope','origin','status','event_count','total_users','reason'])
      &&ga4.schema==='geo-ga4-conversion-v1'&&ga4.property_id===scope.ga4_property_id
      &&samePeriod(ga4,scope)&&ga4.event_name==='generate_lead','ga4_scope_mismatch');
    if(ga4.status==='observed'){
      need(ga4.reason===null&&count(ga4.event_count)&&(ga4.total_users===null||count(ga4.total_users)&&ga4.total_users<=ga4.event_count)
        &&((ga4.scope==='property_events'&&ga4.origin===null)||(ga4.scope==='website_booking_form'&&ga4.origin===scope.origin)),'invalid_ga4_aggregate');
      ga={status:'observed',reason:null,event_count:ga4.event_count,ga_users:ga4.total_users,scope:ga4.scope};
    }else{
      need(ga4.status==='unknown'&&ga4.scope===null&&ga4.origin===null&&ga4.event_count===null&&ga4.total_users===null
        &&['access_unavailable','report_unavailable','coverage_unverified'].includes(ga4.reason),'invalid_ga4_unknown');
      ga.reason=ga4.reason;
    }
  }
  if(crm!==null){
    need(exact(crm,['schema','property','start','end','timezone','from_utc','until_utc','observed_at','origin','source_selector_sha256','mapping_observed_at','scope','status','reason','counts'])
      &&crm.schema==='geo-crm-conversion-v1'&&crm.property===scope.property&&samePeriod(crm,scope)
      &&sameInstant(crm.from_utc,scope.from_utc)&&sameInstant(crm.until_utc,scope.until_utc)
      &&crm.origin===scope.origin&&crm.source_selector_sha256===scope.source_selector_sha256&&sameInstant(crm.mapping_observed_at,scope.mapping_observed_at)
      &&instant(crm.observed_at)&&Date.parse(crm.observed_at)>=Date.parse(scope.until_utc)
      &&crm.scope==='selected_website_source','crm_scope_mismatch');
    if(crm.status==='observed'){
      const c=crm.counts;
      need(crm.reason===null&&Date.parse(crm.mapping_observed_at)<=Date.parse(crm.from_utc)&&exact(c,['enquiries','distinct_clients','enquiries_without_client','cohort_enquiries_with_tattoo_booking'])
        &&Object.values(c).every(count)&&c.enquiries_without_client<=c.enquiries
        &&c.distinct_clients<=c.enquiries-c.enquiries_without_client&&c.cohort_enquiries_with_tattoo_booking<=c.enquiries,'invalid_crm_aggregate');
      cr={status:'observed',reason:null,counts:{...c},observed_at:crm.observed_at};
    }else{
      need(crm.status==='unknown'&&crm.reason==='source_mapping_not_valid_for_period'&&crm.counts===null,'invalid_crm_unknown');
      cr.reason=crm.reason;cr.observed_at=crm.observed_at;
    }
  }
  return {schema:'geo-conversion-context-v1',property:scope.property,start:scope.start,end:scope.end,timezone:scope.timezone,
    ga4:{...ga,duplicate_events:null,test_events:null,consent_gap:null},
    crm:cr,relationship:ga.status==='observed'&&cr.status==='observed'
      ?('same_period_separate_sources'):('incomplete_evidence'),
    event_identity_join:false,causal_attribution:false};
}
