// Unmounted application controller. The canonical IndexedDB store is shared
// with the persistent-browser tests. No provider calls or automatic retries.
import {createAdmittedJournalStore,type AdmittedJournalStore} from '../../../specs/1589-checkin-cancellation/admitted-journal-store.mjs';
import type {CrmClient} from './api';
import {discoverScheduledCheckin,createScheduledCheckinCancellationTransport,type CheckinSessionScope,type CheckinDiscovery,type CheckinScope,type CheckinAdmission,type CheckinAttempt,type CheckinObservation} from './scheduled-checkin-cancellation';

type Transport=ReturnType<typeof createScheduledCheckinCancellationTransport>;
type Ready=Readonly<{state:'ready';admission:CheckinAdmission;epoch:number;confirmationId:string;scheduledAt:string}>;
export type CheckinControllerState=Ready|{state:'unavailable'|'pending'|'needs_recovery'|'cancelled'};
const unavailable=():CheckinControllerState=>({state:'unavailable'});
const pending=():CheckinControllerState=>({state:'pending'});
const scopeKeys=['actorId','artistId','sessionId','jobId'] as const;
const sameScope=(a:CheckinScope,b:CheckinScope)=>scopeKeys.every(k=>a[k]===b[k]);
const sameAdmission=(a:CheckinAdmission,b:CheckinAdmission)=>sameScope(a,b)&&a.revision===b.revision&&a.generation===b.generation&&a.validUntil===b.validUntil&&a.admissionChallenge===b.admissionChallenge;
const sameAttempt=(a:CheckinAttempt,b:CheckinAttempt)=>sameAdmission(a,b)&&a.operationId===b.operationId;
const live=(o:CheckinObservation,a:CheckinAdmission)=>o.canRecover&&o.recovery==='clear'&&o.clockFresh&&o.serverNow<a.validUntil&&!!o.currentAdmission&&sameAdmission(o.currentAdmission,a);
const admissionView=(o:CheckinObservation,a:CheckinAdmission)=>({...o,...a,eligible:live(o,a)});

export function createScheduledCheckinController(transport:Transport,store:AdmittedJournalStore,randomId:()=>string=()=>crypto.randomUUID()) {
 let scope:CheckinScope|null=null, generation=0, busy=false, disposed=false;
 let armed:Ready|null=null;
 function invalidate(){generation++;armed=null;scope=null;transport.invalidate();}
 function setScope(next:CheckinScope|null){invalidate();if(!disposed&&next){scope=Object.freeze({...next});transport.setScope(scope);}}
 function valid(g:number,s:CheckinScope,o?:CheckinObservation){
  if(disposed||generation!==g||!scope||!sameScope(scope,s))return false;
  if(!o)return true;
  const now=transport.view();
  return !!now&&now.epoch===o.epoch&&sameScope(now,s)&&now.currentRevision===o.currentRevision&&now.currentGeneration===o.currentGeneration&&now.scheduledAt===o.scheduledAt;
 }
 function arm(g:number,s:CheckinScope,o:CheckinObservation,a:CheckinAdmission):CheckinControllerState {
  if(!valid(g,s,o))return unavailable();
  const now=transport.view();
  if(!now||!live(now,a))return unavailable();
  armed=Object.freeze({state:'ready',admission:Object.freeze({...a}),epoch:now.epoch,confirmationId:randomId(),scheduledAt:now.scheduledAt});
  return armed;
 }
 async function exclusive(fn:(g:number,s:CheckinScope)=>Promise<CheckinControllerState>):Promise<CheckinControllerState>{
  if(busy||!scope||disposed)return unavailable();
  busy=true;
  const g=generation,s=scope;
  try{return await fn(g,s);}catch{return unavailable();}finally{busy=false;}
 }
 async function settle(g:number,s:CheckinScope,attempt:CheckinAttempt,o:CheckinObservation,allowRetire:boolean):Promise<CheckinControllerState>{
  if(!valid(g,s,o))return pending();
  const refreshId=randomId(),receipt=await transport.reconcile(attempt,o,refreshId);
  if(!receipt||!valid(g,s,receipt.observation))return pending();
  const latest=transport.view();
  if(!latest)return pending();
  if(receipt.receipt.outcome==='retired_admission'){
   if(!allowRetire||!live(latest,receipt.receipt.currentAdmission))return pending();
   const a=receipt.receipt.currentAdmission;
   const written=await store.transition(s,{action:'replaceRetired',expected:attempt,receipt:receipt.receipt,refreshId,epoch:latest.epoch},admissionView(latest,a));
   if(written.outcome!=='retired'||written.record.state!=='admitted'||!sameAdmission(written.record.admission,a))return pending();
   return arm(g,s,latest,a);
  }
  const written=await store.transition(s,{action:'settleBound',expected:attempt,receipt:receipt.receipt,refreshId,epoch:latest.epoch},latest);
  if(written.outcome!=='settled'||written.record.state!=='settled'||!sameAttempt(written.record.attempt,attempt)||!valid(g,s,latest))return pending();
  return written.record.settlement.outcome==='cancelled'?{state:'cancelled'}:{state:'needs_recovery'};
 }
 async function recover():Promise<CheckinControllerState>{
  return exclusive(async(g,s)=>{
   // Recovery is a separate explicit user action; never automatically confirm.
   armed=null;
   const stored=await store.read(s);
   if(!valid(g,s)||stored.outcome==='unavailable')return unavailable();
   const record=stored.outcome==='read'?stored.record:undefined;
   const attempt=record&&record.state!=='admitted'?record.attempt:undefined;
   let o=await transport.observe(attempt);
   if(!o||!valid(g,s,o))return unavailable();
   if(record?.state==='settled'&&record.settlement.outcome==='cancelled'){
    return o.settlement?.outcome==='cancelled'&&sameAttempt(o.settlement,record.attempt)?{state:'cancelled'}:unavailable();
   }
   if(record?.state==='pending'){
    if(o.originalAttempt&&!sameAttempt(o.originalAttempt,record.attempt))return pending();
    // Bound or settled proof: reconcile, never issue a fresh confirmation.
    if(o.originalAttempt||o.settlement)return settle(g,s,record.attempt,o,false);
    // Uncertain unbound attempt: only fresh server admission + retirement
    // receipt can replace it. Ordinary clear and timeout are insufficient.
    if(o.recovery!=='clear'||!o.canRecover)return pending();
   }
   if(!o.canRecover)return record?.state==='pending'?pending():unavailable();
   const challenge=randomId(),response=await transport.recover(o,challenge);
   if(!response||!valid(g,s,response.observation))return record?.state==='pending'?pending():unavailable();
   o=response.observation;
   if(response.outcome==='pending'){
    if(record?.state==='pending')return sameAttempt(record.attempt,response.attempt)?settle(g,s,record.attempt,o,false):pending();
    // Only absence may restore a bound attempt. Never overwrite an existing
    // incompatible or competing local record.
    if(record)return pending();
    const restored=await store.transition(s,{action:'restoreBound',expected:null,challenge,
     receipt:{outcome:'pending',challenge,currentRevision:o.currentRevision,originalAttempt:response.attempt}},o);
    return restored.outcome==='restored'&&valid(g,s,o)?pending():unavailable();
   }
   if(record?.state==='pending')return settle(g,s,record.attempt,o,true);
   const a=response.admission,now=transport.view();
   if(!now||!live(now,a))return unavailable();
   const write=await store.transition(s,{action:'install',expected:record?.admission??null,
    ...(record?.state==='settled'?{expectedAttempt:record.attempt}:{}),challenge,receipt:{...a,outcome:'admitted'}},admissionView(now,a));
   if(write.outcome!=='installed'||write.record.state!=='admitted'||!sameAdmission(write.record.admission,a))return unavailable();
   return arm(g,s,now,a);
  });
 }
 async function confirm(ticket:Ready):Promise<CheckinControllerState>{
  return exclusive(async(g,s)=>{
   const exact=armed;armed=null; // single use, even on a storage or network failure
   if(!exact||ticket.confirmationId!==exact.confirmationId||ticket.epoch!==exact.epoch||ticket.scheduledAt!==exact.scheduledAt||!sameAdmission(ticket.admission,exact.admission))return unavailable();
   const previous=transport.view(),a=exact.admission;
   if(!previous||previous.epoch!==exact.epoch||!valid(g,s,previous)||!previous.currentAdmission||!sameAdmission(previous.currentAdmission,a))return unavailable();
   // Refresh only the clock and the exact already-confirmed admission.
   // No new admission or automatic re-confirmation after changed state.
   const view=await transport.observe();
   if(!view||!valid(g,s,view)||view.scheduledAt!==exact.scheduledAt||!live(view,a))return unavailable();
   const attempt=Object.freeze({...a,operationId:randomId()});
   const reserved=await store.transition(s,{action:'reserve',attempt},admissionView(view,a));
   if(reserved.outcome!=='stored'||reserved.record.state!=='pending'||!sameAttempt(reserved.record.attempt,attempt))return unavailable();
   const fresh=transport.view();
   if(!fresh||!valid(g,s,view)||!live(fresh,a))return pending();
   const prepared=await transport.prepare(attempt,view.epoch);
   if(!prepared||!valid(g,s,view))return pending();
   const cancelled=await transport.cancel(attempt,view.epoch,prepared);
   if(!cancelled||!valid(g,s,view))return pending();
   // Never display success from the mutation response alone. Separate
   // authenticated readback + exact durable settlement is required.
   const observed=await transport.observe(attempt);
   if(!observed||!valid(g,s,observed)||observed.settlement?.outcome!=='cancelled'||!sameAttempt(observed.settlement,attempt))return pending();
   return settle(g,s,attempt,observed,false);
  });
 }
 return Object.freeze({setScope,invalidate,recover,confirm,dispose(){disposed=true;invalidate();transport.dispose();}});
}
// Real browser storage; the caller must mount only after release gates.
// A stable name prevents each remount from pretending the journal is empty.
export function createCheckinBrowserController(transport:Transport,indexedDB:IDBFactory,host:Window=window){
 const controller=createScheduledCheckinController(transport,createAdmittedJournalStore(indexedDB,'vishar-scheduled-checkin-cancellation-v2'));
 const invalidate=()=>controller.invalidate();
 const visibility=()=>{if(host.document.visibilityState!=='visible')invalidate();};
 host.document.addEventListener('visibilitychange',visibility);
 host.document.addEventListener('freeze',invalidate);
 host.addEventListener('pagehide',invalidate);
 host.addEventListener('offline',invalidate);
 return Object.freeze({...controller,dispose(){
  host.document.removeEventListener('visibilitychange',visibility);
  host.document.removeEventListener('freeze',invalidate);
  host.removeEventListener('pagehide',invalidate);
  host.removeEventListener('offline',invalidate);
  controller.dispose();
 }});
}


export type CheckinHostFactory=(scope:CheckinSessionScope,onInvalidated:()=>void)=>ReturnType<typeof createScheduledCheckinHost>|null;
// Mount boundary: all authority is private to a single session/actor host.
// Destroy on auth, navigation, sign-out intent or browser lifecycle loss.
export function createScheduledCheckinHost(client:Pick<CrmClient,'rpc'|'auth'>,scope:CheckinSessionScope,onInvalidated:()=>void,host:Window=window){
 const exact=Object.freeze({...scope});
 let disposed=false,controller:ReturnType<typeof createCheckinBrowserController>|null=null;
 let authSubscription:{unsubscribe:()=>void}|null=null;
 let discovery:Extract<CheckinDiscovery,{outcome:'discovered'}>|null=null;
 let discovering=false;
 const dispose=()=>{
  if(disposed)return;
  disposed=true;controller?.dispose();controller=null;discovery=null;
  authSubscription?.unsubscribe();
  host.document.removeEventListener('visibilitychange',visibility);
  host.document.removeEventListener('freeze',invalidate);
  host.removeEventListener('pagehide',invalidate);
  host.removeEventListener('offline',invalidate);
 };
 const invalidate=()=>{if(!disposed){dispose();onInvalidated();}};
 const visibility=()=>{if(host.document.visibilityState!=='visible')invalidate();};
 authSubscription=client.auth.onAuthStateChange((event,session)=>{
  if(event==='INITIAL_SESSION'&&session?.user?.id===exact.actorId)return;
  // Defer initial synchronous event until the subscription is assigned.
  if(!authSubscription){queueMicrotask(invalidate);return;}
  invalidate();
 }).data.subscription;
 host.document.addEventListener('visibilitychange',visibility);
 host.document.addEventListener('freeze',invalidate);
 host.addEventListener('pagehide',invalidate);
 host.addEventListener('offline',invalidate);
 async function discover():Promise<CheckinDiscovery>{
  if(disposed||discovering)return {outcome:'unavailable'};
  discovering=true;
  controller?.dispose();controller=null;discovery=null;
  const result=await discoverScheduledCheckin(client,exact,()=>!disposed);
  discovering=false;
  if(disposed)return {outcome:'unavailable'};
  if(result.outcome==='discovered'){
   discovery=result;
   try{
    const storage=host.indexedDB;
    const transport=createScheduledCheckinCancellationTransport(client);
    try{controller=createCheckinBrowserController(transport,storage,host);controller.setScope(result);}
    catch{transport.dispose();throw Error('checkin storage unavailable');}
   }catch{discovery=null;return {outcome:'unavailable'};}
  }
  return result;
 }
 async function recover():Promise<CheckinControllerState>{
  if(disposed||!controller||!discovery)return unavailable();
  return controller.recover();
 }
 async function confirm(ticket:Ready):Promise<CheckinControllerState>{
  if(disposed||!controller||!discovery)return unavailable();
  return controller.confirm(ticket);
 }
 return Object.freeze({discover,recover,confirm,dispose,invalidate});
}
