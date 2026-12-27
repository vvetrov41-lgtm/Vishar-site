// Candidate only, not mounted by MarketingContent and not a new route.
// Parent supplies a single explicitly admitted property paired with its actual artist.
// The existing CRM client (authenticated RPC) is injected; no credentials stored here.
import { useEffect,useRef,useState } from 'react';
import { CLASSES,METRICS,appendGeoPage,readGeoPage,scopeKey } from '../lib/geo-read-client-candidate';
import type { GeoPage,GeoRpc,GeoScope } from '../lib/geo-read-client-candidate';

type State={key:string;rpc:GeoRpc;status:'loading'|'ready'|'unavailable'|'restart_required';page?:GeoPage};
const classes={branded:['Брендовые','Branded'],ambiguous:['Неоднозначные','Ambiguous'],generic:['Общие','Generic']} as const;
const metrics={retrieval_source:['Свой источник в выдаче','Own retrieval source'],our_address:['Свой адрес','Own address'],name_in_result_titles:['Название в заголовках результатов','Name in result titles']} as const;
export function GeoReadPanelCandidate({scope,rpc,sessionEpoch,label}: {scope:GeoScope;rpc:GeoRpc;sessionEpoch:string;label:(ru:string,en:string)=>string}){
  // sessionEpoch is a non-secret UI auth-instance identifier, never a token.
  const key=JSON.stringify([sessionEpoch,scopeKey(scope)]);
  const [state,setState]=useState<State>({key,rpc,status:'loading'});
  const [epoch,setEpoch]=useState(0);
  const sequence=useRef(0);
  const busy=useRef(false);
  useEffect(()=>{
    const request=++sequence.current;busy.current=true;
    setState({key,rpc,status:'loading'});
    void readGeoPage(rpc,scope).then(page=>{
      if(sequence.current===request)setState({key,rpc,status:'ready',page});
    },()=>{
      if(sequence.current===request)setState({key,rpc,status:'unavailable'});
    }).finally(()=>{if(sequence.current===request)busy.current=false;});
    return ()=>{sequence.current++;busy.current=false;};
  },[key,rpc,epoch]);
  const visible:State=state.key===key&&state.rpc===rpc?state:{key,rpc,status:'loading' as const};
  const loadMore=()=>{
    if(busy.current||visible.status!=='ready'||!visible.page?.next)return;
    const prior=visible.page,request=++sequence.current;
    busy.current=true;setState({key,rpc,status:'loading',page:prior});
    void readGeoPage(rpc,scope,prior.next).then(next=>{
      if(sequence.current!==request)return;
      const merged=appendGeoPage(prior,next);
      setState(merged.status==='ready'?{key,rpc,status:'ready',page:merged.page}:{key,rpc,status:'restart_required'});
    }).catch(()=>{
      if(sequence.current===request)setState({key,rpc,status:'unavailable'});
    }).finally(()=>{if(sequence.current===request)busy.current=false;});
  };
  return <section aria-label={label("Замеры GEO","GEO search measurements")}>
    <h2>{label("Замеры GEO","GEO search measurements")}</h2>
    <p>{scope.project} · {scope.domains.join(', ')} · {scope.since} {label('по','to')} {scope.until} {label('(UTC)','(UTC)')}</p>
    <p>{label("Только результаты поиска Claude WebSearch. Это не позиции Google, ответы ИИ или доля конкурентов. Каждый замер показан отдельно, без суммирования.","Claude WebSearch retrieval only. Not Google ranking, AI answers, or competitor share. Counts are separate by measured run; no totals across runs.")}</p>
    {visible.status==='loading'&&<p role="status">{label("Загрузка замеров…","Loading measurements…")}</p>}
    {visible.status==='unavailable'&&<p role="status">{label("Замеры недоступны. Данные не определены.","Measurements unavailable. No data has been inferred.")}</p>}
    {visible.status==='restart_required'&&<p role="status">{label("Замеры изменились при загрузке страниц. Прежние результаты сброшены; обновите список.","Measurements changed while paging. Earlier results were discarded; reload to start again.")}</p>}
    {(visible.status==='unavailable'||visible.status==='restart_required')&&<button type="button" onClick={()=>setEpoch(v=>v+1)}>{label("Обновить замеры","Reload measurements")}</button>}
    {visible.status==='ready'&&visible.page?.rows.length===0&&<p>{label("Нет сохранённых замеров за период. Это не означает нулевую видимость.","No saved measurements in this period. This is not zero visibility.")}</p>}
    {visible.page?.rows.map(row=><article key={row.runId}>
      <h3>{row.observed} {label('· версия','· revision')} {row.revision}</h3>
      <p>{label('Неделя','Week')} {row.start} {label('по','to')} {row.end}; {row.region} · {row.locale} · {row.mode}</p>
      <p>{row.coverage.status==='complete'?label('Полный','Complete'):label('Частичный','Partial')}: {row.coverage.answered} {label('ответов из','answered of')} {row.coverage.listed} {label('в списке;','listed;')} {row.coverage.attempted} {label('попыток.','attempted.')}</p>
      {CLASSES.map(name=><section key={name} aria-label={label(classes[name][0],classes[name][1])}>
        <h4>{label(classes[name][0],classes[name][1])}: {row.classes[name].answered}/{row.classes[name].asked} {label('ответов','answered')}</h4>
        <dl>{METRICS.map(metric=>{const count=row.classes[name].results[metric];return <div key={metric}>
          <dt>{label(metrics[metric][0],metrics[metric][1])}</dt><dd>{count.yes===null?label('Неизвестно (не измерено)','Unknown (not measured)'):String(count.yes)+' '+label('из','of')+' '+count.of}</dd>
        </div>;})}</dl>
      </section>)}
    </article>)}
    {visible.page?.next&&<button type="button" disabled={visible.status!=='ready'} onClick={loadMore}>{label("Загрузить ещё","Load more")}</button>}
  </section>;
}
