import { useEffect, useState } from 'react';
import { InboundReviewSummary } from './InboundReviewSummary';
import { inboxView, type InboundChannel } from '../lib/muse-inbound-view.mjs';
import type { Language } from '../lib/i18n';

type Props = {artistId:string;operatorId:string;language:Language;read:(artistId:string)=>Promise<unknown>};
const keyOf = (operatorId:string,artistId:string)=>operatorId+'|'+artistId;

// Additive read-only panel, enabled only by an explicit build flag.
// No cache, no writes, and no stale response may cross an artist/operator switch.
export function InboundReviewPanel({artistId,operatorId,language,read}:Props) {
  const [attempt,setAttempt]=useState(0);
  const [result,setResult]=useState<{key:string;value:unknown;failed:boolean}|null>(null);
  const key=keyOf(operatorId,artistId);
  useEffect(()=>{
    let cancelled=false;
    setResult(null);
    void Promise.resolve().then(()=>read(artistId)).then(value=>{
      if(!cancelled)setResult({key,value,failed:false});
    }).catch(()=>{
      if(!cancelled)setResult({key,value:null,failed:true});
    });
    return ()=>{cancelled=true;};
  },[artistId,key,read,attempt]);
  const current=result?.key===key?result:null;
  if(!current)return <p role="status" className="meta msg-notice">{language==='ru'?'Загрузка очереди входящих…':'Loading inbound review…'}</p>;
  return <div className="msg-notice">
    <InboundReviewSummary snapshot={current.value} artistId={artistId} language={language}/>
    <button type="button" className="link-button" onClick={()=>setAttempt(n=>n+1)}>
      {language==='ru'?(current.failed?'Повторить':'Обновить'):(current.failed?'Retry':'Refresh')}
    </button>
  </div>;
}

type PageProps = {artistId:string;operatorId:string;language:Language;
  readPage:(artistId:string,channel:InboundChannel,after:string|null)=>Promise<unknown>};
const pageChannels:InboundChannel[]=['gmail','whatsapp','instagram'];
const cursorPattern=/^[0-9a-f]{64}$/;

// Read-only live traversal, not a complete provider inventory or an actionable queue.
// Inbox mounts this only behind the existing default-off build flag. The
// migration and exact-head installed RPC checks remain release prerequisites.
export function PagedInboundReviewPanel(props:PageProps) {
  return <InboundReviewPages key={keyOf(props.operatorId,props.artistId)} {...props}/>;
}
function InboundReviewPages({artistId,language,readPage}:PageProps) {
  const [nav,setNav]=useState<{channel:InboundChannel;trail:(string|null)[];attempt:number}>(
    {channel:'gmail',trail:[null],attempt:0});
  const after=nav.trail[nav.trail.length-1]??null;
  const queryKey=JSON.stringify([nav.channel,after,nav.attempt]);
  const [result,setResult]=useState<{key:string;value:unknown;next:string|null;failed:boolean}|null>(null);
  const ru=language==='ru';
  useEffect(()=>{
    let cancelled=false;
    setResult(null);
    void Promise.resolve().then(()=>readPage(artistId,nav.channel,after)).then(value=>{
      if(cancelled)return;
      const view=inboxView(value,artistId);
      const raw=value as {channel?:unknown;next_cursor?:unknown;complete?:unknown}|null;
      if(view.state==='unavailable'||!raw||raw.channel!==nav.channel||raw.complete!==false||
        view.rows.length>66||view.rows.some(row=>row.channel!==nav.channel||!cursorPattern.test(row.id)||
          (after!==null&&row.id<=after))||
        view.rows.some((row,i)=>i>0&&row.id<=view.rows[i-1].id))throw new Error('invalid review page');
      const next=raw.next_cursor;
      if(next!==null&&(typeof next!=='string'||!cursorPattern.test(next)||view.rows.length!==66||
        next!==view.rows[view.rows.length-1]?.id||next===after))throw new Error('invalid continuation');
      setResult({key:queryKey,value,next:next as string|null,failed:false});
    }).catch(()=>{if(!cancelled)setResult({key:queryKey,value:null,next:null,failed:true});});
    return ()=>{cancelled=true;};
  },[artistId,nav.channel,after,queryKey,readPage]);
  const current=result?.key===queryKey?result:null;
  const changeChannel=(channel:InboundChannel)=>setNav(n=>({channel,trail:[null],attempt:n.attempt+1}));
  const refresh=()=>setNav(n=>({...n,trail:[null],attempt:n.attempt+1}));
  const retry=()=>setNav(n=>({...n,attempt:n.attempt+1}));
  return <div className="msg-notice" role="region" aria-label={ru?'Страницы входящих для проверки':'Inbound review pages'}>
    <label>{ru?'Канал':'Channel'} <select value={nav.channel} onChange={e=>{
      const channel=e.target.value as InboundChannel;
      if(pageChannels.includes(channel))changeChannel(channel);
    }}>
      <option value="gmail">Gmail</option><option value="whatsapp">WhatsApp</option><option value="instagram">Instagram</option>
    </select></label>
    <p className="meta">{ru?'Страница':'Page'} {nav.trail.length}. {ru?'Данные могут измениться; обновление начинает просмотр заново.':'Live data may change; refresh starts from the first page.'}</p>
    {current?<InboundReviewSummary snapshot={current.value} artistId={artistId} language={language}/>:
      <p role="status" className="meta">{ru?'Загрузка очереди входящих…':'Loading inbound review…'}</p>}
    <button type="button" className="link-button" disabled={nav.trail.length<2||!current}
      onClick={()=>setNav(n=>({...n,trail:n.trail.slice(0,-1),attempt:n.attempt+1}))}>{ru?'Назад':'Previous'}</button>
    <button type="button" className="link-button" disabled={!current?.next||current.failed}
      onClick={()=>{const next=current?.next;if(next)setNav(n=>({...n,trail:[...n.trail,next],attempt:n.attempt+1}));}}>{ru?'Далее':'Next'}</button>
    {current?.failed&&<button type="button" className="link-button" onClick={retry}>{ru?'Повторить':'Retry'}</button>}
    <button type="button" className="link-button" onClick={refresh}>{ru?'Обновить':'Refresh'}</button>
  </div>;
}
