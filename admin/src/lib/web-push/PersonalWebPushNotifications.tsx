import {useEffect,useState,useCallback,useRef} from 'react';
import {PushSettings} from './PushSettings';
type Owner={actorProfileId:string;artistId:string;sessionId:string};
type Device=Owner&{deviceId:string;deviceVersion:string;endpointSha256:string};
type Status=Owner&{eligible:boolean;publicKey:Uint8Array;device:Device|null};
type Api={getWebPushStatus:()=>Promise<unknown>;registerWebPush:(data:unknown,expected:Owner,isCurrent:()=>boolean)=>Promise<unknown>;revokeWebPush:(device:unknown,expected:Owner,isCurrent:()=>boolean)=>Promise<unknown>;watchWebPushSession:(onChange:(id:string|null)=>void)=>()=>void};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function parse(raw:unknown,profileId:string):Status|null{
 if(!raw||typeof raw!=='object')return null;
 const v=raw as Record<string,unknown>;
 if(v.actorProfileId!==profileId||typeof v.sessionId!=='string'||!UUID.test(v.sessionId)||typeof v.artistId!=='string'||!UUID.test(v.artistId)||typeof v.eligible!=='boolean'||!v.device||typeof v.device!=='object')return null;
 const d=v.device as Record<string,unknown>, owner={actorProfileId:profileId,artistId:v.artistId,sessionId:v.sessionId};
 let device:Device|null=null;
 if(d.active===true){
  if(d.actorProfileId!==profileId||d.artistId!==v.artistId||typeof d.deviceId!=='string'||!UUID.test(d.deviceId)||typeof d.deviceVersion!=='string'||!UUID.test(d.deviceVersion)||typeof d.endpointSha256!=='string'||!(/^[0-9a-f]{64}$/).test(d.endpointSha256))return null;
  device={...owner,deviceId:d.deviceId,deviceVersion:d.deviceVersion,endpointSha256:d.endpointSha256};
 }else if(d.active!==false)return null;
 let publicKey=new Uint8Array();
 if(v.eligible&&typeof v.publicKey==='string'){
  try{publicKey=Uint8Array.from(atob(v.publicKey.replace(/-/g,'+').replace(/_/g,'/')),ch=>ch.charCodeAt(0))}catch{}
 }
 return {...owner,eligible:v.eligible&&publicKey.length===65&&publicKey[0]===4,publicKey,device};
}
export function PersonalWebPushNotifications({profileId,api}:{profileId:string;api:Api}){
 const [status,setStatus]=useState<Status|null>(null),[registration,setRegistration]=useState<ServiceWorkerRegistration|null>(null);
 const epoch=useRef(0),binding=useRef<string|null>(null);
 const refresh=useCallback(async()=>{
  const id=++epoch.current;
  let value:Status|null;
  try{value=parse(await api.getWebPushStatus(),profileId)}catch{value=null}
  if(epoch.current!==id)return;
  binding.current=value?.sessionId??null;
  setStatus(value);setRegistration(null);
  if(!value||!('serviceWorker' in navigator)||!('PushManager' in window))return;
  try{
   // No permission prompt; register only after positive current eligibility.
   // For revoke-only state inspect an existing registration, do not create one.
   const reg=value.eligible?await navigator.serviceWorker.register('/crm-web-push-worker.js',{scope:'/'}):await navigator.serviceWorker.getRegistration('/');
   if(epoch.current===id&&reg?.active?.scriptURL===new URL('/crm-web-push-worker.js',location.origin).href)setRegistration(reg);
   else if(epoch.current===id&&value.eligible){
    const ready=await navigator.serviceWorker.ready;
    if(epoch.current===id&&ready.active?.scriptURL===new URL('/crm-web-push-worker.js',location.origin).href)setRegistration(ready);
   }
  }catch{/* remote revoke still available */}
 },[api,profileId]);
 useEffect(()=>{
  const stop=api.watchWebPushSession(id=>{
   if(binding.current!==id){
    binding.current=null;epoch.current++;setStatus(null);setRegistration(null);
    if(id)void refresh();
   }
  });
  void refresh();
  return()=>{stop();binding.current=null;epoch.current++;};
 },[api,refresh]);
 if(!status)return null;
 return <PushSettings key={status.sessionId} isCurrent={()=>binding.current===status.sessionId} eligible={status.eligible} owner={status} publicKey={status.publicKey} device={status.device} registration={registration}
  api={{subscribe:api.registerWebPush,unsubscribe:device=>api.revokeWebPush(device,{actorProfileId:status.actorProfileId,artistId:status.artistId,sessionId:status.sessionId},()=>binding.current===status.sessionId)}} refresh={refresh}/>;
}
