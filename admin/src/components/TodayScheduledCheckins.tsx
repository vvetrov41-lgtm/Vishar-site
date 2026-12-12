import {useLayoutEffect,useState} from 'react';
import type {Language} from '../lib/i18n';
import {formatDateTime} from '../lib/format';
import type {CheckinDueItem,CheckinDueReader} from '../lib/scheduled-checkin-cancellation';
import type {CheckinHostFactory} from '../lib/scheduled-checkin-controller';
import {ManagedScheduledCheckin} from './ManagedScheduledCheckin';
import {Section} from './StateViews';

// Separate nonblocking lane. No shared Today cache, admission or auto-recovery.
type Props={actorId:string;artists:{id:string;display_name:string}[];reader:CheckinDueReader;factory:CheckinHostFactory;language:Language;clientNamesBySession:Map<string,string>};
export function TodayScheduledCheckins(props:Props){
 const scopeKey=JSON.stringify([props.actorId,...props.artists.map(a=>a.id).sort()]);
 return <DueLane key={scopeKey} {...props} scopeKey={scopeKey}/>;
}
function DueLane({actorId,artists,reader,factory,language,clientNamesBySession,scopeKey}:Props&{scopeKey:string}){
 const ru=language==='ru';
 const [data,setData]=useState<{items:CheckinDueItem[];partial:boolean;hasMore:boolean}|null>(null);
 const [expanded,setExpanded]=useState<string|null>(null);
 const [nonce,setNonce]=useState(0);
 const [cancelled,setCancelled]=useState<Set<string>>(new Set());
 useLayoutEffect(()=>{
  let active=true;setData(null);setExpanded(null);setCancelled(new Set());
  void Promise.all(artists.map(async artist=>{
   try{return await reader(actorId,artist.id);}catch{return {outcome:'unavailable'} as const;}
  })).then(results=>{
   if(!active)return;
   const items=results.flatMap(r=>r.outcome==='due'?r.items:[]).sort((a,b)=>Date.parse(a.scheduledAt)-Date.parse(b.scheduledAt));
   setData({items,partial:results.some(r=>r.outcome==='unavailable'),hasMore:results.some(r=>r.outcome==='due'&&r.hasMore)});
  });
  return ()=>{active=false;};
 },[actorId,scopeKey,reader,nonce]);
 if(!data||(!data.items.length&&!data.partial))return null;
 return <Section title={ru?'Проверки самочувствия: ближайшие 24 часа':'Wellbeing checks: next 24 hours'}
  action={<button type="button" className="badge" onClick={()=>setNonce(n=>n+1)}>{ru?'Обновить':'Refresh'}</button>}>
  <p className="meta">{ru?'Включая просроченные сообщения.':'Includes overdue messages.'}</p>
  {data.partial?<p className="meta" role="status">{ru?'Часть статусов недоступна':'Some message statuses are unavailable'}</p>:null}
  {data.hasMore?<p className="meta">{ru?'Показаны первые 20 сообщений на мастера.':'Showing the first 20 messages per artist.'}</p>:null}
  <div className="list">
   {data.items.map(item=>{
    const key=JSON.stringify([item.artistId,item.sessionId,item.jobId]),open=expanded===key,done=cancelled.has(key);
    const name=clientNamesBySession.get(item.sessionId)??(ru?'Запись':'Appointment');
    return <div className="stack" key={key}>
     <div className="title">{name}</div>
     <div className="meta">{artists.find(a=>a.id===item.artistId)?.display_name??''} · {formatDateTime(item.scheduledAt,language)} · {done?(ru?'Отменено':'Cancelled'):(ru?'Запланировано · канал не определён':'Scheduled · channel not resolved')}</div>
     {!done||open?<button type="button" aria-expanded={open} onClick={()=>setExpanded(open?null:key)}>{open?(ru?'Закрыть':'Close'):(ru?'Управлять сообщением':'Manage message')}</button>:null}
     {open?<ManagedScheduledCheckin scope={{actorId:item.actorId,artistId:item.artistId,sessionId:item.sessionId}} expectedJobId={item.jobId} factory={factory} language={language} onCancelled={()=>setCancelled(previous=>new Set([...previous,key]))}/>:null}
    </div>;
   })}
  </div>
 </Section>;
}
