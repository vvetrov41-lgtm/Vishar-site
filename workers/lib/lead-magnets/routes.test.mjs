import test from 'node:test';import assert from 'node:assert/strict';import {dispatchLeadMagnet} from './routes.mjs';
const url='https://api.vishartattoo.com/api/lead-magnets/cover-up-guide',p={request_id:'11111111-1111-4111-8111-111111111111',first_name:'Reader',email:'vvetrov41@gmail.com',marketing_opt_in:false,marketing_consent_version:'coverup-email-v1',website:'',attribution:{}};
const env={VISHAR_ENVIRONMENT:'production',LEAD_MAGNET_INTAKE_ENABLED:'true',PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:true})}};
function req(path=url,body=p){return new Request(path,{method:'POST',headers:{Origin:'https://vishartattoo.com','Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'},body:JSON.stringify(body)})}
test('exact host and separate feature gate; no capture or wake when disabled',async()=>{let captured=0,woken=0;const deps={createDb:()=>({capture:async()=>{captured++;return {ok:true,delivery_queued:true,download_url:'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf'}}})};const e={...env,BOOKING_FALLBACK_GMAIL_SERVICE:{drainLeadMagnetOutbox:async()=>{woken++}}};assert.equal((await dispatchLeadMagnet(req(url.replace('api.vishartattoo.com','other.invalid')),e,{},deps)).status,404);assert.equal((await dispatchLeadMagnet(req(),{...e,LEAD_MAGNET_INTAKE_ENABLED:'false'},{},deps)).status,503);assert.equal(captured,0);assert.equal(woken,0);let pending=[];assert.equal((await dispatchLeadMagnet(req(),e,{waitUntil:x=>pending.push(x)},deps)).status,200);await Promise.all(pending);assert.equal(captured,1);assert.equal(woken,1)});
test('missing rate limiter fails closed before secret backed capture',async()=>{let called=false;const r=await dispatchLeadMagnet(req(),{...env,PUBLIC_WRITE_RATE_LIMIT:null},{},{createDb:()=>{called=true;throw Error('must not access')}});assert.equal(r.status,429);assert.equal(called,false)});

test('production pilot rejects unrelated recipient without persistence or wake',async()=>{let captured=0,woken=0;const r=await dispatchLeadMagnet(req(url,{...p,email:'reader@example.invalid'}),{...env,BOOKING_FALLBACK_GMAIL_SERVICE:{drainLeadMagnetOutbox:async()=>{woken++}}},{waitUntil:()=>{throw Error('unexpected wake')}},{createDb:()=>({capture:async()=>{captured++;throw Error('unexpected capture')}})});assert.equal(r.status,403);assert.equal(captured,0);assert.equal(woken,0)});

test('owner opt-in requires explicit pilot and unsubscribe gates; non-owner is always denied',async()=>{
 let captured=[];
 const deps={createDb:()=>({capture:async args=>{captured.push(args);return {ok:true,delivery_queued:true,download_url:'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf'}}})};
 const optin={...p,marketing_opt_in:true};
 for(const settings of [env,{...env,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'true'},{...env,LEAD_MAGNET_UNSUBSCRIBE_ENABLED:'true'},{...env,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'false',LEAD_MAGNET_UNSUBSCRIBE_ENABLED:'true'}]){
  assert.equal((await dispatchLeadMagnet(req(url,optin),settings,{},deps)).status,403);
 }
 const enabled={...env,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'true',LEAD_MAGNET_UNSUBSCRIBE_ENABLED:'true'};
 for(const marketing_opt_in of [false,true])assert.equal((await dispatchLeadMagnet(req(url,{...p,email:'reader@example.invalid',marketing_opt_in}),enabled,{},deps)).status,403);
 assert.equal(captured.length,0);
 assert.equal((await dispatchLeadMagnet(req(url,optin),enabled,{},deps)).status,200);
 assert.equal(captured.length,1);assert.equal(captured[0].p_marketing_opt_in,true);
});

test('explicit public production release accepts normal recipients but never implies marketing consent',async()=>{
 const captures=[];const deps={createDb:()=>({capture:async args=>{captures.push(args);return {ok:true,delivery_queued:true,download_url:'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf'}}})};
 const publicEnv={...env,LEAD_MAGNET_PUBLIC_ENABLED:'true'};const reader={...p,email:'reader@example.invalid'};
 assert.equal((await dispatchLeadMagnet(req(url,reader),publicEnv,{},deps)).status,200);
 assert.equal(captures[0].p_marketing_opt_in,false);
 assert.equal((await dispatchLeadMagnet(req(url,{...reader,marketing_opt_in:true}),publicEnv,{},deps)).status,403);
 assert.equal((await dispatchLeadMagnet(req(url,{...reader,marketing_opt_in:true}),{...publicEnv,LEAD_MAGNET_UNSUBSCRIBE_ENABLED:'true'},{},deps)).status,200);
 assert.equal(captures[1].p_marketing_opt_in,true);
 assert.equal(captures.length,2);
 for(const flag of ['false','TRUE','',undefined])assert.equal((await dispatchLeadMagnet(req(url,reader),{...env,LEAD_MAGNET_PUBLIC_ENABLED:flag},{},deps)).status,403);
});
