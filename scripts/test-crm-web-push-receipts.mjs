import assert from 'node:assert/strict';
import {enablePushFromGesture,disablePush} from '../admin/src/lib/web-push/device-opt-in.mjs';
import {deliverOneNeutralPush,b64url} from '../workers/lib/crm-web-push-transport.mjs';
const owner={actorProfileId:'owner',artistId:'artist',sessionId:'session'};
const endpoint='https://web.push.apple.com/synthetic-endpoint-123456';
const endpointSha256=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(endpoint))).toString('hex');
const device={...owner,deviceId:'device',deviceVersion:'version',endpointSha256};
const key=new Uint8Array(65);key[0]=4;
const permission={requestPermission:async()=> 'granted'};
const reg={pushManager:{getSubscription:async()=>null,subscribe:async()=>({toJSON:()=>({endpoint})})}};
const options={pilotAllowed:true,isGesture:()=>true,owner,isCurrent:()=>true};
for(const wrong of [{endpointSha256:'0'.repeat(64)},{actorProfileId:'other'},{artistId:'other'},{deviceVersion:undefined}]){
  assert.equal((await enablePushFromGesture(reg,permission,key,{subscribe:async()=>({accepted:true,...device,...wrong})},options)).state,'unknown_no_retry');
}
assert.equal((await enablePushFromGesture(reg,permission,key,{subscribe:async()=>({accepted:true,...device})},options)).state,'enabled');
let localUnsubscribe=0;
const local={pushManager:{getSubscription:async()=>({endpoint,unsubscribe:async()=>{localUnsubscribe++;return true}})}};
for(const wrong of [{deviceId:'other'},{endpointSha256:'0'.repeat(64)},{actorProfileId:'other'},{artistId:'other'},{deviceVersion:'other'}]){
  for(const r of [local,reg])assert.equal((await disablePush(r,{unsubscribe:async()=>({revoked:true,...device,...wrong})},device)).state,'unknown_no_retry');
}
assert.equal(localUnsubscribe,0);
assert.equal((await disablePush(reg,{unsubscribe:async()=>({revoked:true,...device})},device)).state,'disabled');
assert.equal((await disablePush(local,{unsubscribe:async()=>({revoked:true,...device})},device)).state,'disabled');
assert.equal(localUnsubscribe,1);
const ua=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
const sign=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const privateJwk=await crypto.subtle.exportKey('jwk',sign.privateKey);
const binding={actorProfileId:owner.actorProfileId,artistId:owner.artistId,recipientProfileId:owner.actorProfileId,leaseId:'lease',deviceId:device.deviceId,deviceVersion:device.deviceVersion,notificationId:'event'};
const lease={...binding,subscription:{endpoint,keys:{p256dh:b64url(new Uint8Array(await crypto.subtle.exportKey('raw',ua.publicKey))),auth:b64url(new Uint8Array(16))}}};
let calls=0;
const authority={reserveOne:async()=>lease,authorizeBeforeSend:async()=>({authorized:true,...binding}),recordTerminal:async r=>({recorded:true,...r})};
const opts={enabled:true,authority,transport:async()=>{calls++;return {status:410}},privateJwk,contact:'mailto:synthetic@example.test'};
for(const f of Object.keys(binding)){
  assert.equal((await deliverOneNeutralPush({...opts,authority:{...authority,authorizeBeforeSend:async()=>({authorized:true,...binding,[f]:'different'})}})).state,'admission_unknown_no_retry');
}
assert.equal(calls,0);
for(const f of [...Object.keys(binding),'state']){
  const before=calls;
  assert.equal((await deliverOneNeutralPush({...opts,authority:{...authority,recordTerminal:async r=>({recorded:true,...r,[f]:'different'})}})).state,'record_unknown_no_retry');
  assert.equal(calls,before+1);
}
assert.equal((await deliverOneNeutralPush(opts)).state,'endpoint_gone');
console.log('PASS exact owner/device/endpoint and terminal binding; wrong or missing receipts fail closed; synthetic transport only');
