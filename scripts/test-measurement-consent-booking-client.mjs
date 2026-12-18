import assert from 'node:assert/strict';
import { connectBookingConsent } from '../lib/measurement-consent-booking-client.mjs';
assert.equal(await connectBookingConsent({location:{origin:'https://crm.vishartattoo.com'}}),null);
function fixture(ready){
 let frame,channel;
 const scope={location:{origin:'https://booking.vishartattoo.com'},MessageChannel:class{
 constructor(){channel=this;this.port1={close(){},start(){}};this.port2={close(){}}}
 },document:{createElement(){frame={handlers:{},addEventListener(k,f){this.handlers[k]=f},remove(){this.removed=true},contentWindow:{postMessage(data,origin,ports){assert.equal(origin,'https://vishartattoo.com');assert.equal(ports[0],channel.port2);if(ready)channel.port1.onmessage({data:{type:'vishar-consent-ready-v1'}})}}};return frame},body:{append(f){f.handlers.load()}}}};
 return {scope,frame:()=>frame};
}
const good=fixture(true);const client=await connectBookingConsent(good.scope);assert.ok(client);client.close();assert.ok(good.frame().removed);
const bad=fixture(false);assert.equal(await connectBookingConsent(bad.scope,{timeoutMs:5}),null);assert.ok(bad.frame().removed);
