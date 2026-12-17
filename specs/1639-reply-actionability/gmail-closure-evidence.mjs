// Offline Gmail admission candidate. Never fetches, sends or mutates Gmail.
// The binding and committed snapshot are trusted server ports, not fields a
// browser or classifier may assert. The existing metadata table lacks these
// fields; no current row is automatically eligible.
import {normalizeMessage,extractEmails,mailboxAddresses} from '../../workers/lib/google-gmail.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,255}$/.test(x);
const nonempty=x=>typeof x==='string'&&x.length>0;
const keys=['artist','client','integration','binding','thread','message','revision'];
const scopeKeys=keys.slice(0,4);
const same=(a,b,ks)=>!!a&&!!b&&ks.every(k=>nonempty(a[k])&&a[k]===b[k]);
const hex=/^[0-9a-f]{64}$/;
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const blockedLabels=new Set(['DRAFT','SPAM','TRASH','CHAT']);

function headers(payload){
  if(!Array.isArray(payload?.headers))return null;
  const map=new Map();
  for(const h of payload.headers){
    const key=typeof h?.name==='string'?h.name.toLowerCase():null;
    if(!key||typeof h.value!=='string')return null;
    if(['from','to','cc','bcc','content-disposition','content-type'].includes(key)&&map.has(key))return null;
    map.set(key,h.value);
  }
  return map;
}
function identity(m,thread,mailbox,client){
  if(!id(m?.id)||m.threadId!==thread||!Array.isArray(m.labelIds)||m.labelIds.some(x=>blockedLabels.has(x)))return null;
  const at=Number(m.internalDate);
  if(!Number.isSafeInteger(at)||at<=0||at>8640000000000000)return null;
  const h=headers(m.payload);
  if(!h||h.has('cc')||h.has('bcc'))return null;
  const from=[...extractEmails(h.get('from'))],to=[...extractEmails(h.get('to'))],owned=mailboxAddresses(mailbox);
  if(from.length!==1||to.length!==1||owned.has(client))return null;
  const direction=from[0]===client&&owned.has(to[0])&&!m.labelIds.includes('SENT')?'inbound':
    owned.has(from[0])&&to[0]===client&&m.labelIds.includes('SENT')?'outbound':null;
  return direction?{id:m.id,at,direction}:null;
}

// Deliberately only a single complete inline UTF-8 text/plain body. Gmail's
// existing normalizer chooses the first MIME body and may truncate it; neither
// that output nor the old excerpt alone can attest completeness.
function wholePlainText(m,mailbox,client,direction){
  const p=m.payload,h=headers(p),b=p?.body;
  if(!h||String(p?.mimeType).toLowerCase()!=='text/plain'||
      (p.parts!==undefined&&(!Array.isArray(p.parts)||p.parts.length!==0))||
      p.filename||h.has('content-disposition')||b?.attachmentId||
      !Number.isSafeInteger(b?.size)||b.size<1||b.size>4000||
      typeof b?.data!=='string'||!/^[A-Za-z0-9_-]+={0,2}$/.test(b.data))return null;
  const ct=h.get('content-type')??'';
  if(ct&&!/^text\/plain(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i.test(ct))return null;
  try{
    const encoded=b.data.replace(/=+$/,'').replace(/-/g,'+').replace(/_/g,'/');
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    if(bytes.length!==b.size)return null;
    const body=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim();
    if(!body||body.length>1000||/[\u0000\uFFFD]/.test(body)||
      /(?:^|\n)\s*(?:>|On [^\n]{4,180} wrote:|From:|-----Original Message-----|--\s*$)/im.test(body))return null;
    const normalized=normalizeMessage(m,{mailboxEmail:mailbox,clientEmail:client,maxBodyChars:1000});
    if(normalized?.direction!==direction||normalized.body!==body)return null;
    return body;
  }catch{return null;}
}

export async function buildGmailReplyEvidence({scope,thread,mailbox,clientEmail}){
  if(!same(scope,scope,scopeKeys)||!nonempty(mailbox)||!nonempty(clientEmail)||
      !id(thread?.id)||!Array.isArray(thread.messages)||thread.messages.length<2||thread.messages.length>30)return null;
  const client=clientEmail.trim().toLowerCase();
  const rows=thread.messages.map(m=>({m,identity:identity(m,thread.id,mailbox,client)}));
  if(rows.some(x=>!x.identity))return null;
  if(new Set(rows.map(x=>x.identity.id)).size!==rows.length||
     new Set(rows.map(x=>x.identity.at)).size!==rows.length)return null;
  rows.sort((a,b)=>a.identity.at-b.identity.at);
  const prior=rows.at(-2),latest=rows.at(-1);
  if(prior.identity.direction!=='outbound'||latest.identity.direction!=='inbound')return null;
  const a=wholePlainText(prior.m,mailbox,client,'outbound');
  const b=wholePlainText(latest.m,mailbox,client,'inbound');
  if(a===null||b===null)return null;
  const priorDigest=await sha(a),messageDigest=await sha(b);
  const revision=await sha(JSON.stringify({scope:scopeKeys.map(k=>scope[k]),thread:thread.id,
    events:rows.map(x=>x.identity),priorDigest,messageDigest}));
  return Object.freeze({artist:scope.artist,client:scope.client,integration:scope.integration,binding:scope.binding,
    thread:thread.id,message:latest.identity.id,prior:prior.identity.id,revision,
    occurredAt:latest.identity.at,priorDigest,messageDigest});
}

// Consume only a committed current binding + exact snapshot/event identity;
// a stale capture, timestamp-only snapshot, incomplete prompt or conflicting
// operator decision never hides a reminder. No automatic closure from a
// model result alone; independent reviewed closure evidence is still needed.
export function gmailClosureEligible({evidence,snapshot,decision,promptReceipt,operatorRequiresReply}){
  return operatorRequiresReply===false&&same(evidence,snapshot,keys)&&same(evidence,decision,keys)&&
    snapshot.committed===true&&snapshot.direction==='inbound'&&snapshot.occurredAt===evidence.occurredAt&&
    decision.state==='no_reply_needed'&&decision.source==='classifier'&&
    hex.test(evidence.messageDigest)&&hex.test(evidence.priorDigest)&&
    promptReceipt?.message===evidence.message&&promptReceipt?.prior===evidence.prior&&
    promptReceipt?.messageDigest===evidence.messageDigest&&promptReceipt?.priorDigest===evidence.priorDigest;
}
