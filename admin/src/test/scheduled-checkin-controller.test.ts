import {describe,it,expect,vi} from 'vitest';
import type {CrmClient} from '../lib/api';
import {createScheduledCheckinCancellationTransport,type CheckinScope,type CheckinAdmission,type CheckinAttempt} from '../lib/scheduled-checkin-cancellation';
import {createScheduledCheckinController} from '../lib/scheduled-checkin-controller';
import {journalTransition,inspectJournal} from '../../../specs/1589-checkin-cancellation/admitted-journal-model.mjs';
import type {AdmittedJournalStore,JournalRecord} from '../../../specs/1589-checkin-cancellation/admitted-journal-store.mjs';

const id=(n:number)=>`c1589000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope:CheckinScope={actorId:id(21),artistId:id(2),sessionId:id(6),jobId:id(11)};
const revision='a'.repeat(64), changed='b'.repeat(64);
const ok=(data:unknown)=>({data,error:null});
function fixture(){
 let mono=100,wall=1000,ids=80,generation=0,record:JournalRecord|undefined;
 let currentAdmission:CheckinAdmission|undefined,bound:CheckinAttempt|undefined,terminal:CheckinAttempt|undefined;
 let losePrepare=false,loseCancel=false,denyStorage=false,afterStore:()=>void=()=>{};
 let cancelCount=0;
 const store:AdmittedJournalStore={
   read:async s=>inspectJournal(s,record),
   transition:async(s,req,observation)=>{
     if(denyStorage)return {outcome:'unavailable'};
     const step=journalTransition(s,record,req,observation);
     if(step.outcome!=='unavailable')record=step.record;
     afterStore();
     return step;
   }
 };
 const rpc=vi.fn<CrmClient['rpc']>(async(_name,args)=>{
   const action=args?.p_action;
   if(action==='observe')return ok({...scope,outcome:'observed',scheduledAt:'2026-12-12T10:00:00Z',currentRevision:terminal?changed:revision,currentGeneration:generation,serverNow:1000,
     canRecover:!terminal,recovery:bound&&!terminal?'pending':'clear',
     ...(bound&&!terminal?{originalAttempt:bound}:{}),
     ...(currentAdmission&&!bound?{currentAdmission}:{}),
     ...(terminal&&args?.p_attempt===terminal.operationId?{settlement:{...terminal,outcome:'cancelled',currentRevision:changed}}:{})});
   if(action==='recover'){
     if(bound&&!terminal)return ok({outcome:'pending',challenge:args?.p_challenge,currentRevision:revision,originalAttempt:bound});
     currentAdmission={...scope,revision,generation:++generation,admissionChallenge:String(args?.p_challenge),validUntil:61000};
     return ok({...currentAdmission,outcome:'admitted',challenge:args?.p_challenge,serverNow:1000});
   }
   if(action==='prepare'){
     if(record?.state!=='pending'||record.attempt.operationId!==args?.p_attempt)throw Error('storage must commit first');
     bound={...currentAdmission!,operationId:String(args?.p_attempt)};
     if(losePrepare)throw Error('lost prepare reply');
     return ok({...bound,outcome:'prepared'});
   }
   if(action==='cancel'){
     cancelCount++;terminal=bound;
     if(loseCancel)throw Error('lost cancel reply');
     return ok({...terminal,outcome:'cancelled'});
   }
   if(action==='reconcile'){
     if(terminal)return ok({...terminal,outcome:'cancelled',currentRevision:changed,refreshId:args?.p_refresh});
     if(bound){
       const old=bound;bound=undefined;currentAdmission=undefined;
       return ok({...old,outcome:'safe_to_confirm_again',currentRevision:revision,refreshId:args?.p_refresh});
     }
     return ok({outcome:'unavailable'});
   }
   return ok({outcome:'unavailable'});
 });
 let authChanged:()=>void=()=>{};
 const client={rpc,auth:{getSession:async()=>({data:{session:{user:{id:scope.actorId}}},error:null}),onAuthStateChange:(fn:()=>void)=>{authChanged=fn;return {data:{subscription:{unsubscribe:()=>{}}}};}}} as unknown as Pick<CrmClient,'rpc'|'auth'>;
 const make=()=>{const t=createScheduledCheckinCancellationTransport(client,{mono:()=>mono,wall:()=>wall,online:()=>true});const c=createScheduledCheckinController(t,store,()=>id(++ids));c.setScope(scope);return c;};
 const controller=make();
 return {controller,make,rpc,record:()=>record,clearRecord:()=>{record=undefined;},cancelCount:()=>cancelCount,losePrepare:()=>{losePrepare=true;},loseCancel:()=>{loseCancel=true;},denyStorage:()=>{denyStorage=true;},afterStore:(fn:()=>void)=>{afterStore=fn;},authChanged:()=>authChanged(),advance:(ms:number)=>{mono+=ms;wall+=ms;}};
}
async function ready(f:ReturnType<typeof fixture>){
 const r=await f.controller.recover();expect(r.state).toBe('ready');
 if(r.state!=='ready')throw Error('not armed');return r;
}
describe('durable cancellation controller (real transport, reducer, mock RPC/storage)',()=>{
 it('commits reservation before prepare, verifies and durably settles exact cancellation',async()=>{
  const f=fixture(),ticket=await ready(f);
  expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','recover','observe']);
  expect(await f.controller.confirm(ticket)).toEqual({state:'cancelled'});
  expect(f.record()?.state).toBe('settled');
  expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','recover','observe','observe','prepare','cancel','observe','reconcile','observe']);
  expect(await f.controller.confirm(ticket)).toEqual({state:'unavailable'});
  expect(f.cancelCount()).toBe(1);
  expect(await f.controller.recover()).toEqual({state:'cancelled'});
 });
 it('lost cancellation response stays pending, restart only reconciles exact bound identity',async()=>{
  const f=fixture(),ticket=await ready(f);f.loseCancel();
  expect(await f.controller.confirm(ticket)).toEqual({state:'pending'});
  expect(f.record()?.state).toBe('pending');
  const resumed=f.make();
  expect(await resumed.recover()).toEqual({state:'cancelled'});
  expect(f.record()?.state).toBe('settled');
  expect(f.cancelCount()).toBe(1);
 });
 it('lost prepare response never sends cancel, missing storage restores known own bound attempt',async()=>{
  const f=fixture(),ticket=await ready(f);f.losePrepare();
  expect(await f.controller.confirm(ticket)).toEqual({state:'pending'});
  const old=f.record();
  f.clearRecord();const resumed=f.make();
  expect(await resumed.recover()).toEqual({state:'pending'});
  expect(f.record()).toEqual(old);expect(f.cancelCount()).toBe(0);
 });
 it('storage denial cannot transmit prepare',async()=>{
  const f=fixture(),ticket=await ready(f);f.denyStorage();
  expect(await f.controller.confirm(ticket)).toEqual({state:'unavailable'});
  expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).not.toContain('prepare');
 });
 it('auth event during reservation preserves pending but never prepares',async()=>{
  const f=fixture(),ticket=await ready(f);f.afterStore(f.authChanged);
  expect(await f.controller.confirm(ticket)).toEqual({state:'pending'});
  expect(f.record()?.state).toBe('pending');
  expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).not.toContain('prepare');
 });
 it('expiry during reservation preserves pending but never prepares',async()=>{
  const f=fixture(),ticket=await ready(f);f.afterStore(()=>f.advance(61000));
  expect(await f.controller.confirm(ticket)).toEqual({state:'pending'});
  expect(f.record()?.state).toBe('pending');
  expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).not.toContain('prepare');
 });
 it('fresh read of the same admission allows deliberate confirmation after the local sample ages',async()=>{
  const f=fixture(),ticket=await ready(f);
  f.advance(6000);
  expect(await f.controller.confirm(ticket)).toEqual({state:'cancelled'});
  expect(f.cancelCount()).toBe(1);
 });
 it('changed scheduled time invalidates confirmation even if the revision is repeated',async()=>{
  const f=fixture(),ticket=await ready(f);
  f.rpc.mockResolvedValueOnce(ok({...scope,outcome:'observed',currentRevision:revision,currentGeneration:ticket.admission.generation,
    scheduledAt:'2026-12-12T11:00:00Z',serverNow:1000,canRecover:true,recovery:'clear',currentAdmission:ticket.admission}));
  expect(await f.controller.confirm(ticket)).toEqual({state:'unavailable'});
  expect(f.cancelCount()).toBe(0);
 });
 it('scope A-B-A invalidates previous confirmation ticket',async()=>{
  const f=fixture(),ticket=await ready(f);
  f.controller.setScope({...scope,artistId:id(99)});f.controller.setScope(scope);
  expect(await f.controller.confirm(ticket)).toEqual({state:'unavailable'});
  expect(f.cancelCount()).toBe(0);
 });
});
