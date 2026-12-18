// Dedicated bridge protocol, not installed on any public page yet.
export function installConsentBridge(scope, connect) {
 const parentOrigin='https://booking.vishartattoo.com';
 if(scope.location.origin!=='https://vishartattoo.com'||scope.parent===scope)return false;
 let connected=false;
 scope.addEventListener('message',event=>{
  if(event.origin!==parentOrigin||event.source!==scope.parent||event.data?.type!=='vishar-consent-connect-v1'||event.ports.length!==1||connected)return;
  const port=event.ports[0];
  try{
   const worker=connect();
   connected=true;
   port.onmessage=({data})=>worker.postMessage(data);
   worker.onmessage=({data})=>port.postMessage(data);
   port.onmessageerror=()=>{port.close();worker.close()};
   worker.onmessageerror=()=>{port.close();worker.close()};
   worker.start?.();port.start?.();
   port.postMessage({type:'vishar-consent-ready-v1'});
  }catch{port.close()}
 });
 return true;
}
