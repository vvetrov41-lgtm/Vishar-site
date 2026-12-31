// Unmounted source-only UI. No permission prompt on load or effect.
import {useState} from 'react';
import {enablePushFromGesture,disablePush} from './device-opt-in.mjs';
type Owner={actorProfileId:string;artistId:string;sessionId:string};
type Device=Owner&{deviceId:string;deviceVersion:string;endpointSha256:string};
type Props={isCurrent:()=>boolean;eligible:boolean;owner:Owner;publicKey:Uint8Array;registration:ServiceWorkerRegistration|null;device:Device|null;api:{subscribe:(d:unknown,o:Owner,isCurrent:()=>boolean)=>Promise<unknown>;unsubscribe:(d:Device)=>Promise<unknown>};refresh:()=>Promise<void>};
export function PushSettings({isCurrent,eligible,owner,publicKey,registration,device,api,refresh}:Props){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[needsReadback,setNeedsReadback]=useState(false);
 const ownedDevice=device?.actorProfileId===owner.actorProfileId&&device.artistId===owner.artistId?device:null;
 if(!eligible&&!ownedDevice)return null;
 const available=!!registration&&'PushManager' in window&&'Notification' in window;
 async function enable(){
  if(busy||!registration||!isCurrent())return;
  setBusy(true);
  const result=await enablePushFromGesture(registration,Notification,publicKey,api,{pilotAllowed:eligible,isGesture:()=>navigator.userActivation?.isActive===true,owner,isCurrent});
  setMessage(result.state==='enabled'?'Notifications enabled on this device.':result.state==='not_granted'?'Permission was not granted.':'Not confirmed. Do not retry until the device has been checked.');
  if(result.state==='enabled')await refresh().catch(()=>{setNeedsReadback(true)});
  else if(result.state!=='not_granted')setNeedsReadback(true);
  setBusy(false);
 }
 async function disable(){
  if(busy||!ownedDevice||!isCurrent())return;
  setBusy(true);
  const result=await disablePush(registration,api,ownedDevice);
  const remoteRevoked=result.state==='disabled'||result.state.startsWith('remote_revoked_');
  setMessage(result.state==='disabled'?'Notifications disabled on this device.':remoteRevoked?'CRM delivery is disabled. Browser subscription cleanup could not be confirmed.':'Remote revocation was not confirmed. Check device status before retrying.');
  if(remoteRevoked&&result.state!=='disabled')setNeedsReadback(true);
  if(remoteRevoked)await refresh().catch(()=>{setNeedsReadback(true)});
  else setNeedsReadback(true);
  setBusy(false);
 }
 return <section aria-label="Phone notifications">
  <h2>Phone notifications</h2>
  <p>On iPhone, add CRM to your Home Screen in Safari and open it from there. Notifications are optional and contain no client details.</p>
  {ownedDevice?<button type="button" disabled={busy||needsReadback} onClick={disable}>Disable CRM delivery to this device</button>:!available?<p>This browser is not ready for Web Push. In-app notifications remain available.</p>:eligible?<button type="button" disabled={busy||needsReadback} onClick={enable}>Enable on this device</button>:null}
  <p role="status">{message}</p>
  {ownedDevice&&<p>This registered device can receive notifications after owner approval. Disabling stops phone delivery without changing Telegram or email.</p>}
 </section>;
}
