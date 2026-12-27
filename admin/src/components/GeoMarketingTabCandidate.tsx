import { useEffect,useMemo,useRef,useState } from 'react';
import { useSession } from '../lib/session';
import { readGeoProperties } from '../lib/geo-read-client-candidate';
import type { GeoProperty,GeoRpc } from '../lib/geo-read-client-candidate';
import { GeoReadPanelCandidate } from './GeoReadPanelCandidate';

// Import remains separately disabled until its protected registry/backend release.
const GEO_IMPORT_ENABLED = import.meta.env.VITE_CRM_SURFACE === 'internal' && import.meta.env.VITE_MARKETING_GEO_IMPORT_ENABLED === 'true';
type Label=(ru:string,en:string)=>string;
function priorWeek(){
  const now=new Date();const monday=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-(now.getUTCDay()+6)%7-7));
  const sunday=new Date(monday.getTime()+6*86400000);
  return [monday.toISOString().slice(0,10),sunday.toISOString().slice(0,10)];
}
export function GeoMarketingTabCandidate({artistId,label}:{artistId:string|null;label:Label}){
  const {state,profile,api}=useSession();
  const actor=state==='active'?profile?.id:null;
  if(!artistId||!actor||!api)return <p>{label('Выберите конкретного мастера.','Select one artist.')}</p>;
  return <GeoArtistTab key={JSON.stringify([actor,artistId])} artistId={artistId} actor={actor} owner={profile?.role==='owner'} api={api} label={label}/>;
}
type Api=NonNullable<ReturnType<typeof useSession>['api']>;
function GeoArtistTab({artistId,actor,owner,api,label}:{artistId:string;actor:string;owner:boolean;api:Api;label:Label}){
  const [rows,setRows]=useState<GeoProperty[]>([]);
  const [status,setStatus]=useState<'loading'|'ready'|'unknown'>('loading');
  const [loadedApi,setLoadedApi]=useState<Api|null>(null);
  const [property,setProperty]=useState('');
  const [[since,until],setWeek]=useState(priorWeek);
  useEffect(()=>{
    let valid=true;setRows([]);setStatus('loading');setProperty('');setLoadedApi(null);
    void api.listGeoProperties(artistId).then(({data,error})=>{
      if(!valid)return;
      if(error)throw Error('registry_unavailable');
      const verified=readGeoProperties(data,artistId);
      setRows(verified);setLoadedApi(api);setStatus('ready');
    }).catch(()=>{if(valid){setRows([]);setStatus('unknown');setLoadedApi(api);}});
    return()=>{valid=false;};
  },[api,artistId]);
  const rpc=useMemo<GeoRpc>(()=>(_name,args)=>api.readGeoMeasurements(args),[api]);
  const selected=loadedApi===api&&status==='ready'?rows.find(r=>r.property===property):undefined;
  return <section aria-label={label('GEO','GEO')}>
    <h2>{label('GEO','GEO')}</h2>
    {loadedApi!==api||status==='loading'?<p role="status">{label('Загрузка проектов…','Loading properties…')}</p>
      :status==='unknown'?<p role="status">{label('Реестр недоступен. Данные неизвестны.','Property registry unavailable. Data unknown.')}</p>
      :rows.length===0?<p>{label('Нет допущенных GEO-проектов.','No admitted GEO properties.')}</p>:<>
      <label>{label('Проект','Property')}<select value={property} onChange={e=>setProperty(e.target.value)}>
        <option value="">{label('Выберите проект','Select property')}</option>
        {rows.map(r=><option key={r.property} value={r.property}>{r.project} · {r.domains.join(', ')}</option>)}
      </select></label>
      <label>{label('Неделя (понедельник, UTC)','Week (Monday, UTC)')}<input type="date" value={since} onChange={e=>{
        const date=new Date(e.target.value);if(!Number.isFinite(date.getTime())||date.getUTCDay()!==1)return;
        const end=new Date(date.getTime()+6*86400000).toISOString().slice(0,10);
        if(end>=new Date().toISOString().slice(0,10))return;setWeek([e.target.value,end]);
      }}/></label>
      {selected&&<GeoSelected key={JSON.stringify([selected.property,since,until,actor])} selected={selected} since={since} until={until} actor={actor} owner={owner} api={api} rpc={rpc} label={label}/>}
    </>}
  </section>;
}

function GeoSelected({selected,since,until,actor,owner,api,rpc,label}:{selected:GeoProperty;since:string;until:string;actor:string;owner:boolean;api:Api;rpc:GeoRpc;label:Label}){
  const [file,setFile]=useState<File|null>(null);
  const [status,setStatus]=useState<'idle'|'busy'|'confirmed'|'unconfirmed'|'refused'>('idle');
  const [revision,setRevision]=useState(0);
  const alive=useRef(true),busy=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const send=async()=>{
    if(!GEO_IMPORT_ENABLED||!owner||!file||busy.current||status==='unconfirmed')return;
    busy.current=true;setStatus('busy');
    try{
      await api.importGeoMeasurement(selected.artistId,selected.property,since,actor,file);
      if(alive.current){setStatus('confirmed');setFile(null);setRevision(n=>n+1);}
    }catch(e){
      if(alive.current){setStatus(e instanceof Error&&['invalid_export','access_denied','authentication_required'].includes(e.message)?'refused':'unconfirmed');setFile(null);}
    }finally{busy.current=false;}
  };
  return <>
    {GEO_IMPORT_ENABLED&&owner&&<section aria-label={label('Импорт GEO','Import GEO')}>
      <label>{label('Файл агрегированных измерений GEO','Aggregate GEO export file')}<input type="file" accept=".json,application/json" disabled={status==='busy'||status==='unconfirmed'}
        onChange={e=>{setFile(e.target.files?.[0]??null);setStatus('idle');}}/></label>
      <button type="button" disabled={!file||status==='busy'||status==='unconfirmed'} onClick={()=>void send()}>{label('Импортировать выбранный файл','Import selected file')}</button>
      {status==='confirmed'&&<p role="status">{label('Импорт подтверждён.','Import confirmed.')}</p>}
      {status==='refused'&&<p role="status">{label('Файл отклонён или доступ отсутствует.','Export refused or access denied.')}</p>}
      {status==='unconfirmed'&&<p role="status">{label('Результат импорта не подтверждён. Обновите данные, не повторяйте операцию автоматически.','Import outcome unconfirmed. Refresh measurements; do not retry automatically.')}</p>}
      {status==='unconfirmed'&&<button type="button" onClick={()=>setRevision(n=>n+1)}>{label('Обновить измерения','Refresh measurements')}</button>}
    </section>}
    <GeoReadPanelCandidate key={revision} scope={{...selected,since,until}} rpc={rpc} sessionEpoch={actor} label={label}/>
  </>;
}
