// Offline M08 candidate only. The caller must provide server-owned policy and trusted time.
export function validateMuseBatch(input, policy, nowMs) {
  const fail = (code) => ({ok:false,code});
  const shape = (v,keys) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join(",") === keys;
  const iso = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString()===v;
  // Pilot policy is server-owned. Fail closed before inspecting input.
  const date = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && iso(v+"T00:00:00.000Z");
  if(!shape(policy,"account_ref,coverage,definitions,period_end,period_end_at,period_start,source_surface,timezone") ||
     !date(policy.period_start)||!date(policy.period_end)||
     Date.parse(policy.period_end)-Date.parse(policy.period_start)!==7*86400000||
     !iso(policy.period_end_at)||!Number.isSafeInteger(nowMs)||
     typeof policy.account_ref!=="string"||!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(policy.account_ref)||
     policy.source_surface!=="instagram_insights"||!["all_distribution","organic_only"].includes(policy.coverage)||
     typeof policy.timezone!=="string"||!policy.definitions||typeof policy.definitions!=="object"||Array.isArray(policy.definitions))return fail("policy");
  try {
    const formatter=new Intl.DateTimeFormat("en-GB",{timeZone:policy.timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    if(formatter.resolvedOptions().timeZone!==policy.timezone)return fail("policy");
    const parts=Object.fromEntries(formatter.formatToParts(new Date(policy.period_end_at)).map(p=>[p.type,p.value]));
    if(parts.year+"-"+parts.month+"-"+parts.day!==policy.period_end||parts.hour!=="00"||parts.minute!=="00"||parts.second!=="00"||!policy.period_end_at.endsWith(".000Z"))return fail("policy");
  }catch{return fail("policy");}
  const allowed=["views","accounts_reached","content_interactions"];
  if(Object.keys(policy.definitions).length<1||Object.keys(policy.definitions).length>3||
     Object.entries(policy.definitions).some(([k,v])=>!allowed.includes(k)||typeof v!=="string"||!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(v)))return fail("policy");
  if(!shape(input,"account_ref,batch_id,coverage,observations,observed_at,period_end,period_start,source_surface,timezone,v")) return fail("batch-shape");
  if(input.v!==1||typeof input.batch_id!=="string"||!/^muse-batch-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.batch_id)) return fail("batch-identity");
  for(const k of ["account_ref","coverage","period_end","period_start","source_surface","timezone"]) if(input[k]!==policy[k]) return fail("scope-mismatch");
  if(!iso(input.observed_at)||!Number.isFinite(nowMs)||!iso(policy.period_end_at)||Date.parse(input.observed_at)>nowMs||Date.parse(input.observed_at)<Date.parse(policy.period_end_at)) return fail("observation-time");
  const definitions=policy.definitions;
  if(!definitions||typeof definitions!=="object"||Array.isArray(definitions))return fail("policy");
  const expected=Object.keys(definitions).sort();
  if(expected.length<1||expected.length>3||!Array.isArray(input.observations)||input.observations.length!==expected.length)return fail("metric-set");
  const seen=new Set(), observations=[];
  for(const o of input.observations){
    if(!shape(o,"definition_id,evidence_ref,metric,reason,status,unit,value"))return fail("observation-shape");
    if(typeof o.metric!=="string"||!Object.hasOwn(definitions,o.metric)||o.definition_id!==definitions[o.metric]||o.unit!=="count")return fail("metric-definition");
    if(seen.has(o.metric))return fail("duplicate-metric");
    seen.add(o.metric);
    if(o.status==="observed"){
      if(!Number.isSafeInteger(o.value)||o.value<0||o.reason!==null||typeof o.evidence_ref!=="string"||!/^sha256:[0-9a-f]{64}$/.test(o.evidence_ref))return fail("observed-value");
    }else if(o.status==="unavailable"){
      if(o.value!==null||!["not_shown","ambiguous_definition","source_unavailable"].includes(o.reason)||o.evidence_ref!==null)return fail("unavailable-value");
    }else return fail("status");
    observations.push({metric:o.metric,definition_id:o.definition_id,unit:o.unit,status:o.status,value:o.value,reason:o.reason,evidence_ref:o.evidence_ref});
  }
  observations.sort((a,b)=>a.metric<b.metric?-1:a.metric>b.metric?1:0);
  const normalized={v:1,batch_id:input.batch_id,account_ref:policy.account_ref,period_start:policy.period_start,period_end:policy.period_end,timezone:policy.timezone,source_surface:policy.source_surface,coverage:policy.coverage,observed_at:input.observed_at,observations};
  return {ok:true,normalized,canonical:JSON.stringify(normalized)};
}
