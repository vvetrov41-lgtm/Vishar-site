// Private original voice note. Use the existing short-lived signed media path.
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/session';

export function MessageAudio({ path, label, loading, failedLabel }: {
  path: string; label: string; loading: string; failedLabel: string;
}) {
  const api = useApi();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const resigned = useRef(false);
  useEffect(() => {
    let cancelled = false;
    resigned.current = false;
    setUrl(null); setFailed(false);
    api.messageMediaUrl(path).then(signed => {
      if (!cancelled) { if (signed) setUrl(signed); else setFailed(true); }
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [api,path]);
  async function reload() {
    if (resigned.current) { setFailed(true); return; }
    resigned.current = true;
    try {
      const fresh=await api.messageMediaUrl(path,true);
      if (fresh) setUrl(fresh); else setFailed(true);
    } catch { setFailed(true); }
  }
  if (!url) return <div className="chat-photo-note" role="status">{failed?failedLabel:loading}</div>;
  return <div className="chat-audio">
    {!failed?<audio controls preload="none" src={url} aria-label={label} onError={()=>{void reload();}}/>:
      <div className="chat-photo-note">{failedLabel}</div>}
    <a href={url} target="_blank" rel="noreferrer">{label}</a>
  </div>;
}
