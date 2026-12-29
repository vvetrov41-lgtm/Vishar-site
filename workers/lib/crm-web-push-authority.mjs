// Source-only port; no default authentication, RPC client or provider transport.
// Mount only behind the existing authenticated CRM Worker route, NOT MCP.
import {checkedPushEndpoint,unb64,b64url,deliverOneNeutralPush} from './crm-web-push-transport.mjs';
const enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const hash=async raw=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(raw)))].map(x=>x.toString(16).padStart(2,'0')).join('');
const bad=()=>{throw Error('web_push_authority_invalid')};
function subscription(data){
 const endpoint=checkedPushEndpoint(data?.endpoint).href;
 unb64(data?.keys?.p256dh,65);unb64(data?.keys?.auth,16);
 return {endpoint,keys:{p256dh:data.keys.p256dh,auth:data.keys.auth}};
}
const aad=b=>enc.encode(JSON.stringify(['crm-web-push-v1',b.actorProfileId,b.artistId,b.endpointSha256,b.keyVersion]));
function validBinding(b){return uuid(b?.actorProfileId)&&uuid(b?.artistId)&&hex(b?.endpointSha256)&&uuid(b?.keyVersion)}
async function seal(data,b,key){
 if(!validBinding(b)||key?.algorithm?.name!=='AES-GCM')bad();
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(b)},key,enc.encode(JSON.stringify(data))));
 // b64url helper supports these small buffers. ciphertext is capped on storage.
 return b64url(iv)+'.'+b64url(ciphertext);
}
async function open(cipher,b,key){
 if(!validBinding(b)||typeof cipher!=='string'||cipher.length>8192||key?.algorithm?.name!=='AES-GCM')bad();
 const parts=cipher.split('.');if(parts.length!==2)bad();
 const iv=unb64(parts[0],12);
 if(!/^[A-Za-z0-9_-]+$/.test(parts[1]))bad();
 const bytes=Uint8Array.from(atob(parts[1].replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
 if(b64url(bytes)!==parts[1])bad();
 const data=subscription(JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(b)},key,bytes))));
 if(await hash(data.endpoint)!==b.endpointSha256)bad();
 return data;
}
const args=b=>({p_lease:b.leaseId,p_device:b.deviceId,p_version:b.deviceVersion,p_profile:b.actorProfileId,p_artist:b.artistId,p_notification:b.notificationId});
// rpc must be backend service-role only and return a decoded exact scalar or throw.
export function createPushAuthority({enabled,resolveActor,rpc,storageKey,keyVersion}){
 if(enabled!==true||typeof resolveActor!=='function'||typeof rpc!=='function'||!uuid(keyVersion))bad();
 async function actor(request){
  // Existing verified JWT/session/active profile/artist resolver must derive this
  // from actual auth authority, never body values or unverified JWT decoding.
  const a=await resolveActor(request);
  if(a?.verified!==true||!uuid(a.actorProfileId)||!uuid(a.artistId)||!uuid(a.sessionId)||!['aal1','aal2'].includes(a.aal))bad();
  return a;
 }
 return {
  async status(request){
   const a=await actor(request);
   return rpc('service_web_push_device_status',{p_profile:a.actorProfileId,p_artist:a.artistId,p_session:a.sessionId,p_aal:a.aal});
  },
  async register(request,data){
   const a=await actor(request),sub=subscription(data),endpointSha256=await hash(sub.endpoint);
   const b={...a,endpointSha256,keyVersion};
   const cipher=await seal(sub,b,storageKey);
   return rpc('service_web_push_register',{p_profile:a.actorProfileId,p_artist:a.artistId,p_session:a.sessionId,p_aal:a.aal,p_endpoint_sha:endpointSha256,p_cipher:cipher,p_key_version:keyVersion});
  },
  async revoke(request,device){
   const a=await actor(request);
   if(device?.actorProfileId!==a.actorProfileId||device.artistId!==a.artistId||!uuid(device.deviceId)||!uuid(device.deviceVersion)||!hex(device.endpointSha256))bad();
   return rpc('service_web_push_revoke',{p_profile:a.actorProfileId,p_artist:a.artistId,p_session:a.sessionId,p_aal:a.aal,p_device:device.deviceId,p_version:device.deviceVersion,p_endpoint_sha:device.endpointSha256});
  },
  async reserveOne(){
   const l=await rpc('service_web_push_reserve',{});
   if(l===null)return null;
   if(l?.keyVersion!==keyVersion||l.actorProfileId!==l.recipientProfileId)bad();
   const {cipher,endpointSha256,keyVersion:k,...binding}=l;
   return {...binding,subscription:await open(cipher,l,storageKey)};
  },
  async authorizeBeforeSend(b){return rpc('service_web_push_spend',args(b))},
  async recordTerminal(b){return rpc('service_web_push_terminal',{...args(b),p_state:b.state})}
 }
}
// Call ONCE from existing personal notification drain, independent of Telegram
// readiness, before its early return; no scheduler, default transport or retry.
export async function drainPersonalWebPushOnce(opts){
 if(opts.enabled!==true)return {state:'off'};
 return deliverOneNeutralPush(opts);
}
