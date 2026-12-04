// Candidate only: consume the authenticated existing scheduler service-binding
// response. Never accept a public/browser account list. No notification writes.
// A completed grant/recheck stage is NOT assumed if the failure is earlier.
const knownAccounts=new Set(['act_2128002004809955','act_899170029105750']);
const validStages=new Set(['configuration','quota','grant','collect','recheck','deliver']);
const good=new Set(['applied','duplicate','stale','throttled']);
const empty=()=>[];
export function eligibleSpendOutageAccounts({refreshEnabled,receiverEnabled,httpStatus,summary}={}){
 if(refreshEnabled!==true||receiverEnabled!==true||httpStatus!==503||summary?.status!=='partial_failure'||!Array.isArray(summary.accounts)||summary.accounts.length<1||summary.accounts.length>2)return empty();
 const seen=new Set(),eligible=[];
 let failed=0;
 for(const row of summary.accounts){
  if(!row||!knownAccounts.has(row.account_id)||seen.has(row.account_id))return empty();
  seen.add(row.account_id);
  if(good.has(row.status))continue;
  if(row.status!=='failed'||!validStages.has(row.stage))return empty();
  failed++;
  // collect failure follows a successful scoped grant; deliver failure follows
  // fresh grant and credential recheck. Grant/config failures may be deliberate
  // disable/revoke, and quota failure is not a provider incident.
  if(row.stage==='collect'||row.stage==='deliver')eligible.push(row.account_id);
 }
 if(!failed)return empty();
 return eligible.sort();
}
