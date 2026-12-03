// Validate the Meta Analytics v1 snapshot before it can enter the CRM cache.
// expected is trusted server-side account identity, never derived from the payload.
// This module does not authenticate a request or persist data. The transport and
// transaction must enforce signature, account ownership and monotonic refresh.
const accountId=/^act_[1-9][0-9]{1,24}$/;
const entityId=/^[1-9][0-9]{1,24}$/;
const isoDay=/^\d{4}-\d{2}-\d{2}$/;
const snapshotKeys=['version','account_id','currency','timezone','date_basis','since','until','complete','extracted_at','partial_today','rows'];
const rowKeys=['date','campaign_id','adset_id','ad_id','spend_minor'];
const exactKeys=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const validDay=v=>typeof v==='string'&&isoDay.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const validId=v=>typeof v==='string'&&entityId.test(v);
const fail=()=>{throw new Error('invalid_marketing_spend_snapshot');};
function localDay(ms,zone){
 try{
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(ms);
  const part=t=>parts.find(p=>p.type===t)?.value;
  return part('year')+'-'+part('month')+'-'+part('day');
 }catch{fail();}
}
export function validateMarketingSpendSnapshot(snapshot,expected,nowMs=Date.now()){
 if(!expected||typeof expected.account_id!=='string'||!accountId.test(expected.account_id)||expected.currency!=='GBP'||
  typeof expected.timezone!=='string'||!expected.timezone||expected.timezone.length>80||!Number.isFinite(nowMs))fail();
 if(!exactKeys(snapshot,snapshotKeys)||![1,2].includes(snapshot.version)||snapshot.complete!==true||
  snapshot.account_id!==expected.account_id||snapshot.currency!==expected.currency||snapshot.timezone!==expected.timezone||
  snapshot.date_basis!=='meta_account_local'||!validDay(snapshot.since)||!validDay(snapshot.until)||
  snapshot.since>snapshot.until||Date.parse(snapshot.until)-Date.parse(snapshot.since)>30*86400000||
  typeof snapshot.extracted_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(snapshot.extracted_at)||
  !Array.isArray(snapshot.rows)||snapshot.rows.length>5000)fail();
 const extracted=Date.parse(snapshot.extracted_at);
 if(!Number.isFinite(extracted)||new Date(extracted).toISOString()!==snapshot.extracted_at||
  extracted>nowMs+60000||extracted<nowMs-15*60000)fail();
 const today=localDay(extracted,expected.timezone);
 if(snapshot.until>today||snapshot.partial_today!==(snapshot.until===today))fail();
 const rows=[],seen=new Set(),parents=new Map();
 let total=0;
 for(const r of snapshot.rows){
  if(!exactKeys(r,snapshot.version===2?[...rowKeys,'campaign_name']:rowKeys)||
   (snapshot.version===2&&r.campaign_name!==null&&(typeof r.campaign_name!=='string'||!r.campaign_name.trim()||
    Array.from(r.campaign_name).length>200||/[\u0000-\u001f\u007f-\u009f]/u.test(r.campaign_name)))||!validDay(r.date)||r.date<snapshot.since||r.date>snapshot.until||
   ![r.campaign_id,r.adset_id,r.ad_id].every(validId)||!Number.isSafeInteger(r.spend_minor)||
   r.spend_minor<0||r.spend_minor>99999999999999)fail();
  const key=r.date+':'+r.ad_id,parent=r.campaign_id+':'+r.adset_id;
  if(seen.has(key)||(parents.has(r.ad_id)&&parents.get(r.ad_id)!==parent))fail();
  seen.add(key);parents.set(r.ad_id,parent);
  total+=r.spend_minor;if(!Number.isSafeInteger(total))fail();
  rows.push({date:r.date,campaign_id:r.campaign_id,adset_id:r.adset_id,ad_id:r.ad_id,spend_minor:r.spend_minor,...(snapshot.version===2?{campaign_name:r.campaign_name}:{})});
 }
 return {version:snapshot.version,account_id:expected.account_id,currency:expected.currency,timezone:expected.timezone,
  date_basis:'meta_account_local',since:snapshot.since,until:snapshot.until,complete:true,
  extracted_at:snapshot.extracted_at,partial_today:snapshot.partial_today,rows};
}
