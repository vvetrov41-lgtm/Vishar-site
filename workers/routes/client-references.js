// Unmounted handler. The composition root MUST bind the verified CRM session,
// actor-scoped private DB ports and existing rate/origin controls. No default
// backend/service identity is available. The read never returns Storage URLs.
import {transferClientReference,readClientReference} from '../lib/client-reference-transfer.js';
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const PATH=new RegExp('^/crm/client-references/('+UUID+')/('+UUID+')(?:/('+UUID+'))?$');
const LIMIT=1024;
const HEADERS={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(body,status)=>Response.json(body,{status,headers:HEADERS});
async function boundedJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json' ||
      Number(request.headers.get('content-length'))>LIMIT || !request.body) return null;
  const reader=request.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,body='';
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>LIMIT){await reader.cancel().catch(()=>{});return null;}
      body+=decoder.decode(value,{stream:true});
    }
    const parsed=JSON.parse(body+decoder.decode());
    if(!parsed || typeof parsed!=='object' || Array.isArray(parsed) ||
       Object.keys(parsed).length!==2 ||
       !Object.hasOwn(parsed,'messageId') || !Object.hasOwn(parsed,'requestKey') ||
       !new RegExp('^'+UUID+'$').test(parsed.messageId??'') ||
       !new RegExp('^'+UUID+'$').test(parsed.requestKey??'')) return null;
    return parsed;
  } catch {return null;} finally {reader.releaseLock();}
}
export async function handleClientReferences(request,ports) {
  const url=new URL(request.url), match=PATH.exec(url.pathname);
  if (!match || url.search) return json({error:'not_found'},404);
  const [_,artistId,clientId,referenceId]=match;
  if ((referenceId&&request.method!=='GET')||(!referenceId&&request.method!=='POST'))
    return json({error:'method_not_allowed'},405);
  try {
    // This function is deliberately unmounted; the binding is mandatory and
    // must validate actual bearer/session, OAuth restrictions and origin.
    if (typeof ports?.authenticate!=='function'||typeof ports?.allowRequest!=='function'||
        typeof ports?.bindActor!=='function') return json({error:'unavailable'},503);
    const actor=await ports.authenticate(request);
    if (!actor) return json({error:'unauthorized'},401);
    if (await ports.allowRequest(request,actor)!==true) return json({error:'forbidden'},403);
    const bound=await ports.bindActor(actor);
    if (!bound?.db||!bound?.storage) return json({error:'unavailable'},503);
    if(referenceId) {
      const image=await readClientReference({artistId,clientId,referenceId},bound);
      if(!image) return json({error:'not_found'},404);
      return new Response(image.bytes,{status:200,headers:{...HEADERS,'Content-Type':image.mime,'Content-Length':String(image.bytes.byteLength)}});
    }
    const body=await boundedJson(request);
    if(!body) return json({error:'invalid'},400);
    const result=await transferClientReference({artistId,clientId,...body},bound);
    const status={ready:200,pending:202,cancelled:409,denied:404,invalid:400,source_invalid:422}[result.state]??503;
    return json(result,status);
  } catch {return json({error:'unavailable'},503);}
}
