import { randomBytes } from 'node:crypto';

const accountPattern=/^act_[1-9][0-9]{1,24}$/;
const idPattern=/^[1-9][0-9]{1,24}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const epoch=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const validTimezone=value=>{try{return typeof value==='string'&&value.length>0&&!!new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;}catch{return false;}};

// Pure, secret-generating helper for an authorized, non-logging provisioning
// process. Callers must obtain current identity and membership from the
// authoritative systems. Never persist or print either returned secret map.
export function prepareCreativeObservationBindings({account,identity,grant,provider,ads},makeKey=()=>randomBytes(32).toString('hex')){
 if(!accountPattern.test(account)||identity?.account_id!==account||!uuid.test(identity.artist_id)||!epoch.test(identity.verified_at)||!validTimezone(identity.timezone))throw Error('identity_not_verified');
 if(grant?.account_id!==account||!uuid.test(grant.actor_id)||grant.timezone!==identity.timezone||grant.currency!=='GBP'||grant.connected!==true||grant.credential_current!==true||grant.ads_read!==true)throw Error('grant_not_verified');
 if(provider?.account_id!==account||provider.timezone!==identity.timezone||provider.currency!==grant.currency)throw Error('provider_not_verified');
 if(!Array.isArray(ads)||ads.length<1||ads.length>2||ads.some(a=>a?.account_id!==account||typeof a.id!=='string'||!idPattern.test(a.id)||a.verified!==true)||new Set(ads.map(a=>a.id)).size!==ads.length)throw Error('ad_membership_not_verified');
 const key=makeKey();
 if(typeof key!=='string'||!/^[0-9a-f]{64}$/.test(key))throw Error('invalid_generated_key');
 return {
  receiver:{[account]:{key,artist_id:identity.artist_id,verified_at:identity.verified_at}},
  producer:{[account]:{key,actor_id:grant.actor_id,timezone:identity.timezone,verified_at:identity.verified_at,ad_ids:ads.map(a=>a.id)}}
 };
}
