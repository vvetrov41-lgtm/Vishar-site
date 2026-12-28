import {useLayoutEffect,useRef,useState} from 'react';
import {formatDateTime} from '../lib/format';
import type {Language} from '../lib/i18n';
import type {CheckinHostFactory,CheckinControllerState} from '../lib/scheduled-checkin-controller';
import type {CheckinDiscovery,CheckinSessionScope} from '../lib/scheduled-checkin-cancellation';

// The controller, not a presentational callback, owns the admission,
// reservation, confirmation identity, and recovery journal.
type ManagedProps={scope:CheckinSessionScope;factory:CheckinHostFactory;language:Language;expectedJobId?:string;onCancelled?:()=>void};
export function ManagedScheduledCheckin(props:ManagedProps){
 const {scope,expectedJobId}=props;
 return <ManagedCard key={JSON.stringify([scope.actorId,scope.artistId,scope.sessionId,expectedJobId])} {...props}/>;
}
function ManagedCard({scope,factory,language,expectedJobId,onCancelled}:ManagedProps){
 const ru=language==='ru';
 const [found,setFound]=useState<CheckinDiscovery|null>(null);
 const [result,setResult]=useState<CheckinControllerState|null>(null);
 const [busy,setBusy]=useState(false);
 const [nonce,setNonce]=useState(0);
 const host=useRef<ReturnType<CheckinHostFactory>>(null);
 const epoch=useRef(0);
 const running=useRef(false);
 useLayoutEffect(()=>{
  let active=true;
  epoch.current++;running.current=false;setFound(null);setResult(null);setBusy(false);
  const current=factory(scope,()=>{
   if(!active)return;
   epoch.current++;host.current=null;running.current=false;setBusy(false);
   setFound({outcome:'unavailable'});setResult(null);
  });
  host.current=current;
  if(!current)setFound({outcome:'unavailable'});
  else void current.discover().then(value=>{
   if(!active||host.current!==current)return;
   if(expectedJobId&&value.outcome==='discovered'&&value.jobId!==expectedJobId){
    current.dispose();host.current=null;setFound({outcome:'unavailable'});return;
   }
   setFound(value);
   if(value.outcome==='discovered'&&value.state==='cancelled')onCancelled?.();
  }).catch(()=>{if(active&&host.current===current)setFound({outcome:'unavailable'});});
  return ()=>{active=false;epoch.current++;running.current=false;host.current=null;current?.dispose();};
 },[factory,scope.actorId,scope.artistId,scope.sessionId,expectedJobId,nonce]); // exact immutable scope
 async function run(action:'recover'|'confirm'){
  const current=host.current;
  if(!current||running.current||found?.outcome!=='discovered')return;
  if(action==='confirm'&&result?.state!=='ready')return;
  running.current=true;setBusy(true);
  const generation=epoch.current;
  try{
   const next=action==='confirm'&&result?.state==='ready'?await current.confirm(result):await current.recover();
   if(generation===epoch.current&&host.current===current){setResult(next);if(next.state==='cancelled')onCancelled?.();}
  }catch{if(generation===epoch.current&&host.current===current)setResult({state:'unavailable'});}
  finally{if(generation===epoch.current){running.current=false;setBusy(false);}}
 }
 if(!found||found.outcome==='none')return null;
 return <section className="notice" aria-label={ru?'Автоматическая проверка самочувствия':'Automatic wellbeing check'}>
  <strong>{ru?'Проверка самочувствия':'Wellbeing check'}</strong>
  {found.outcome==='unavailable'?<>
    <p role="status">{ru?'Статус недоступен':'Status unavailable'}</p>
    <button type="button" onClick={()=>setNonce(n=>n+1)}>{ru?'Проверить статус':'Refresh message status'}</button>
  </>:<>
    <p className="meta">{formatDateTime(result?.state==='ready'?result.scheduledAt:found.scheduledAt,language)} · {ru?'Канал ещё не определён':'Channel not resolved'}</p>
    <p role="status">{busy?(ru?'Проверка…':'Checking…'):result?.state==='cancelled'||found.state==='cancelled'?(ru?'Отменено':'Cancelled'):
      result?.state==='pending'||result?.state==='unavailable'||found.state==='unknown'?(ru?'Отмена не подтверждена':'Cancellation not confirmed'):
      ru?'Запланировано':'Scheduled'}</p>
    {result?.state==='ready'?<div className="stack">
     <p>{ru?'Отменить только это сообщение? Запись и остальные сообщения сохранятся.':'Cancel only this message? The appointment and other messages will stay unchanged.'}</p>
     <div className="actions">
      <button type="button" className="danger" disabled={busy} onClick={()=>void run('confirm')}>{ru?'Подтвердить отмену сообщения':'Confirm message cancellation'}</button>
      <button type="button" disabled={busy} onClick={()=>{setResult(null);setNonce(n=>n+1);}}>{ru?'Оставить сообщение':'Keep message'}</button>
     </div>
    </div>:result?.state==='cancelled'||found.state==='cancelled'?null:
     <button type="button" disabled={busy} onClick={()=>void run('recover')}>
      {result||found.state==='unknown'?(ru?'Проверить статус сообщения':'Refresh message status'):(ru?'Отменить сообщение':'Cancel message')}
     </button>}
  </>}
 </section>;
}
