import {validateCreativeObservationSnapshot} from './marketing-creative-observations.mjs';

// Derive exact facts from the validated bounded envelope. No allocation,
// invented interval, registry epoch, artist ID or database operation.
export function normalizeCreativeObservationFacts(snapshot,expected,nowMs=Date.now()){
 const s=validateCreativeObservationSnapshot(snapshot,expected,nowMs),facts=new Map();
 const add=f=>{
  const key=JSON.stringify([f.source,f.event_type,f.at,f.attempt_started_at,f.detail,f.old_creative_id,f.new_creative_id]);
  if(!facts.has(key))facts.set(key,f);
 };
 for(const e of s.meta.changes)add({source:'meta_activity',event_type:e.type,at:e.at,attempt_started_at:null,
  detail:e.creative_candidates.detail,old_creative_id:e.creative_candidates.old_creative_id??null,new_creative_id:e.creative_candidates.new_creative_id??null});
 for(const e of s.operation_readbacks.observations)add({source:'approved_operation_readback',event_type:'creative_readback',at:e.readback_at,
  attempt_started_at:e.attempt_started_at,detail:'pair',old_creative_id:e.old_creative_id,new_creative_id:e.new_creative_id});
 return {version:1,account_id:s.account_id,timezone:s.timezone,ad_id:s.ad_id,since:s.since,until:s.until,
  observed_at:s.observed_at,history_complete:false,facts:[...facts.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,f])=>f)};
}
