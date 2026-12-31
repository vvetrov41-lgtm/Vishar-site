// The exact same local assertion is checked after asynchronous getSession and
// directly before dispatch. Only the server can authenticate this token.
export function webPushSessionId(token){
 if(typeof token!=='string')return null;
 try{const p=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));return typeof p.session_id==='string'?p.session_id:null}catch{return null}
}
export async function requestWebPush({getSession,fetcher,method,body,expected,isCurrent}){
 const session=await getSession();
 const token=session.data?.session?.access_token;
 if(session.error||typeof token!=='string'||!token)throw Error('web_push_session_missing');
 const init={
  method,redirect:'error',cache:'no-store',
  headers:{authorization:`Bearer ${token}`,...(method==='POST'?{'content-type':'application/json'}:{})},
  ...(method==='POST'?{body:JSON.stringify(body)}:{}),
  signal:AbortSignal.timeout(20000)
 };
 // No await or deferred work after this check before fetch. A request already
 // dispatched cannot be recalled; any unknown outcome requires readback.
 if(method==='POST'&&(!expected||webPushSessionId(token)!==expected.sessionId||typeof isCurrent!=='function'||isCurrent()!==true))throw Error('web_push_stale_session');
 const response=await fetcher('https://api.vishartattoo.com/crm/web-push',init);
 if(method==='GET'&&response.status===404)return null;
 if(!response.ok)throw Error('web_push_unknown_no_retry');
 return response.json();
}
