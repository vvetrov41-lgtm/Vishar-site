// Unmounted, pure request preparation. RFC8291/8188 + RFC8292 using WebCrypto.
// No fetch, secrets, database, logger, scheduler or provider invocation.
import {checkedPushContent} from './crm-web-push-content.mjs';
const enc=new TextEncoder();
const fail=()=>{throw new Error('web_push_invalid');};
const hosts=new Set(['web.push.apple.com','fcm.googleapis.com','updates.push.services.mozilla.com']);
export function checkedPushEndpoint(raw){
  if(typeof raw!=='string'||raw.length<32||raw.length>2048)fail();
  let u;try{u=new URL(raw)}catch{fail()}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.search||!hosts.has(u.hostname)||u.pathname==='/'||u.href!==raw)fail();
  return u;
}
export function b64url(bytes){return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
export function unb64(raw,n){
  if(typeof raw!=='string'||raw.length>256||!(/^[a-zA-Z0-9_-]+$/).test(raw))fail();
  let b;try{b=Uint8Array.from(atob(raw.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))}catch{fail()}
  if(b.length!==n||b64url(b)!==raw)fail();return b;
}
function cat(...parts){const b=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));let i=0;for(const p of parts){b.set(p,i);i+=p.length;}return b}
const plus0=s=>cat(enc.encode(s),Uint8Array.of(0));
async function hkdf(ikm,salt,info,n){
  const k=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,n*8));
}
// Fixed vector seam accepts explicit synthetic key and salt only in pure helper.
// Production preparer always generates a fresh ECDH key and salt.
export async function encryptSingleRecord(plain,uaPublic,auth,asKey,salt){
  if(!(plain instanceof Uint8Array)||plain.length>256||uaPublic?.length!==65||uaPublic[0]!==4||
    auth?.length!==16||salt?.length!==16||asKey?.privateKey?.algorithm?.name!=='ECDH')fail();
  const ua=await crypto.subtle.importKey('raw',uaPublic,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const asPublic=new Uint8Array(await crypto.subtle.exportKey('raw',asKey.publicKey));
  if(asPublic.length!==65||asPublic[0]!==4)fail();
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:ua},asKey.privateKey,256));
  const ikm=await hkdf(shared,auth,cat(plus0('WebPush: info'),uaPublic,asPublic),32);
  const cek=await hkdf(ikm,salt,plus0('Content-Encoding: aes128gcm'),16);
  const nonce=await hkdf(ikm,salt,plus0('Content-Encoding: nonce'),12);
  const aes=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,tagLength:128},aes,cat(plain,Uint8Array.of(2))));
  const size=new Uint8Array(4);new DataView(size.buffer).setUint32(0,4096,false);
  return cat(salt,size,Uint8Array.of(65),asPublic,ciphertext);
}
async function vapid(origin,jwk,sub,now){
  if(jwk?.kty!=='EC'||jwk.crv!=='P-256'||typeof sub!=='string'||sub.length>256||!(sub.startsWith('mailto:')||sub.startsWith('https:'))||!Number.isSafeInteger(now))fail();
  const pub=cat(Uint8Array.of(4),unb64(jwk.x,32),unb64(jwk.y,32));unb64(jwk.d,32);
  const k=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y,d:jwk.d,ext:false},{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const head=b64url(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})));
  const claims=b64url(enc.encode(JSON.stringify({aud:origin,exp:Math.floor(now/1000)+300,sub})));
  const signed=head+'.'+claims;
  const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},k,enc.encode(signed)));
  if(signature.length!==64)fail();
  // Prove that supplied public coordinates correspond to signing private key.
  const verify=await crypto.subtle.importKey('raw',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},verify,signature,enc.encode(signed))))fail();
  return 'vapid t='+signed+'.'+b64url(signature)+', k='+b64url(pub);
}
export async function prepareNeutralPush(subscription,privateJwk,contact,now=Date.now()){
  const endpoint=checkedPushEndpoint(subscription?.endpoint);
  const ua=unb64(subscription?.keys?.p256dh,65),auth=unb64(subscription?.keys?.auth,16);
  const key=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
  const body=await encryptSingleRecord(enc.encode('{"v":1}'),ua,auth,key,crypto.getRandomValues(new Uint8Array(16)));
  return {url:endpoint.href,method:'POST',headers:{Authorization:await vapid(endpoint.origin,privateJwk,contact,now),'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:'60',Urgency:'normal'},body,redirect:'manual',signal:AbortSignal.timeout(10000)};
}
// Only a future authorized dispatcher may call fetch. One outcome, no retry.
export function classifyPushStatus(status){
  if(status===201||status===202)return 'accepted_not_delivered';
  if(status===404||status===410)return 'endpoint_gone';
  if(status===429)return 'rate_limited_no_retry';
  return 'unknown_or_refused_no_retry';
}

// Unmounted existing-drain extension seam. authority.reserveOne MUST atomically
// dedupe notification+device+version, enforce owner scope and durable quota, and
// return opaque private lease. authorizeBeforeSend MUST atomically consume the
// lease exactly once after final membership/preference/expiry recheck. No fake
// local memory dedupe or automatic retry. No default fetch is supplied here.
export async function deliverOneNeutralPush({enabled,authority,transport,privateJwk,contact}){
  if(enabled!==true||!authority||typeof transport!=='function')return {state:'off'};
  let lease;
  try{lease=await authority.reserveOne()}catch{return {state:'reservation_unknown_no_retry'}}
  if(lease===null)return {state:'no_work'};
  const fields=['leaseId','deviceId','deviceVersion','actorProfileId','recipientProfileId','artistId','notificationId'];
  if(!fields.every(f=>typeof lease?.[f]==='string'&&lease[f].length>0&&lease[f].length<=128)||
    lease.actorProfileId!==lease.recipientProfileId)
    return {state:'reservation_unknown_no_retry'};
  const binding=Object.fromEntries(fields.map(f=>[f,lease[f]]));
  const matches=value=>fields.every(f=>value?.[f]===binding[f]);
  let state='unknown_or_refused_no_retry';
  try{
    const request=await prepareNeutralPush(lease.subscription,privateJwk,contact);
    const permit=await authority.authorizeBeforeSend(binding);
    // Positive exact one-use durable permit; unknown cannot reach transport.
    if(permit?.authorized!==true||!matches(permit))
      return {state:'admission_unknown_no_retry'};
    const content=checkedPushContent(permit.payload);
    if(content.v===2){
      // Encrypt only final-spend metadata. No lease or notification raw fields.
      // Keep the prevalidated endpoint, signature, TTL and existing timeout.
      const ua=unb64(lease.subscription?.keys?.p256dh,65),auth=unb64(lease.subscription?.keys?.auth,16);
      const key=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
      request.body=await encryptSingleRecord(enc.encode(JSON.stringify(content)),ua,auth,key,crypto.getRandomValues(new Uint8Array(16)));
    }
    const response=await transport(request);
    state=classifyPushStatus(response?.status);
  }catch{/* no replay */ }
  // Private authority may revoke only the exact gone device VERSION. Never
  // mark notification delivered/read, never expose request/endpoint.
  try{const recorded=await authority.recordTerminal({...binding,state});
    if(recorded?.recorded!==true||!matches(recorded)||recorded.state!==state)return {state:'record_unknown_no_retry'};
  }catch{return {state:'record_unknown_no_retry'}}
  return {state};
}
