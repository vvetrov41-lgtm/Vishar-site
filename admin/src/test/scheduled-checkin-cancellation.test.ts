import {describe,it,expect,vi} from 'vitest';
import type {CrmClient} from '../lib/api';
import {createScheduledCheckinCancellationTransport,discoverScheduledCheckin,discoverDueScheduledCheckins,checkinClock,type CheckinScope,type CheckinAdmission,type CheckinAttempt} from '../lib/scheduled-checkin-cancellation';

const id=(n:number)=>`c1589000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope:CheckinScope={actorId:id(21),artistId:id(2),sessionId:id(6),jobId:id(11)};
const rev='a'.repeat(64);
const admission:CheckinAdmission={...scope,revision:rev,generation:1,admissionChallenge:id(81),validUntil:61000};
const attempt:CheckinAttempt={...admission,operationId:id(91)};
const observed={...scope,outcome:'observed',scheduledAt:'2026-12-12T10:00:00Z',currentRevision:rev,currentGeneration:1,serverNow:1000,canRecover:true,recovery:'clear',currentAdmission:admission};
const ok=(data:unknown)=>({data,error:null});
function fixture(){
  let mono=100,wall=1000,online=true,actor=scope.actorId;
  let authChange:((event:string,session:unknown)=>void)|undefined;
  const rpc=vi.fn<CrmClient['rpc']>();
  const getSession=vi.fn(async()=>({data:{session:{user:{id:actor}}},error:null}));
  const unsubscribe=vi.fn();
  const client={rpc,auth:{getSession,onAuthStateChange:(callback:typeof authChange)=>{authChange=callback;return {data:{subscription:{unsubscribe}}};}}} as unknown as Pick<CrmClient,'rpc'|'auth'>;
  const transport=createScheduledCheckinCancellationTransport(client,{mono:()=>mono,wall:()=>wall,online:()=>online});
  transport.setScope(scope);
  return {client,transport,rpc,getSession,unsubscribe,authChange:()=>authChange?.('SIGNED_OUT',null),actor:(id:string)=>{actor=id;},advance:(ms:number)=>{mono+=ms;wall+=ms;},suspend:(ms:number)=>{wall+=ms;},offline:()=>{online=false;}};
}
describe('scheduled check-in real transport contract (mock RPC)',()=>{
  it('uses only fenced endpoint, exact scope and independently verified recovery',async()=>{
    const f=fixture();
    f.rpc.mockResolvedValueOnce(ok({...observed,currentGeneration:0,currentAdmission:undefined})).mockResolvedValueOnce(ok({...admission,outcome:'admitted',challenge:admission.admissionChallenge,serverNow:1000})).mockResolvedValueOnce(ok(observed));
    const first=await f.transport.observe();
    expect(first).not.toBeNull();
    const result=await f.transport.recover(first!,admission.admissionChallenge);
    expect(result?.outcome).toBe('admitted');
    expect(f.rpc.mock.calls.map(([name,args])=>[name,args?.p_action])).toEqual([['manage_scheduled_checkin_cancellation','observe'],['manage_scheduled_checkin_cancellation','recover'],['manage_scheduled_checkin_cancellation','observe']]);
    expect(f.rpc.mock.calls[1][1]).toMatchObject({p_artist:scope.artistId,p_session:scope.sessionId,p_job:scope.jobId,p_generation:0,p_revision:rev,p_challenge:admission.admissionChallenge});
    expect(await f.transport.recover(first!,admission.admissionChallenge)).toBeNull();
    expect(f.rpc).toHaveBeenCalledTimes(3);
  });
  it('does not accept recovered admission without separate exact readback',async()=>{
    const f=fixture();
    f.rpc.mockResolvedValueOnce(ok({...observed,currentGeneration:0,currentAdmission:undefined})).mockResolvedValueOnce(ok({...admission,outcome:'admitted',challenge:admission.admissionChallenge})).mockResolvedValueOnce(ok({...observed,currentAdmission:{...admission,admissionChallenge:id(82)}}));
    expect(await f.transport.recover((await f.transport.observe())!,admission.admissionChallenge)).toBeNull();
  });
  it('rejects foreign authenticated actor and stale observation after A-B-A',async()=>{
    const f=fixture();
    f.actor(id(22));
    expect(await f.transport.observe()).toBeNull();
    expect(f.rpc).not.toHaveBeenCalled();
    f.actor(scope.actorId);
    let deliver!:(v:ReturnType<typeof ok>)=>void;
    f.rpc.mockImplementationOnce(()=>new Promise(resolve=>{deliver=resolve;}));
    const pending=f.transport.observe();
    await vi.waitFor(()=>expect(f.rpc).toHaveBeenCalledTimes(1));
    f.transport.setScope({...scope,artistId:id(99)});
    f.transport.setScope(scope);
    deliver(ok(observed));
    expect(await pending).toBeNull();
    expect(f.transport.view()).toBeNull();
  });
  it('signout invalidates pending requests and disposal unsubscribes',async()=>{
    const f=fixture();
    let deliver!:(v:ReturnType<typeof ok>)=>void;
    f.rpc.mockImplementationOnce(()=>new Promise(resolve=>{deliver=resolve;}));
    const pending=f.transport.observe();
    await vi.waitFor(()=>expect(f.rpc).toHaveBeenCalledTimes(1));
    f.authChange();deliver(ok(observed));
    expect(await pending).toBeNull();
    f.transport.dispose();
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    f.transport.setScope(scope);
    expect(await f.transport.observe()).toBeNull();
  });
  it('refuses stale, suspended, offline and expired clock before prepare',async()=>{
    for(const mode of ['stale','suspended','offline','expired'] as const){
      const f=fixture();
      const a=mode==='expired'?{...admission,validUntil:1100}:admission;
      f.rpc.mockResolvedValueOnce(ok({...observed,currentAdmission:a}));
      const v=(await f.transport.observe())!;
      if(mode==='stale')f.advance(6000);
      if(mode==='suspended')f.suspend(6000);
      if(mode==='offline')f.offline();
      expect(await f.transport.prepare({...a,operationId:attempt.operationId},v.epoch)).toBeNull();
      expect(f.rpc).toHaveBeenCalledTimes(1);
    }
  });
  it('rejects a clock discontinuity while the RPC itself is pending',async()=>{
    const f=fixture();
    f.rpc.mockImplementationOnce(async()=>{f.suspend(10000);return ok(observed);});
    const v=(await f.transport.observe())!;
    expect(v.clockFresh).toBe(false);
    expect(await f.transport.prepare(attempt,v.epoch)).toBeNull();
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it('checks clock again after asynchronous session validation',async()=>{
    const f=fixture();
    f.rpc.mockResolvedValueOnce(ok(observed));
    const v=(await f.transport.observe())!;
    f.getSession.mockImplementationOnce(async()=>{f.advance(6000);return {data:{session:{user:{id:scope.actorId}}},error:null};});
    expect(await f.transport.prepare(attempt,v.epoch)).toBeNull();
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it('one prepared ticket allows one cancellation, never automatic retry after response loss',async()=>{
    const f=fixture();
    f.rpc.mockResolvedValueOnce(ok(observed)).mockResolvedValueOnce(ok({...attempt,outcome:'prepared'})).mockRejectedValueOnce(Error('lost reply'));
    const v=(await f.transport.observe())!;
    expect(await f.transport.cancel(attempt,v.epoch,{...attempt,outcome:'prepared'})).toBeNull();
    const prepared=(await f.transport.prepare(attempt,v.epoch))!;
    expect(prepared.outcome).toBe('prepared');
    expect(await f.transport.prepare(attempt,v.epoch)).toBeNull();
    expect(await f.transport.cancel(attempt,v.epoch,prepared)).toBeNull();
    expect(await f.transport.cancel(attempt,v.epoch,prepared)).toBeNull();
    expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','prepare','cancel']);
  });
  it('prepared ticket refuses suspension or disconnect, without reusing admission expiry',async()=>{
    for(const mode of ['suspended','offline','during session validation'] as const){
      const f=fixture();
      f.rpc.mockResolvedValueOnce(ok(observed)).mockResolvedValueOnce(ok({...attempt,outcome:'prepared'}));
      const v=(await f.transport.observe())!,prepared=(await f.transport.prepare(attempt,v.epoch))!;
      if(mode==='suspended')f.suspend(10000);
      if(mode==='offline')f.offline();
      if(mode==='during session validation')f.getSession.mockImplementationOnce(async()=>{f.suspend(10000);return {data:{session:{user:{id:scope.actorId}}},error:null};});
      expect(await f.transport.cancel(attempt,v.epoch,prepared)).toBeNull();
      expect(await f.transport.cancel(attempt,v.epoch,prepared)).toBeNull();
      expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','prepare']);
    }
  });
  it('rejects wrong receipt identity',async()=>{
    const f=fixture();
    f.rpc.mockResolvedValueOnce(ok(observed)).mockResolvedValueOnce(ok({...attempt,actorId:id(22),outcome:'prepared'}));
    const v=(await f.transport.observe())!;
    expect(await f.transport.prepare(attempt,v.epoch)).toBeNull();
    expect(await f.transport.cancel(attempt,v.epoch,{...attempt,outcome:'prepared'})).toBeNull();
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
  it('terminal reconciliation requires separate exact readback, ordinary clear is not proof',async()=>{
    for(const matched of [false,true]){
      const f=fixture(),receipt={...attempt,outcome:'safe_to_confirm_again',currentRevision:rev,refreshId:id(99)};
      f.rpc.mockResolvedValueOnce(ok({...observed,recovery:'pending',originalAttempt:attempt,currentAdmission:undefined,canRecover:true})).mockResolvedValueOnce(ok(receipt)).mockResolvedValueOnce(ok({...observed,currentAdmission:undefined,...(matched?{settlement:{...receipt,refreshId:undefined}}:{})}));
      const v=(await f.transport.observe())!;
      const result=await f.transport.reconcile(attempt,v,id(99));
      expect(Boolean(result)).toBe(matched);
      expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','reconcile','observe']);
    }
  });
  it('restores only own binding with independent matching original identity',async()=>{
    const f=fixture(),pending={...observed,recovery:'pending',originalAttempt:attempt,currentAdmission:undefined};
    f.rpc.mockResolvedValueOnce(ok(pending)).mockResolvedValueOnce(ok({outcome:'pending',challenge:id(82),currentRevision:rev,originalAttempt:attempt})).mockResolvedValueOnce(ok(pending));
    const result=await f.transport.recover((await f.transport.observe())!,id(82));
    expect(result?.outcome).toBe('pending');
    expect(f.rpc.mock.calls.map(([,args])=>args?.p_action)).toEqual(['observe','recover','observe']);
  });
  it('clock estimate is conservative and rejects discontinuity',()=>{
    const s={serverNow:1000,startedMono:100,startedWall:4900,endedMono:200,endedWall:5000};
    expect(checkinClock(s,{mono:()=>250,wall:()=>5050,online:()=>true})).toEqual({serverNow:1400,clockFresh:true});
    expect(checkinClock(s,{mono:()=>250,wall:()=>9000,online:()=>true}).clockFresh).toBe(false);
    expect(checkinClock({...s,startedWall:1000},{mono:()=>250,wall:()=>5050,online:()=>true}).clockFresh).toBe(false);
  });
});


describe('narrow exact-session discovery',()=>{
 it('accepts exact authenticated projection and never sends selected job',async()=>{
  const f=fixture();
  f.rpc.mockResolvedValueOnce(ok({...scope,outcome:'discovered',scheduledAt:'2026-12-12T10:00:00Z',channel:'unresolved',state:'scheduled'}));
  expect(await discoverScheduledCheckin(f.client,scope,()=>true)).toMatchObject({outcome:'discovered',jobId:scope.jobId,channel:'unresolved'});
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('manage_scheduled_checkin_cancellation',{p_artist:scope.artistId,p_session:scope.sessionId,p_job:null,p_action:'discover'});
 });
 it('rejects foreign scope, claimed delivery channel, missing authorization and late response',async()=>{
  for(const patch of [{artistId:id(99)},{actorId:id(22)},{channel:'whatsapp'},{scheduledAt:'bad'}]){
   const f=fixture();f.rpc.mockResolvedValueOnce(ok({...scope,outcome:'discovered',scheduledAt:'2026-12-12T10:00:00Z',channel:'unresolved',state:'scheduled',...patch}));
   expect(await discoverScheduledCheckin(f.client,scope,()=>true)).toEqual({outcome:'unavailable'});
  }
  const f=fixture();f.actor(id(22));
  expect(await discoverScheduledCheckin(f.client,scope,()=>true)).toEqual({outcome:'unavailable'});expect(f.rpc).not.toHaveBeenCalled();
  let current=true;f.actor(scope.actorId);f.rpc.mockImplementationOnce(async()=>{current=false;return ok({...scope,outcome:'none'});});
  expect(await discoverScheduledCheckin(f.client,scope,()=>current)).toEqual({outcome:'unavailable'});
 });
});


describe('bounded due checkin read',()=>{
 const item={sessionId:scope.sessionId,jobId:scope.jobId,scheduledAt:'2026-12-12T10:00:00Z',state:'scheduled',channel:'unresolved'};
 it('reads exact artist with no chosen session and preserves the truncation signal',async()=>{
  const f=fixture();f.rpc.mockResolvedValueOnce(ok({outcome:'due',actorId:scope.actorId,artistId:scope.artistId,items:[item],hasMore:true}));
  expect(await discoverDueScheduledCheckins(f.client,scope.actorId,scope.artistId,()=>true)).toMatchObject({outcome:'due',hasMore:true,items:[{...item,actorId:scope.actorId,artistId:scope.artistId}]});
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('manage_scheduled_checkin_cancellation',{p_artist:scope.artistId,p_session:null,p_job:null,p_action:'discover_due'});
 });
 it('refuses wrong artist, duplicate session, or a malformed/oversized list',async()=>{
  for(const patch of [{artistId:id(99)},{items:[item,item]},{items:[{...item,channel:'email'}]},{items:Array.from({length:21},(_,i)=>({...item,sessionId:id(100+i),jobId:id(200+i)}))}]){
   const f=fixture();f.rpc.mockResolvedValueOnce(ok({outcome:'due',actorId:scope.actorId,artistId:scope.artistId,items:[item],hasMore:false,...patch}));
   expect(await discoverDueScheduledCheckins(f.client,scope.actorId,scope.artistId,()=>true)).toEqual({outcome:'unavailable'});
  }
 });
});
