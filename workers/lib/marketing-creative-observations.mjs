// Additive observation contract, not a spend snapshot or verified-day evidence.
// No caller, network access, storage, credentials or authorisation in this module.
// The future authenticated receiver must supply the registered account identity.
const id=v=>typeof v==='string'&&/^[1-9][0-9]{1,24}$/.test(v);
const account=v=>typeof v==='string'&&/^act_[1-9][0-9]{1,24}$/.test(v);
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const fail=()=>{throw new Error('invalid_creative_observation_snapshot');};
const timestamp=v=>{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))fail();
 const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v)fail();return n;
};
const changes=new Set(['create_ad','update_ad_creative','edit_and_update_ad_creative']);
const detailOnly=new Set(['missing','unsupported','oversized','malformed','conflicting_or_invalid','untyped_scalar','unrecognized']);
const candidate=v=>{
 if(v&&detailOnly.has(v.detail)&&exact(v,['detail']))return {detail:v.detail};
 if(!exact(v,['detail','old_creative_id','new_creative_id'])||!['pair','one_sided'].includes(v.detail))fail();
 const a=v.old_creative_id,b=v.new_creative_id;
 if((a!==null&&!id(a))||(b!==null&&!id(b)))fail();
 if(v.detail==='pair'?(a===null||b===null):((a===null)===(b===null)))fail();
 return {detail:v.detail,old_creative_id:a,new_creative_id:b};
};
export function validateCreativeObservationSnapshot(s,expected,nowMs=Date.now()){
 if(!expected||!account(expected.account_id)||typeof expected.timezone!=='string'||!expected.timezone||expected.timezone.length>80||!Number.isFinite(nowMs))fail();
 try{new Intl.DateTimeFormat('en',{timeZone:expected.timezone});}catch{fail();}
 if(!exact(s,['version','account_id','timezone','ad_id','since','until','observed_at','history_complete','meta','operation_readbacks'])||
  s.version!==1||s.account_id!==expected.account_id||s.timezone!==expected.timezone||!id(s.ad_id)||s.history_complete!==false||
  !integer(s.since,0,Math.floor(nowMs/1000)+60)||!integer(s.until,s.since+1,s.since+604800))fail();
 const observed=timestamp(s.observed_at);
 // Use the observation's UTC second for the horizon; use receipt time only for freshness.
 const earliest=Math.max(0,Math.floor(observed/1000)-90*86400);
 if(observed<nowMs-900000||observed>nowMs+60000||s.since<earliest||s.until*1000>observed+60000)fail();
 const meta=s.meta;
 if(!exact(meta,['pages','events','other_events','terminal_page','changes'])||!integer(meta.pages,1,3)||!integer(meta.events,0,meta.pages*50)||
  !integer(meta.other_events,0,meta.events)||typeof meta.terminal_page!=='boolean'||(!meta.terminal_page&&meta.pages!==3)||
  !Array.isArray(meta.changes)||meta.changes.length!==meta.events-meta.other_events)fail();
 const normalizedChanges=meta.changes.map(x=>{
  if(!exact(x,['type','at','creative_candidates'])||!changes.has(x.type))fail();
  const at=timestamp(x.at);if(at<s.since*1000||at>s.until*1000)fail();
  return {type:x.type,at:x.at,creative_candidates:candidate(x.creative_candidates)};
 });
 const audit=s.operation_readbacks;
 if(!exact(audit,['status','observations','history_complete'])||!['observed','unavailable','truncated'].includes(audit.status)||audit.history_complete!==false||
  !Array.isArray(audit.observations)||audit.observations.length>50||
  (audit.status==='unavailable'&&audit.observations.length!==0)||(audit.status==='truncated'&&audit.observations.length!==50))fail();
 const normalizedAudit=audit.observations.map(x=>{
  if(!exact(x,['source','attempt_started_at','readback_at','old_creative_id','new_creative_id'])||x.source!=='approved_operation_readback'||
   !id(x.old_creative_id)||!id(x.new_creative_id)||x.old_creative_id===x.new_creative_id)fail();
  const start=timestamp(x.attempt_started_at),read=timestamp(x.readback_at);
  if(start<0||start>read||read<s.since*1000||read>s.until*1000)fail();
  return {source:x.source,attempt_started_at:x.attempt_started_at,readback_at:x.readback_at,old_creative_id:x.old_creative_id,new_creative_id:x.new_creative_id};
 });
 return {version:1,account_id:expected.account_id,timezone:expected.timezone,ad_id:s.ad_id,since:s.since,until:s.until,observed_at:s.observed_at,history_complete:false,
  meta:{pages:meta.pages,events:meta.events,other_events:meta.other_events,terminal_page:meta.terminal_page,changes:normalizedChanges},
  operation_readbacks:{status:audit.status,observations:normalizedAudit,history_complete:false}};
}
