// Unmounted explicit UI gesture adapter. The protected API must derive the
// actor and active artist from its own authenticated authorization, never this payload.
function supported(reg,permission){
  return !!(reg?.pushManager&&typeof reg.pushManager.subscribe==='function'&&
    typeof permission?.requestPermission==='function');
}
function checkedKey(key){
  if(!(key instanceof Uint8Array)||key.length!==65||key[0]!==4)throw Error('push_public_key_invalid');
  return key;
}
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=128;
const validHash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const ownerFields=['actorProfileId','artistId'];
const same=(value,expected,fields)=>fields.every(f=>value?.[f]===expected[f]);
const validOwner=o=>ownerFields.every(f=>validId(o?.[f]));
async function endpointHash(endpoint){
  if(typeof endpoint!=='string'||!endpoint||endpoint.length>2048)throw Error('push_endpoint_invalid');
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(endpoint)));
  return [...digest].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export async function enablePushFromGesture(reg,permission,publicKey,api,{pilotAllowed,isGesture,owner,isCurrent}){
  if(!validOwner(owner)||!validId(owner.sessionId)||typeof isCurrent!=='function'||isCurrent()!==true||pilotAllowed!==true||typeof isGesture!=='function'||isGesture()!==true||!supported(reg,permission))return {state:'unavailable'};
  const key=checkedKey(publicKey);
  const expectedOwner={actorProfileId:owner.actorProfileId,artistId:owner.artistId,sessionId:owner.sessionId};
  // Request permission synchronously within the user's explicit UI gesture.
  let result;try{result=await permission.requestPermission()}catch{return {state:'unknown'}}
  if(isCurrent()!==true)return {state:'stale_session_no_retry'};
  if(result!=='granted')return {state:'not_granted'};
  try{
    // Never silently rebind a subscription from another authenticated actor.
    const current=await reg.pushManager.getSubscription();
    if(isCurrent()!==true)return {state:'stale_session_no_retry'};
    if(current)return {state:'existing_subscription_requires_owner_review'};
    const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    if(isCurrent()!==true)return {state:'stale_session_no_retry'};
    const data=sub.toJSON();
    const endpointSha256=await endpointHash(data?.endpoint);
    // The API must return positive owner/device persistence proof; endpoint/key
    // material is sent only over existing authenticated private owner route.
    if(isCurrent()!==true)return {state:'stale_session_no_retry'};
    const receipt=await api.subscribe(data,expectedOwner,isCurrent);
    if(isCurrent()!==true)return {state:'stale_session_no_retry'};
    return receipt?.accepted===true&&validId(receipt.deviceId)&&validId(receipt.deviceVersion)&&receipt.endpointSha256===endpointSha256&&same(receipt,expectedOwner,[...ownerFields,'sessionId'])?
      {state:'enabled',deviceId:receipt.deviceId,deviceVersion:receipt.deviceVersion,endpointSha256}:{state:'unknown_no_retry'};
  }catch{return {state:'unknown_no_retry'}}
}
// expectedDevice must come from the current authenticated private device list.
export async function disablePush(reg,api,expectedDevice){
  if(!validOwner(expectedDevice)||!validId(expectedDevice?.deviceId)||!validId(expectedDevice?.deviceVersion)||!validHash(expectedDevice?.endpointSha256))return {state:'unknown'};
  const binding=Object.fromEntries([...ownerFields,'deviceId','deviceVersion','endpointSha256'].map(k=>[k,expectedDevice[k]]));
  // Revoke remote authority first, even if browser push APIs are unavailable.
  try{
    const receipt=await api.unsubscribe(binding);
    if(receipt?.revoked!==true||!same(receipt,binding,Object.keys(binding)))return {state:'unknown_no_retry'};
  }catch{return {state:'unknown_no_retry'}}
  // Positive exact remote revocation is permanent. Local cleanup is best-effort;
  // an unavailable API or failed query must not be confused with no subscription.
  if(typeof reg?.pushManager?.getSubscription!=='function')return {state:'remote_revoked_local_unknown'};
  try{
    const sub=await reg.pushManager.getSubscription();
    if(sub){
      if(await endpointHash(sub.endpoint)!==binding.endpointSha256)return {state:'remote_revoked_local_identity_unknown'};
      return {state:await sub.unsubscribe()?'disabled':'remote_revoked_local_unknown'};
    }
    return {state:'disabled'};
  }catch{return {state:'remote_revoked_local_unknown'}}
}
