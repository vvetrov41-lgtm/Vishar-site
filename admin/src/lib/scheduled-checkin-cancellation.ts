// Real RPC transport candidate, deliberately not mounted. The journal and
// explicit-confirmation controller must own prepare/cancel ordering. The
// server independently checks authenticated actor, eligibility and all locks.
import type { CrmClient } from './api';

export type CheckinScope = Readonly<{ actorId: string; artistId: string; sessionId: string; jobId: string }>;
export type CheckinAdmission = CheckinScope & Readonly<{ revision: string; generation: number; admissionChallenge: string; validUntil: number }>;
export type CheckinAttempt = CheckinAdmission & Readonly<{ operationId: string }>;
type TerminalOutcome = 'cancelled' | 'safe_to_confirm_again';
export type CheckinSettlement = CheckinAttempt & { outcome: TerminalOutcome; currentRevision: string };
type Clock = { mono: () => number; wall: () => number; online: () => boolean };
type ClockSample = { serverNow: number; startedMono: number; startedWall: number; endedMono: number; endedWall: number };
export type CheckinObservation = CheckinScope & Readonly<{
  epoch: number; currentRevision: string; currentGeneration: number; scheduledAt:string;
  recovery: 'clear' | 'pending' | 'unavailable'; canRecover: boolean;
  originalAttempt?: CheckinAttempt; currentAdmission?: CheckinAdmission; settlement?: CheckinSettlement;
  serverNow: number; clockFresh: boolean;
}>;
type Recovery =
  | { outcome: 'admitted'; admission: CheckinAdmission; observation: CheckinObservation }
  | { outcome: 'pending'; attempt: CheckinAttempt; observation: CheckinObservation };
type Context = { epoch: number; scope: CheckinScope };
const RPC = 'manage_scheduled_checkin_cancellation';
const fields = ['actorId','artistId','sessionId','jobId'] as const;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const revision = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const obj = (value: unknown): Record<string,unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : null;
const scopeMatches = (value: unknown, scope: CheckinScope): boolean => {
  const v=obj(value); return !!v && fields.every(key=>uuid(scope[key]) && v[key]===scope[key]);
};
const parseAdmission = (value: unknown, scope: CheckinScope): CheckinAdmission | null => {
  const v=obj(value);
  if(!v || !scopeMatches(v,scope) || !revision(v.revision) || !count(v.generation) || v.generation===0 || !uuid(v.admissionChallenge) || !count(v.validUntil)) return null;
  return Object.freeze({...scope,revision:v.revision,generation:v.generation,admissionChallenge:v.admissionChallenge,validUntil:v.validUntil});
};
const parseAttempt = (value: unknown, scope: CheckinScope): CheckinAttempt | null => {
  const v=obj(value),a=parseAdmission(value,scope);
  return a && v && uuid(v.operationId) ? Object.freeze({...a,operationId:v.operationId}) : null;
};
const sameAdmission = (a: CheckinAdmission, b: CheckinAdmission) => scopeMatches(a,b) && a.revision===b.revision && a.generation===b.generation && a.admissionChallenge===b.admissionChallenge && a.validUntil===b.validUntil;
const sameAttempt = (a: CheckinAttempt, b: CheckinAttempt) => sameAdmission(a,b) && a.operationId===b.operationId;
const attemptArgs = (a: CheckinAttempt) => ({p_generation:a.generation,p_challenge:a.admissionChallenge,p_revision:a.revision,p_attempt:a.operationId});

// Conservative upper-bound estimate; the server clock remains authority.
// Reject suspension/wall-clock discontinuity, slow requests and old samples.
export function checkinClock(sample: ClockSample, clock: Clock): {serverNow:number;clockFresh:boolean} {
  const age=clock.mono()-sample.endedMono, wallAge=clock.wall()-sample.endedWall, roundTrip=sample.endedMono-sample.startedMono;
  const wallRoundTrip=sample.endedWall-sample.startedWall;
  const serverNow=sample.serverNow+Math.ceil(Math.max(0,roundTrip)+Math.max(0,age)+250);
  const clockFresh=clock.online() && [age,wallAge,roundTrip,wallRoundTrip,serverNow].every(Number.isFinite) &&
    age>=0 && wallAge>=0 && age<=5000 && roundTrip>=0 && roundTrip<=2000 && Math.abs(age-wallAge)<=250 && wallRoundTrip>=0 && Math.abs(roundTrip-wallRoundTrip)<=250 && count(serverNow);
  return {serverNow:clockFresh?serverNow:0,clockFresh};
}

export function createScheduledCheckinCancellationTransport(client: Pick<CrmClient,'rpc'|'auth'>, clock: Clock={
  mono:()=>performance.now(),wall:()=>Date.now(),online:()=>navigator.onLine
}) {
  let active:CheckinScope|null=null,epoch=0,disposed=false;
  let current:CheckinObservation|null=null, sample:ClockSample|null=null;
  let prepareStarted=false, preparedTicket:CheckinAttempt|null=null;
  // Invalidate synchronously; eventual SessionProvider integration must also
  // call invalidate on sign-out intent, scope change, visibility loss/unmount.
  function advance() { epoch++;current=null;sample=null;prepareStarted=false;preparedTicket=null; }
  function invalidate() { advance();active=null; }
  const subscription=client.auth.onAuthStateChange((event,session)=>{
    if(event==='INITIAL_SESSION'&&active&&session?.user?.id===active.actorId)return;
    invalidate();
  }).data.subscription;
  function setScope(scope:CheckinScope|null) {
    invalidate();
    if(!disposed && scope && scopeMatches(scope,scope)) active=Object.freeze({...scope});
  }
  const capture=():Context|null=>active&&!disposed?{scope:active,epoch}:null;
  const isCurrent=(ctx:Context)=>!disposed && !!active && epoch===ctx.epoch && scopeMatches(ctx.scope,active);
  async function request(ctx:Context,action:string,args:Record<string,unknown>={},beforeSend=()=>true) {
    try {
      if(!isCurrent(ctx))return null;
      const {data,error}=await client.auth.getSession();
      if(error||data.session?.user?.id!==ctx.scope.actorId||!isCurrent(ctx)||!beforeSend())return null;
      const startedMono=clock.mono(),startedWall=clock.wall();
      const response=await client.rpc(RPC,{p_artist:ctx.scope.artistId,p_session:ctx.scope.sessionId,p_job:ctx.scope.jobId,p_action:action,...args});
      const endedMono=clock.mono(),endedWall=clock.wall();
      if(response.error||!isCurrent(ctx))return null;
      const body=obj(response.data);
      if(!body||body.outcome==='unavailable')return null;
      return {body,timing:{startedMono,startedWall,endedMono,endedWall}};
    } catch { return null; }
  }
  async function read(ctx:Context, attempt?:CheckinAttempt):Promise<CheckinObservation|null> {
    const exact=attempt?parseAttempt(attempt,ctx.scope):null;
    if(attempt&&!exact)return null;
    const response=await request(ctx,'observe',exact?attemptArgs(exact):{});
    const v=response?.body;
    if(!isCurrent(ctx)||!response||!v||v.outcome!=='observed'||!scopeMatches(v,ctx.scope)||!revision(v.currentRevision)||
      typeof v.scheduledAt!=='string'||!Number.isFinite(Date.parse(v.scheduledAt))||!count(v.currentGeneration)||!count(v.serverNow)||typeof v.canRecover!=='boolean'||
      (v.recovery!=='clear'&&v.recovery!=='pending'&&v.recovery!=='unavailable'))return null;
    const original=parseAttempt(v.originalAttempt,ctx.scope);
    const admission=parseAdmission(v.currentAdmission,ctx.scope);
    const settled=parseAttempt(v.settlement,ctx.scope), proof=obj(v.settlement);
    if((v.recovery==='pending')!==!!original || (v.originalAttempt!==undefined&&!original) ||
      (v.currentAdmission!==undefined&&!admission) || (admission&&(admission.revision!==v.currentRevision||admission.generation!==v.currentGeneration||!v.canRecover)) ||
      (v.settlement!==undefined&&(!settled||!exact||!sameAttempt(settled,exact)||!proof||proof.currentRevision!==v.currentRevision||
      (proof.outcome!=='cancelled'&&proof.outcome!=='safe_to_confirm_again'))))return null;
    const settlement:CheckinSettlement|undefined=settled&&proof&&(proof.outcome==='cancelled'||proof.outcome==='safe_to_confirm_again')?
      Object.freeze({...settled,outcome:proof.outcome,currentRevision:v.currentRevision}):undefined;
    sample={...response.timing,serverNow:v.serverNow};
    current=Object.freeze({...ctx.scope,epoch:ctx.epoch,currentRevision:v.currentRevision,currentGeneration:v.currentGeneration,scheduledAt:new Date(v.scheduledAt).toISOString(),
      recovery:v.recovery,canRecover:v.canRecover,...checkinClock(sample,clock),
      ...(original?{originalAttempt:original}:{}),...(admission?{currentAdmission:admission}:{}),...(settlement?{settlement}:{})});
    return current;
  }
  function view():CheckinObservation|null {
    if(!current||!sample||!active||disposed||current.epoch!==epoch)return null;
    return {...current,...checkinClock(sample,clock)};
  }
  async function observe(attempt?:CheckinAttempt) {
    // Every new user-visible read invalidates old in-flight confirmation,
    // even if the new revision happens to be byte-identical.
    if(!active||disposed)return null;
    advance();
    const ctx=capture();
    return ctx?read(ctx,attempt):null;
  }
  async function recover(observation:CheckinObservation,challenge:string):Promise<Recovery|null> {
    const ctx=capture(), before=view();
    if(!ctx||!before||observation.epoch!==ctx.epoch||!scopeMatches(observation,ctx.scope)||
      observation.currentRevision!==before.currentRevision||observation.currentGeneration!==before.currentGeneration||
      !before.canRecover||!uuid(challenge))return null;
    // No new user mutation may reuse this old read. Keep this internal context
    // for the recovery and independent readback only.
    advance();
    const recovering=capture();
    if(!recovering)return null;
    const r=await request(recovering,'recover',{p_generation:before.currentGeneration,p_challenge:challenge,p_revision:before.currentRevision});
    const v=r?.body;
    if(!isCurrent(recovering)||!v||v.challenge!==challenge)return null;
    const refreshed=await read(recovering);
    if(!refreshed||!isCurrent(recovering))return null;
    if(v.outcome==='pending') {
      const attempt=parseAttempt(v.originalAttempt,recovering.scope);
      return attempt&&refreshed.originalAttempt&&sameAttempt(attempt,refreshed.originalAttempt)&&v.currentRevision===refreshed.currentRevision?
        {outcome:'pending',attempt,observation:refreshed}:null;
    }
    const admission=parseAdmission(v,recovering.scope);
    return v.outcome==='admitted'&&admission&&refreshed.currentAdmission&&sameAdmission(admission,refreshed.currentAdmission)&&refreshed.clockFresh&&refreshed.serverNow<admission.validUntil?
      {outcome:'admitted',admission,observation:refreshed}:null;
  }
  // The eventual journal controller must call these only after a durable
  // exact reservation and explicit confirmation. Not exported via CRM UI.
  async function prepare(attempt:CheckinAttempt, expectedEpoch:number) {
    const ctx=capture(),before=view();
    if(!ctx||ctx.epoch!==expectedEpoch||!before?.currentAdmission||prepareStarted)return null;
    const exact=parseAttempt(attempt,ctx.scope);
    if(!exact||!sameAdmission(exact,before.currentAdmission)||!before.clockFresh||before.serverNow>=exact.validUntil)return null;
    prepareStarted=true;
    const r=await request(ctx,'prepare',attemptArgs(exact),()=>{
      const latest=view();return !!latest?.clockFresh&&latest.serverNow<exact.validUntil;
    });
    const received=parseAttempt(r?.body,ctx.scope);
    if(!isCurrent(ctx)||r?.body.outcome!=='prepared'||!received||!sameAttempt(received,exact))return null;
    preparedTicket=received;
    return {...received,outcome:'prepared' as const};
  }
  async function cancel(attempt:CheckinAttempt,expectedEpoch:number,prepared:CheckinAttempt&{outcome:'prepared'}) {
    const ctx=capture();
    if(!ctx||ctx.epoch!==expectedEpoch||!preparedTicket||prepared.outcome!=='prepared')return null;
    const exact=parseAttempt(attempt,ctx.scope);
    if(!exact||!sameAttempt(exact,prepared)||!sameAttempt(exact,preparedTicket))return null;
    preparedTicket=null; // no second send even if the first response is lost
    // A prepared ticket does not use admission expiry as reservation expiry.
    // However a stale/discontinuous host clock or offline state invalidates
    // this interactive send; preserve the durable attempt for recovery.
    if(!view()?.clockFresh)return null;
    const r=await request(ctx,'cancel',attemptArgs(exact),()=>view()?.clockFresh===true);
    const received=parseAttempt(r?.body,ctx.scope);
    return isCurrent(ctx)&&received&&sameAttempt(received,exact)&&(r?.body.outcome==='cancelled'||r?.body.outcome==='already_cancelled')?
      {...received,outcome:r.body.outcome}:null;
  }
  async function reconcile(attempt:CheckinAttempt,observation:CheckinObservation,refreshId:string) {
    const ctx=capture(),before=view();
    if(!ctx||!before||observation.epoch!==ctx.epoch||!scopeMatches(observation,ctx.scope)||
      observation.currentRevision!==before.currentRevision||!uuid(refreshId))return null;
    const exact=parseAttempt(attempt,ctx.scope);
    if(!exact)return null;
    const newer=before.currentAdmission;
    advance();
    const reconciling=capture();
    if(!reconciling)return null;
    const r=await request(reconciling,'reconcile',{...attemptArgs(exact),p_current_revision:before.currentRevision,
      p_refresh:refreshId,...(newer?{p_current_generation:newer.generation,p_current_challenge:newer.admissionChallenge}:{})});
    const receipt=r?.body;
    if(!isCurrent(reconciling)||!receipt||receipt.refreshId!==refreshId)return null;
    const refreshed=await read(reconciling,exact);
    if(!refreshed||!isCurrent(reconciling))return null;
    if(receipt.outcome==='retired_admission') {
      const retired=parseAttempt(receipt.retiredAttempt,ctx.scope),admission=parseAdmission(receipt.currentAdmission,ctx.scope);
      if(!retired||!sameAttempt(retired,exact)||!admission||!refreshed.currentAdmission||
        !sameAdmission(admission,refreshed.currentAdmission)||!refreshed.clockFresh||refreshed.serverNow>=admission.validUntil)return null;
      return {receipt:{outcome:'retired_admission' as const,retiredAttempt:retired,currentAdmission:admission,refreshId},observation:refreshed};
    }
    const settled=parseAttempt(receipt,ctx.scope);
    if(!settled||!sameAttempt(settled,exact)||!refreshed.settlement||!sameAttempt(settled,refreshed.settlement)||
      refreshed.settlement.outcome!==receipt.outcome||receipt.currentRevision!==refreshed.currentRevision)return null;
    return {receipt:{...refreshed.settlement,refreshId},observation:refreshed};
  }
  return Object.freeze({setScope,invalidate,observe,view,recover,prepare,cancel,reconcile,dispose(){disposed=true;invalidate();subscription.unsubscribe();}});
}


// Separate read-only discovery. Missing/ambiguous/denied is never permission
// to act; only a freshly confirmed controller can send a mutation.
export type CheckinSessionScope=Omit<CheckinScope,'jobId'>;
export type CheckinDiscovery={outcome:'none'}|{outcome:'unavailable'}|({outcome:'discovered';scheduledAt:string;channel:'unresolved';state:'scheduled'|'cancelled'|'unknown'}&CheckinScope);
export async function discoverScheduledCheckin(client:Pick<CrmClient,'rpc'|'auth'>,scope:CheckinSessionScope,isCurrent:()=>boolean):Promise<CheckinDiscovery>{
 const unavailable={outcome:'unavailable'} as const;
 try{
  if(!isCurrent()||!uuid(scope.actorId)||!uuid(scope.artistId)||!uuid(scope.sessionId))return unavailable;
  const session=await client.auth.getSession();
  if(session.error||session.data.session?.user?.id!==scope.actorId||!isCurrent())return unavailable;
  const r=await client.rpc(RPC,{p_artist:scope.artistId,p_session:scope.sessionId,p_job:null,p_action:'discover'});
  const v=obj(r.data);
  if(r.error||!isCurrent()||!v||v.actorId!==scope.actorId||v.artistId!==scope.artistId||v.sessionId!==scope.sessionId)return unavailable;
  if(v.outcome==='none')return {outcome:'none'};
  if(v.outcome!=='discovered'||!uuid(v.jobId)||typeof v.scheduledAt!=='string'||!Number.isFinite(Date.parse(v.scheduledAt))||
    v.channel!=='unresolved'||(v.state!=='scheduled'&&v.state!=='cancelled'&&v.state!=='unknown'))return unavailable;
  return {...scope,jobId:v.jobId,outcome:'discovered',scheduledAt:v.scheduledAt,channel:v.channel,state:v.state};
 }catch{return unavailable;}
}

export type CheckinDueItem=Extract<CheckinDiscovery,{outcome:'discovered'}>;
export type CheckinDueResult={outcome:'due';items:CheckinDueItem[];hasMore:boolean}|{outcome:'unavailable'};
export type CheckinDueReader=(actorId:string,artistId:string)=>Promise<CheckinDueResult>;
export async function discoverDueScheduledCheckins(client:Pick<CrmClient,'rpc'|'auth'>,actorId:string,artistId:string,isCurrent:()=>boolean):Promise<CheckinDueResult>{
 const unavailable={outcome:'unavailable'} as const;
 try{
  if(!uuid(actorId)||!uuid(artistId)||!isCurrent())return unavailable;
  const session=await client.auth.getSession();
  if(session.error||session.data.session?.user?.id!==actorId||!isCurrent())return unavailable;
  const r=await client.rpc(RPC,{p_artist:artistId,p_session:null,p_job:null,p_action:'discover_due'});
  const v=obj(r.data);
  if(r.error||!isCurrent()||!v||v.outcome!=='due'||v.actorId!==actorId||v.artistId!==artistId||
    !Array.isArray(v.items)||v.items.length>20||typeof v.hasMore!=='boolean')return unavailable;
  const items:CheckinDueItem[]=[],seen=new Set<string>();
  for(const item of v.items){
   const q=obj(item);
   if(!q||!uuid(q.sessionId)||!uuid(q.jobId)||seen.has(q.sessionId)||typeof q.scheduledAt!=='string'||
      !Number.isFinite(Date.parse(q.scheduledAt))||q.state!=='scheduled'||q.channel!=='unresolved')return unavailable;
   seen.add(q.sessionId);
   items.push({outcome:'discovered',actorId,artistId,sessionId:q.sessionId,jobId:q.jobId,scheduledAt:q.scheduledAt,state:'scheduled',channel:'unresolved'});
  }
  return {outcome:'due',items,hasMore:v.hasMore};
 }catch{return unavailable;}
}
