import { createConsentPortClient } from './measurement-consent-port.mjs';
export function connectBookingConsent(scope, {timeoutMs=3000}={}) {
 return new Promise(resolve=>{
  if(scope.location.origin!=='https://booking.vishartattoo.com')return resolve(null);
  let frame,channel,timer,settled=false;
  function fail(){
   if(settled)return;
   settled=true;clearTimeout(timer);
   channel?.port1.close();channel?.port2.close();frame?.remove();resolve(null);
  }
  try{
   frame=scope.document.createElement('iframe');
   frame.hidden=true;frame.title='Consent preferences';
   frame.referrerPolicy='no-referrer';
   channel=new scope.MessageChannel();
   channel.port1.onmessage=({data})=>{
    if(settled||data?.type!=='vishar-consent-ready-v1')return;
    settled=true;clearTimeout(timer);
    const client=createConsentPortClient(channel.port1,{timeoutMs});
    resolve(Object.freeze({refresh:client.refresh,save:client.save,close(){client.close();frame.remove()}}));
   };
   channel.port1.onmessageerror=fail;
   frame.addEventListener('error',fail,{once:true});
   frame.addEventListener('load',()=>{
    if(settled)return;
    try{frame.contentWindow.postMessage({type:'vishar-consent-connect-v1'},'https://vishartattoo.com',[channel.port2])}catch{fail()}
   },{once:true});
   timer=setTimeout(fail,timeoutMs);
   frame.src='https://vishartattoo.com/api/measurement-consent-bridge';
   scope.document.body.append(frame);
  }catch{fail()}
 });
}
