// Unmounted read adapter. The resolver and Storage must both use the
// current actor's own JWT; the connector must never supply a Storage path.
import { originalImageContent, McpImageContentError } from './mcp-image-content.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};
const LIMIT = 8 * 1024 * 1024;
const SOURCES = new Set(['enquiry','project','message']);
const KEYS = ['bucket','path','mime_type','byte_size','object_id','updated_at','version'];
function unavailable() { return new McpImageContentError('image_unavailable'); }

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
  supabaseUrl, publishableKey, accessToken, source, parentId, imageId, maxBytes
}, fetchImpl = fetch) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl || '') ||
      typeof publishableKey !== 'string' || !publishableKey || publishableKey.startsWith('sb_secret_') ||
      typeof accessToken !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(accessToken) ||
      !SOURCES.has(source) || !UUID.test(parentId || '') || !UUID.test(imageId || '') ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > LIMIT) throw unavailable();
  parentId = parentId.toLowerCase(); imageId = imageId.toLowerCase();
  const headers = {apikey:publishableKey,authorization:'Bearer '+accessToken};
  const args = JSON.stringify({p_source:source,p_parent_id:parentId,p_image_id:imageId});
  const resolve = async () => {
    const res = await fetchImpl(supabaseUrl+'/rest/v1/rpc/gpt_resolve_private_image',{
      method:'POST',headers:{...headers,'content-type':'application/json',accept:'application/json'},
      body:args,redirect:'manual',cache:'no-store'
    });
    return checkedLocator(await boundedJson(res),source,parentId,imageId);
  };
  try {
    const locator = await resolve();
    if (locator.byte_size > maxBytes) throw new McpImageContentError('image_too_large');
    const path = locator.path.split('/').map(encodeURIComponent).join('/');
    const res = await fetchImpl(supabaseUrl+'/storage/v1/object/authenticated/'+locator.bucket+'/'+path,{
      method:'GET',headers:{...headers,accept:locator.mime_type},redirect:'manual',cache:'no-store'
    });
    const image = await originalImageContent(res,{maxBytes:Math.min(maxBytes,locator.byte_size)});
    const size = image.data.length / 4 * 3 - (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0);
    if (image.mimeType !== locator.mime_type || size !== locator.byte_size) throw unavailable();
    // Re-resolve with the actor after download to reject revoked scopes,
    // changed manifests/object versions and active Artist changes.
    const after = await resolve();
    if (!KEYS.every(k => locator[k] === after[k])) throw unavailable();
    return image;
  } catch (error) {
    if (error instanceof McpImageContentError && error.code === 'image_too_large') throw error;
    throw unavailable();
  }
}
