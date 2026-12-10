// Private offline reconciliation. Inputs must come from authorized readbacks,
// not from the log itself. No network, database writes, or secret access.
import { validPilotSlot } from '../workers/lib/creative-observation-pilot-evidence.mjs';
import { summarizeCreativePilotEvidence } from './observe-backend-auth.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=x=>typeof x==='string'&&/^[1-9][0-9]{1,24}$/.test(x);
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const scopeKeys=['account_id','artist_id','verified_at','timezone','ad_ids','producer_version','receiver_version','scheduler_version','slot','producer_scope_verified','receiver_enabled','producer_enabled','scheduler_ordinary_disabled'];
function scope(s,slot,version){
 if(!exact(s,scopeKeys)||typeof s.account_id!=='string'||!/^act_[1-9][0-9]{1,24}$/.test(s.account_id)||
  typeof s.artist_id!=='string'||!uuid.test(s.artist_id)||typeof s.verified_at!=='string'||
  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(s.verified_at)||!Number.isFinite(Date.parse(s.verified_at))||Date.parse(s.verified_at)>slot||
  typeof s.timezone!=='string'||s.timezone.length>80||
  !Array.isArray(s.ad_ids)||s.ad_ids.length!==2||!s.ad_ids.every(id)||new Set(s.ad_ids).size!==2||
  ![s.producer_version,s.receiver_version,s.scheduler_version].every(x=>typeof x==='string'&&uuid.test(x))||
  s.scheduler_version!==version||s.slot!==slot||
  !['producer_scope_verified','receiver_enabled','producer_enabled','scheduler_ordinary_disabled'].every(k=>s[k]===true))return null;
 try{new Intl.DateTimeFormat('en',{timeZone:s.timezone});}catch{return null;}
 return JSON.stringify(scopeKeys.map(k=>k==='ad_ids'?[...s.ad_ids].sort():s[k]));
}
function facts(rows,expected,slot,before){
 if(!Array.isArray(rows)||rows.length!==2)return false;
 const seen=new Set();
 for(const r of rows){
   if(!exact(r,['ad_id','fact_count','latest_observed_at'])||!expected.includes(r.ad_id)||seen.has(r.ad_id)||
    !Number.isSafeInteger(r.fact_count)||r.fact_count<0)return false;
   seen.add(r.ad_id);
   if(before){if(r.fact_count!==0||r.latest_observed_at!==null)return false;}
   else if(r.fact_count===0){if(r.latest_observed_at!==null)return false;}
   else {
     const t=typeof r.latest_observed_at==='string'?Date.parse(r.latest_observed_at):NaN;
     if(!Number.isFinite(t)||t<slot||t>=slot+300000)return false;
   }
 }
 return true;
}
export function evaluateCreativePilotAcceptance({slot,version,before,after,capture,beforeFacts,afterFacts}={}){
 if(!validPilotSlot(slot)||typeof version!=='string'||!uuid.test(version))return {accepted:false,reason:'invalid_slot'};
 const first=scope(before,slot,version),last=scope(after,slot,version);
 if(!first||first!==last)return {accepted:false,reason:'scope_unverified'};
 if(capture?.capture_complete!==true||capture.slot!==slot||capture.worker_version!==version||
    capture.event!=='creative_observation_pilot_v1'||capture.stop_reason!=='window_complete'||capture.tail_error!=='unknown'||
    !Array.isArray(capture.records))return {accepted:false,reason:'capture_unverified'};
 const participants=capture.participants;
 const participant=(p,name,expected)=>exact(p,['worker','version','deployment','source_sha','configuration_verified'])&&
   p.worker===name&&p.version===expected&&typeof p.deployment==='string'&&uuid.test(p.deployment)&&
   typeof p.source_sha==='string'&&/^[a-f0-9]{40}$/.test(p.source_sha)&&p.configuration_verified===true;
 if(!exact(participants,['producer','receiver'])||
    !participant(participants.producer,'vishar-meta-analytics',before.producer_version)||
    !participant(participants.receiver,'tattooai',before.receiver_version))return {accepted:false,reason:'scope_unverified'};
 const observed=summarizeCreativePilotEvidence(capture.records,version,slot);
 if(capture.outcome!==observed.outcome)return {accepted:false,reason:'capture_unverified'};
 if(observed.outcome!=='accepted')return {accepted:false,reason:observed.outcome};
 if(!facts(beforeFacts,before.ad_ids,slot,true)||!facts(afterFacts,before.ad_ids,slot,false))return {accepted:false,reason:'fact_readback_invalid'};
 if(!afterFacts.every(r=>r.fact_count>0))return {accepted:false,reason:'per_ad_facts_missing'};
 return {accepted:true,reason:'both_ads_confirmed'};
}
