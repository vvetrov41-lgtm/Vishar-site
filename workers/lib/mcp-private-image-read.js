// Unmounted read adapter. The resolver and Storage must both use the
// current actor's own JWT; the connector must never supply a Storage path.
import { readStoredEnquiryDerivative, STORED_ORIGINAL_CAP } from './mcp-stored-image.js';
import { readImageBytes, McpImageContentError } from './mcp-image-content.js';
import { base64, displayedSize, parseImageHeader, McpPreviewError } from './mcp-image-preview.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};
const LIMIT = 8 * 1024 * 1024;
const SOURCES = new Set(['enquiry','project','message']);
const KEYS = ['bucket','path','mime_type','byte_size','object_id','updated_at','version'];
function unavailable() { return new McpImageContentError('image_unavailable'); }

// Single flight for large images, per isolate: no queue and no waiting. Only the
// holder's own `finally` frees it: elapsed time does not prove that its buffers
// are gone. A request the runtime drops without `finally` leaves large images
// busy until the isolate is evicted.
const SMALL_ORIGINAL = 1024 * 1024;
const FETCH_MS = 30_000;
let holder = null;

export function createImageLease() {
  let token = null;
  return {
    acquire() {
      if (holder) throw new McpImageContentError('image_busy');
      holder = token = {};
    },
    get held() { return token !== null; },
    release() {
      // A refused or already released lease must not free another holder.
      if (token && holder === token) holder = null;
      token = null;
    },
  };
}

// Two-image canary. A consume answer that is not an explicit boolean proves
// nothing about the permit, so this isolate stops asking. Local only: the gate
// row and the operator's stop are what protect everything else.
export function createCanaryState() { return { unknown: false }; }
const CANARY_MIME = new Set(['image/jpeg', 'image/png']);

async function boundedJson(response) {
  if (response.status !== 200 || response.redirected || !response.body ||
      !(response.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, text = '';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) throw unavailable();
      text += decoder.decode(value,{stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    await reader.cancel().catch(() => {});
    throw unavailable();
  } finally { reader.releaseLock(); }
}

function checkedLocator(value, source, parentId, imageId) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== KEYS.length || !KEYS.every(k => Object.hasOwn(value,k)) ||
      !UUID.test(value.object_id || '') || typeof value.updated_at !== 'string' ||
      !Number.isFinite(Date.parse(value.updated_at)) ||
      !(value.version === null || (typeof value.version === 'string' && value.version.length <= 128)) ||
      !Number.isSafeInteger(value.byte_size) || value.byte_size < 1 ||
      value.byte_size > (source === 'message' ? LIMIT : LIMIT/2) || typeof value.path !== 'string') throw unavailable();
  const p = value.path.split('/');
  const file = p.at(-1).split('.');
  if (file.length !== 2 || file[0] !== imageId || !Object.hasOwn(MIME,file[1]) ||
      MIME[file[1]] !== value.mime_type) throw unavailable();
  if (source === 'message') {
    if (value.bucket !== 'communication-media' || p.length !== 4 || p[0] !== 'artists' ||
        !UUID.test(p[1]) || p[2] !== 'messages' || file[1] === 'jpeg') throw unavailable();
  } else {
    if (value.bucket !== 'crm-files' || p.length !== 6 || p[0] !== 'clients' ||
        !UUID.test(p[1]) || p[2] !== (source === 'enquiry' ? 'enquiries' : 'projects') ||
        p[3] !== parentId ||
        !(source === 'enquiry' ? p[4] === 'references' : ['designs','sessions','healed'].includes(p[4]))) throw unavailable();
  }
  return value;
}

export async function readPrivateMcpImage({
  supabaseUrl, publishableKey, accessToken, source, parentId, imageId, maxBytes, previewer = null, lease = null, canary = null, storedDerivative = false
}, fetchImpl = fetch) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl || '') ||
      typeof publishableKey !== 'string' || !publishableKey || publishableKey.startsWith('sb_secret_') ||
      typeof accessToken !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(accessToken) ||
      !SOURCES.has(source) || !UUID.test(parentId || '') || !UUID.test(imageId || '') ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > LIMIT) throw unavailable();
  parentId = parentId.toLowerCase(); imageId = imageId.toLowerCase();
  const headers = {apikey:publishableKey,authorization:'Bearer '+accessToken};
  const args = JSON.stringify({p_source:source,p_parent_id:parentId,p_image_id:imageId});
  // A request holding the lease must not hang on a stalled upstream.
  const bounded = () => lease?.held ? {signal:AbortSignal.timeout(FETCH_MS)} : {};
  const resolve = async () => {
    const res = await fetchImpl(supabaseUrl+'/rest/v1/rpc/gpt_resolve_private_image',{
      method:'POST',headers:{...headers,'content-type':'application/json',accept:'application/json'},
      body:args,redirect:'manual',cache:'no-store',...bounded()
    });
    return checkedLocator(await boundedJson(res),source,parentId,imageId);
  };
  try {
    const locator = await resolve();
    const oversized = locator.byte_size > maxBytes;
    if (oversized && storedDerivative && source === 'enquiry' && !previewer && !canary && maxBytes === STORED_ORIGINAL_CAP && lease) {
      lease.acquire();
      // Same result shape as the small-original read: the image and nothing else.
      const {image} = await readStoredEnquiryDerivative({supabaseUrl,headers,args:JSON.parse(args),original:locator,resolveOriginal:resolve,fetchImpl});
      return {image};
    }
    // The canary only ever applies where today's answer is a refusal, and only
    // under the caller's lease and with a complete object identity.
    const permitted = oversized && !previewer && canary?.stillAllowed?.() === true && lease &&
      locator.byte_size <= LIMIT / 2 && CANARY_MIME.has(locator.mime_type) && Boolean(locator.version);
    if (oversized && !previewer && !permitted) throw new McpImageContentError('image_too_large');
    // A fenced isolate keeps saying so: an ordinary size refusal would hide it.
    if (permitted && canary.state.unknown) throw new McpImageContentError('canary_unknown');
    // Taken after authorization, before any large buffer exists. The caller
    // releases it once the result has been serialized.
    if (lease && (permitted || (!canary && (oversized || locator.byte_size > SMALL_ORIGINAL)))) lease.acquire();
    // Claimed before the download, so a permit can never pay for two decodes.
    if (permitted) {
      if (canary.stillAllowed() !== true) throw new McpImageContentError('image_too_large');
      let answer;
      try {
        answer = await boundedJson(await fetchImpl(supabaseUrl+'/rest/v1/rpc/gpt_consume_image_preview_permit',{
          method:'POST',headers:{...headers,'content-type':'application/json',accept:'application/json'},
          body:JSON.stringify({p_source:source,p_parent_id:parentId,p_image_id:imageId,
            p_object_id:locator.object_id,p_object_updated_at:locator.updated_at,
            p_object_version:locator.version,p_byte_size:locator.byte_size,p_mime_type:locator.mime_type}),
          redirect:'manual',cache:'no-store',...bounded()
        }));
      } catch { answer = null; }
      if (answer === false) throw new McpImageContentError('image_too_large');
      if (answer !== true) {
        canary.state.unknown = true;
        throw new McpImageContentError('canary_unknown');
      }
    }
    const path = locator.path.split('/').map(encodeURIComponent).join('/');
    const res = await fetchImpl(supabaseUrl+'/storage/v1/object/authenticated/'+locator.bucket+'/'+path,{
      method:'GET',headers:{...headers,accept:locator.mime_type},redirect:'manual',cache:'no-store',...bounded()
    });
    // checkedLocator already holds byte_size to the 4 or 8 MiB source scope.
    const {mimeType,bytes} = await readImageBytes(res,{maxBytes:locator.byte_size});
    if (mimeType !== locator.mime_type || bytes.length !== locator.byte_size) throw unavailable();
    const original = {mime_type:mimeType,byte_size:bytes.length};
    let image, representation;
    if (oversized) {
      const made = await (previewer ?? canary.previewer)(bytes,mimeType,{maxBytes});
      image = made.image;
      representation = {
        representation:'preview',
        source:{...original,...made.source},
        preview:made.preview,
        ...(made.alpha_flattened ? {alpha_flattened:made.alpha_flattened} : {}),
        ...(made.color_profile ? {color_profile:made.color_profile} : {}),
        note:'Reduced preview with metadata removed; fine detail may be lost. The stored original is unchanged.',
      };
    } else {
      image = {type:'image',mimeType,data:base64(bytes)};
      if (previewer) {
        // Dimensions are reported only when the header parses cleanly.
        let dimensions = {};
        try {
          const [width,height] = displayedSize(parseImageHeader(bytes,mimeType));
          if (width && height) dimensions = {width,height};
        } catch { /* the exact original is still returned */ }
        representation = {representation:'original',source:{...original,...dimensions}};
      }
    }
    // Re-resolve with the actor after download to reject revoked scopes,
    // changed manifests/object versions and active Artist changes.
    const after = await resolve();
    if (!KEYS.every(k => locator[k] === after[k])) throw unavailable();
    return previewer || permitted ? {image,representation} : image;
  } catch (error) {
    if (error instanceof McpPreviewError) throw error;
    if (error instanceof McpImageContentError && ['image_too_large','image_busy','canary_unknown'].includes(error.code)) throw error;
    throw unavailable();
  }
}


// Only stable message IDs and bounded availability metadata may leave this port.
export async function listPrivateConversationImages({
  supabaseUrl, publishableKey, accessToken, conversationId, limit = 20
}, fetchImpl = fetch) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl || '') ||
      typeof publishableKey !== 'string' || !publishableKey || publishableKey.startsWith('sb_secret_') ||
      typeof accessToken !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(accessToken) ||
      !UUID.test(conversationId || '') || !Number.isInteger(limit) || limit < 1 || limit > 20) throw unavailable();
  try {
    const res = await fetchImpl(supabaseUrl+'/rest/v1/rpc/gpt_list_conversation_images',{
      method:'POST',headers:{apikey:publishableKey,authorization:'Bearer '+accessToken,'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify({p_conversation_id:conversationId.toLowerCase(),p_limit:limit}),
      redirect:'manual',cache:'no-store'
    });
    const value = await boundedJson(res);
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).length !== 2 || !Object.hasOwn(value,'images') ||
        !Object.hasOwn(value,'has_more') || typeof value.has_more !== 'boolean' ||
        !Array.isArray(value.images) || value.images.length > limit ||
        (value.has_more && value.images.length !== limit)) throw unavailable();
    const ids = new Set();
    const images = value.images.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row) ||
          Object.keys(row).length !== 3 || !Object.hasOwn(row,'message_id') ||
          !Object.hasOwn(row,'created_at') || !Object.hasOwn(row,'availability') ||
          typeof row.message_id !== 'string' || !UUID.test(row.message_id) ||
          ids.has(row.message_id.toLowerCase()) ||
          typeof row.created_at !== 'string' || row.created_at.length > 40 ||
          !Number.isFinite(Date.parse(row.created_at)) ||
          !['stored','pending','not_ingested','unavailable'].includes(row.availability)) throw unavailable();
      ids.add(row.message_id.toLowerCase());
      return {message_id:row.message_id,created_at:row.created_at,availability:row.availability};
    });
    return {images,has_more:value.has_more};
  } catch { throw unavailable(); }
}
