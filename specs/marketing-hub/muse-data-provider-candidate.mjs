// Offline M08 candidate only. The caller must provide server-owned policy and trusted time.
export function validateMuseBatch(input, policy, nowMs) {
  const fail = (code) => ({ok:false,code});
  const shape = (v,keys) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join(",") === keys;
  const iso = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString()===v;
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
  const normalized={v:1,batch_id:input.batch_id,account_ref:input.account_ref,period_start:input.period_start,period_end:input.period_end,timezone:input.timezone,source_surface:input.source_surface,coverage:input.coverage,observed_at:input.observed_at,observations};
  return {ok:true,normalized,canonical:JSON.stringify(normalized)};
}
