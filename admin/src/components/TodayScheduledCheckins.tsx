import {useLayoutEffect,useState} from 'react';
import type {Language} from '../lib/i18n';
import {formatDateTime} from '../lib/format';
import type {CheckinDueReader,CheckinDueResult} from '../lib/scheduled-checkin-cancellation';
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
 const [results,setResults]=useState<Map<string,CheckinDueResult>>(new Map());
 const [expanded,setExpanded]=useState<string|null>(null);
 const [nonce,setNonce]=useState(0);
 const [cancelled,setCancelled]=useState<Set<string>>(new Set());
 useLayoutEffect(()=>{
  let active=true;setResults(new Map());setExpanded(null);setCancelled(new Set());
  for(const artist of artists){
   void (async()=>{
    let result:CheckinDueResult;
    try{result=await reader(actorId,artist.id);}catch{result={outcome:'unavailable'};}
    if(active)setResults(previous=>new Map(previous).set(artist.id,result));
   })();
  }
  return ()=>{active=false;};
 },[actorId,scopeKey,reader,nonce]);
 const loading=artists.some(artist=>!results.has(artist.id));
 const settled=artists.flatMap(artist=>{const result=results.get(artist.id);return result?[result]:[];});
 const data={items:settled.flatMap(r=>r.outcome==='due'?r.items:[]).sort((a,b)=>Date.parse(a.scheduledAt)-Date.parse(b.scheduledAt)),
  partial:settled.some(r=>r.outcome==='unavailable'),hasMore:settled.some(r=>r.outcome==='due'&&r.hasMore)};
 if(!loading&&!data.items.length&&!data.partial)return null;
 return <Section title={ru?'Проверки самочувствия: ближайшие 24 часа':'Wellbeing checks: next 24 hours'}
  action={<button type="button" className="badge" onClick={()=>setNonce(n=>n+1)}>{ru?'Обновить':'Refresh'}</button>}>
  <p className="meta">{ru?'Включая просроченные сообщения.':'Includes overdue messages.'}</p>
  {loading?<p className="meta" role="status">{ru?'Загружаются статусы сообщений…':'Loading message statuses…'}</p>:null}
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
