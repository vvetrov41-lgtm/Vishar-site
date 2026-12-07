import { useEffect, useState } from 'react';
import { InboundReviewSummary } from './InboundReviewSummary';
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
