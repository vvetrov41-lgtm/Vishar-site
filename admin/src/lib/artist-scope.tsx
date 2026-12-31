// Central usability scope for artist-owned CRM records.
// RLS remains the security boundary; options come only from the database RPC.
import {
  createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useSession } from './session';
import { isTransientFailure } from './session-recheck';
import type { Artist } from './types';

export const ARTIST_SCOPE_STORAGE_KEY = 'vishar-crm-artist-scope';

interface ArtistScopeValue {
  artists: Artist[];
  selectedArtistId: string | null;
  loading: boolean;
  error: boolean;
  setSelectedArtistId: (artistId: string | null) => void;
}
const ArtistScopeContext = createContext<ArtistScopeValue | null>(null);

function readPersisted(): string | null {
  try { return window.localStorage.getItem(ARTIST_SCOPE_STORAGE_KEY); }
  catch { return null; }
}
function persist(value: string | null) {
  try {
    if (value) window.localStorage.setItem(ARTIST_SCOPE_STORAGE_KEY, value);
    else window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
  } catch { /* The in-memory selection still works. */ }
}

export function ArtistScopeProvider({children}:{children:ReactNode}) {
  const {state,api,accessKey,accessCheck,confirmArtists}=useSession();
  const [known,setArtists]=useState<Artist[]>([]);
  const [chosen,setSelected]=useState<string|null>(null);
  const [reading,setLoading]=useState(state === 'active');
  // The access the list was read under. Under any other it does not exist yet,
  // from the very first render, so no child can use an artist that was lost.
  const [readFor,setReadFor]=useState<string|null>(null);
  const answered=useRef<string|null>(null);
  const current=readFor===accessKey;
  const loading=reading||(state==='active'&&!current);
  const artists=useMemo(()=>(current?known:[]),[current,known]);
  const selectedArtistId=current?chosen:null;
  const [error,setError]=useState(false);

  useEffect(()=>{
    let cancelled=false;
    if(state!=='active'||!api){
      setArtists([]);setSelected(null);setLoading(false);setError(false);setReadFor(null);answered.current=null;
      return ()=>{cancelled=true;};
    }
    const check=`${accessKey}|${accessCheck}`;
    if(answered.current===check)return ()=>{cancelled=true;};
    // The same access checked again: the list is confirmed behind the screen.
    const again=answered.current!==null&&answered.current.startsWith(`${accessKey}|`);
    if(!again){setLoading(true);setError(false);}
    void api.listAccessibleArtists().then(accessible=>{
      if(cancelled)return;
      const active=accessible.filter(artist=>artist.is_active);
      // A different set of artists is different access: everything read before
      // is discarded together with the list.
      const key=confirmArtists(active.map(artist=>artist.id),accessKey);
      if(key===null)return;
      answered.current=`${key}|${accessCheck}`;
      setReadFor(key);setError(false);
      setArtists(active);
      const persisted=readPersisted();
      if(persisted&&active.some(artist=>artist.id===persisted))setSelected(persisted);
      else { setSelected(null); persist(null); }
    }).catch((cause:unknown)=>{
      if(cancelled)return;
      if(again&&isTransientFailure(cause))return;
      // The same key guard as above: a late failure says nothing about new access.
      const key=confirmArtists(again?[]:null,accessKey);
      if(key===null)return;
      answered.current=`${key}|${accessCheck}`;
      setReadFor(key);
      setArtists([]);setSelected(null);persist(null);setError(true);
    }).finally(()=>{if(!cancelled)setLoading(false);});
    return ()=>{cancelled=true;};
  },[state,api,accessKey,accessCheck,confirmArtists]);

  const setSelectedArtistId=useCallback((artistId:string|null)=>{
    const valid=artistId===null||artists.some(artist=>artist.id===artistId);
    const next=valid?artistId:null;
    setSelected(next);persist(next);
  },[artists]);

  const value=useMemo(()=>({artists,selectedArtistId,loading,error,setSelectedArtistId}),
    [artists,selectedArtistId,loading,error,setSelectedArtistId]);
  return <ArtistScopeContext.Provider value={value}>
    {/* Every screen starts afresh under changed access: no form, answer or running
        effect from before may carry over. */}
    <Fragment key={accessKey}>{children}</Fragment>
  </ArtistScopeContext.Provider>;
}
export function useArtistScope(): ArtistScopeValue {
  const value=useContext(ArtistScopeContext);
  if(!value)throw new Error('useArtistScope must be used inside ArtistScopeProvider');
  return value;
}
