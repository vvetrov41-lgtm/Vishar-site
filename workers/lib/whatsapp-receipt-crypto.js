// Worker-side receipt encryption primitive. Not yet wired into the webhook,
// drain or database. Keys must come from trusted runtime secrets, never RPC
// parameters, client input, logs or the receipt database. Separate 256-bit
// encryption and fingerprint keys are mandatory.
const LIMIT = 256 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PROVIDER = /^[0-9]{5,32}$/;
const INTEGRATION = /^[a-z][a-z0-9_-]{2,79}$/;
function invalid() {
  const error = new Error('whatsapp_receipt_crypto_invalid');
  error.code = 'whatsapp_receipt_crypto_invalid';
  return error;
}
// Only positive structural evidence is terminal. WebCrypto authentication
// errors may also mean wrong key custody or runtime failure, so do not
// classify OperationError (or any unknown runtime exception) as corruption.
const malformedEnvelopes = new WeakSet();
function malformedEnvelope() {
  const error=invalid();
  malformedEnvelopes.add(error);
  return error;
}
export function isMalformedWhatsappReceiptEnvelope(error) {
  return typeof error==='object' && error!==null && malformedEnvelopes.has(error);
}
function scopeTuple(s) {
  if (!s || ['routeId','artistId','integrationKey','wabaId','phoneNumberId'].some(k=>typeof s[k]!=='string')
      || !UUID.test(s.routeId) || !UUID.test(s.artistId)
      || !INTEGRATION.test(s.integrationKey) || !PROVIDER.test(s.wabaId)
      || !PROVIDER.test(s.phoneNumberId) || !Number.isSafeInteger(s.routeVersion)
      || s.routeVersion < 1 || !Number.isSafeInteger(s.keyVersion) || s.keyVersion < 1) throw invalid();
  return ['whatsapp-receipt-v1',s.routeId,s.artistId,s.integrationKey,s.wabaId,s.phoneNumberId,s.routeVersion,s.keyVersion];
}
// Input is parsed provider JSON, not raw request bytes. Raw signature
// verification happens before calling this module. Sort all object keys
// so equivalent JSON changes have the same keyed fingerprint.
function canonical(value,depth=0) {
  if (depth>64) throw invalid();
  if (value===null || typeof value==='string' || typeof value==='boolean'
      || (typeof value==='number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '['+Array.from(value,x=>canonical(x,depth+1)).join(',')+']';
  if (value && (Object.getPrototypeOf(value)===Object.prototype || Object.getPrototypeOf(value)===null)) {
    return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k],depth+1)).join(',')+'}';
  }
  throw invalid();
}
function b64(bytes) {
  let binary='';
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
function unb64(s,max) {
  if(typeof s!=='string'||!s.length||s.length>Math.ceil(max*4/3)||!/^[A-Za-z0-9_-]+$/.test(s)) throw invalid();
  const a=Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
  if(a.length>max||b64(a)!==s) throw invalid();
  return a;
}
const payloadBytes = item => {
  if (!item || typeof item!=='object' || Array.isArray(item)) throw invalid();
  const bytes=enc.encode(canonical(item));
  if(bytes.length>LIMIT) throw invalid();
  return bytes;
};
const fpInput=(scope,bytes)=>enc.encode(JSON.stringify(['fingerprint',scope,dec.decode(bytes)]));
const aad=(scope,id,fingerprint)=>enc.encode(JSON.stringify(['sealed',scope,id,fingerprint]));
export async function createWhatsappReceiptCipher(encryptionKey,fingerprintKey) {
  try {
    if(!(encryptionKey instanceof Uint8Array)||!(fingerprintKey instanceof Uint8Array)
       ||encryptionKey.length!==32||fingerprintKey.length!==32
       ||encryptionKey.every((v,i)=>v===fingerprintKey[i])) throw invalid();
    const cipher=await crypto.subtle.importKey('raw',encryptionKey,{name:'AES-GCM'},false,['encrypt','decrypt']);
    const digest=await crypto.subtle.importKey('raw',fingerprintKey,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    return Object.freeze({
      async seal(scope,receiptId,item) {
        try {
          const route=scopeTuple(scope);
          if(typeof receiptId!=='string'||!UUID.test(receiptId)) throw invalid();
          const bytes=payloadBytes(item);
          const fingerprint=b64(new Uint8Array(await crypto.subtle.sign('HMAC',digest,fpInput(route,bytes))));
          const nonce=crypto.getRandomValues(new Uint8Array(12));
          const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad(route,receiptId,fingerprint),tagLength:128},cipher,bytes);
          return Object.freeze({version:1,receiptId,fingerprint,nonce:b64(nonce),ciphertext:b64(new Uint8Array(ciphertext))});
        } catch { throw invalid(); }
      },
      // expectedId is supplied from the immutable database row identity,
      // not from the decrypted envelope. Route and key versions are trusted
      // binding metadata, not provider-controlled JSON.
      async open(scope,expectedId,envelope) {
        try {
          const route=scopeTuple(scope);
          // A missing/mismatched authority or unknown envelope version may
          // be a configuration/rollout issue. Keep it recoverable.
          if(typeof expectedId!=='string'||!UUID.test(expectedId)||!envelope||envelope.version!==1
             ||envelope.receiptId!==expectedId) throw invalid();
          // These checks establish an impossible v1 encoding without asking
          // the crypto runtime or deciding which key was supplied.
          const encoded=(value,min,max)=>typeof value==='string'&&value.length>=min&&value.length<=max
            &&value.length%4!==1&&/^[A-Za-z0-9_-]+$/.test(value);
          if(!encoded(envelope.fingerprint,43,43)||!encoded(envelope.nonce,16,16)
             ||!encoded(envelope.ciphertext,23,Math.ceil((LIMIT+16)*4/3))) throw malformedEnvelope();
          const fingerprint=unb64(envelope.fingerprint,32);
          const nonce=unb64(envelope.nonce,12);
          const ciphertext=unb64(envelope.ciphertext,LIMIT+16);
          if(fingerprint.length!==32||nonce.length!==12||ciphertext.length<17) throw malformedEnvelope();
          const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce,
            additionalData:aad(route,expectedId,envelope.fingerprint),tagLength:128},cipher,ciphertext));
          // An authentication mismatch is NOT proof of damage: the
          // correct version's encryption or HMAC key may be unavailable.
          if(!await crypto.subtle.verify('HMAC',digest,fingerprint,fpInput(route,bytes))) throw invalid();
          const item=JSON.parse(dec.decode(bytes));
          if(canonical(item)!==dec.decode(bytes)) throw invalid();
          payloadBytes(item);
          return item;
        } catch (error) {
          if(isMalformedWhatsappReceiptEnvelope(error)) throw error;
          throw invalid();
        }
      }
    });
  } catch { throw invalid(); }
}
