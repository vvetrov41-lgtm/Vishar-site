// Candidate account identity proof for explicit enrollment/recovery.
// Never trust a user-supplied subject, email-only identity, or decoded JWT.
// Use the same access token obtained from the existing scoped refresh flow.
// No new OAuth scopes, token persistence, or automatic enrollment here.
import {readBoundedJson} from './gmail-inbound-history.js';
const USERINFO='https://openidconnect.googleapis.com/v1/userinfo';
const PROFILE='https://gmail.googleapis.com/gmail/v1/users/me/profile';
const email=x=>typeof x==='string'&&x.length<=254&&/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(x)?x.toLowerCase():null;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const subject=x=>typeof x==='string'&&/^[\x21-\x7e]{1,255}$/.test(x);
const anchor=x=>typeof x==='string'&&/^[1-9][0-9]{0,39}$/.test(x);
const review=reason=>({state:'review_required',reason});
export async function gmailProviderSubjectDigest(value){
 if(!subject(value))throw new Error('gmail_subject_invalid');
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('google:'+value));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
async function read(url,token,fetchImpl){
 const r=await fetchImpl(url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{authorization:'Bearer '+token,accept:'application/json'}});
 if(r.status!==200){try{void r.body?.cancel().catch(()=>{});}catch{}throw Error('identity_unavailable');}
 return readBoundedJson(r,16384);
}
export async function proveGmailEnrollmentIdentity({mailbox,stored,accessToken,expectedSubject=null,fetchImpl=fetch}={}){
 const address=email(mailbox?.external_account_label);
 const key=mailbox?.integration_key;
 if(!uuid(mailbox?.artist_id)||typeof key!=='string'||!/^google_gmail_[a-z0-9_-]{2,60}$/.test(key)||
  !address||stored?.artist_id!==mailbox.artist_id||stored.integration_key!==key||email(stored.mailbox_email)!==address||
  typeof accessToken!=='string'||!/^[\x21-\x7e]{1,8192}$/.test(accessToken)||
  (expectedSubject!==null&&!subject(expectedSubject)))return review('mailbox_binding_unverified');
 const scopes=new Set(typeof stored.scope==='string'?stored.scope.split(/\s+/):[]);
 if(!scopes.has('openid')||!(scopes.has('email')||scopes.has('https://www.googleapis.com/auth/userinfo.email'))||!scopes.has('https://www.googleapis.com/auth/gmail.readonly'))
  return review('identity_scope_unverified');
 try{
  const identity=await read(USERINFO,accessToken,fetchImpl);
  if(!subject(identity.sub)||identity.email_verified!==true||email(identity.email)!==address)return review('provider_identity_unverified');
  if(expectedSubject!==null&&identity.sub!==expectedSubject)return review('provider_account_changed');
  const profile=await read(PROFILE,accessToken,fetchImpl);
  if(email(profile.emailAddress)!==address||!anchor(profile.historyId))return review('profile_anchor_unverified');
  // The stable subject and frozen history anchor are private enrollment
  // evidence, not a permission to start normal capture or classify messages.
  return {state:'identity_verified',provider_subject:identity.sub,history_anchor:profile.historyId,
    artist_id:mailbox.artist_id,integration_key:key,mailbox_email:address};
 }catch{return review('identity_unavailable');}
}
