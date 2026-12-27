// Candidate only, not mounted by MarketingContent and not a new route.
// Parent supplies a single explicitly admitted property paired with its actual artist.
// The existing CRM client (authenticated RPC) is injected; no credentials stored here.
import { useEffect,useRef,useState } from 'react';
import { CLASSES,METRICS,appendGeoPage,readGeoPage,scopeKey } from './geo-read-client-candidate';
import type { GeoPage,GeoRpc,GeoScope } from './geo-read-client-candidate';

type State={key:string;rpc:GeoRpc;status:'loading'|'ready'|'unavailable'|'restart_required';page?:GeoPage};
const classes={branded:'Branded',ambiguous:'Ambiguous',generic:'Generic'};
const metrics={retrieval_source:'Own retrieval source',our_address:'Own address',name_in_result_titles:'Name in result titles'};
export function GeoReadPanelCandidate({scope,rpc,sessionEpoch}: {scope:GeoScope;rpc:GeoRpc;sessionEpoch:string}){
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
  return <section aria-label="GEO search measurements">
    <h2>GEO search measurements</h2>
    <p>{scope.project} · {scope.domains.join(', ')} · {scope.since} to {scope.until} (UTC)</p>
    <p>Claude WebSearch retrieval only. Not Google ranking, AI answers, or competitor share. Counts are separate by measured run; no totals across runs.</p>
    {visible.status==='loading'&&<p role="status">Loading measurements…</p>}
    {visible.status==='unavailable'&&<p role="status">Measurements unavailable. No data has been inferred.</p>}
    {visible.status==='restart_required'&&<p role="status">Measurements changed while paging. Earlier results were discarded; reload to start again.</p>}
    {(visible.status==='unavailable'||visible.status==='restart_required')&&<button type="button" onClick={()=>setEpoch(v=>v+1)}>Reload measurements</button>}
    {visible.status==='ready'&&visible.page?.rows.length===0&&<p>No saved measurements in this period. This is not zero visibility.</p>}
    {visible.page?.rows.map(row=><article key={row.runId}>
      <h3>{row.observed} · revision {row.revision}</h3>
      <p>Week {row.start} to {row.end}; {row.region} · {row.locale} · {row.mode}</p>
      <p>{row.coverage.status==='complete'?'Complete':'Partial'}: {row.coverage.answered} answered of {row.coverage.listed} listed; {row.coverage.attempted} attempted.</p>
      {CLASSES.map(name=><section key={name} aria-label={classes[name]}>
        <h4>{classes[name]}: {row.classes[name].answered}/{row.classes[name].asked} answered</h4>
        <dl>{METRICS.map(metric=>{const count=row.classes[name].results[metric];return <div key={metric}>
          <dt>{metrics[metric]}</dt><dd>{count.yes===null?'Unknown (not measured)':String(count.yes)+' of '+count.of}</dd>
        </div>;})}</dl>
      </section>)}
    </article>)}
    {visible.page?.next&&<button type="button" disabled={visible.status!=='ready'} onClick={loadMore}>Load more</button>}
  </section>;
}
