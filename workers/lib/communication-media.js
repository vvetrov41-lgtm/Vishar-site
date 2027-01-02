// Client photos and voice transcripts for Messages (specs/messages-media).
//
// Webhooks only queue a provider source; this drain, run by the shared
// WhatsApp drain Worker, fetches it later. A photo is copied into the private
// `communication-media` bucket at the one path the database accepts for its
// message; a voice note is copied privately before speech recognition. Nothing
// here sends a message, and a failure never touches an outbound send.
//
// Provider sources are never logged. WhatsApp media is read through the Graph
// media endpoint with the artist's own binding; Instagram media only from
// https Meta CDN hosts, with every redirect re-checked.
import { createSupabaseClient, createTransferProofSupabaseClient } from './supabase.js';
import { GRAPH_API_VERSION } from './whatsapp.js';
import { bufferToBase64, isWhatsappMediaUrl, resolveWhatsappMediaBinding } from './whatsapp-audio.js';
import { isTransferProofVisionActive, transferProofActivationCutoff } from './transfer-proof.js';

export const MEDIA_BUCKET = 'communication-media';
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MODEL = '@cf/openai/whisper-large-v3-turbo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEDIA_ID = /^[0-9]{5,32}$/;
const INTEGRATION_KEY = /^[a-z][a-z0-9_-]{2,79}$/;
const AUDIO_MIME = new Set([
  'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/amr', 'audio/wav', 'audio/x-wav',
  'audio/x-m4a', 'audio/m4a', 'video/mp4',
]);
const MAX_REDIRECTS = 5;

// Codes the drain must not retry: the same source will fail the same way.
const FINAL_CODES = new Set([
  'media_job_invalid', 'media_source_invalid', 'media_too_large', 'media_type_invalid',
  'media_transcript_invalid', 'media_redirect_host_refused', 'media_redirect_limit',
]);

export class CommunicationMediaError extends Error {
  constructor(code, diagnostic = null) {
    super('Communication media failed');
    this.name = 'CommunicationMediaError';
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

function failure(code, diagnostic = null) {
  throw new CommunicationMediaError(code, diagnostic);
}

function safeCode(error) {
  if (error instanceof CommunicationMediaError) return error.code;
  if (error?.name === 'WhatsappAudioError') return 'media_binding_unavailable';
  return 'media_unavailable';
}

/** Instagram attachment URLs: https on a Meta CDN host, nothing else. */
export function isInstagramMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && (url.hostname === 'lookaside.fbsbx.com'
        || url.hostname.endsWith('.fbcdn.net')
        || url.hostname.endsWith('.cdninstagram.com'));
  } catch {
    return false;
  }
}

export function validateJob(job) {
  const ok = UUID.test(job?.job_id ?? '') && UUID.test(job?.message_id ?? '')
    && UUID.test(job?.artist_id ?? '') && INTEGRATION_KEY.test(job?.integration_key ?? '')
    && (job?.kind === 'image' || job?.kind === 'audio')
    && ((job?.channel === 'whatsapp' && MEDIA_ID.test(job?.media_id ?? '') && !job?.media_url)
      || (job?.channel === 'instagram' && isInstagramMediaUrl(job?.media_url) && !job?.media_id));
  if (!ok) failure('media_job_invalid');
  return job;
}

/** The image type from its first bytes; the provider's declared type is not trusted. */
export function sniffImage(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return { mime: 'image/png', ext: 'png' };
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { mime: 'image/webp', ext: 'webp' };
  return null;
}

export function mediaPath(job, ext) {
  return `artists/${job.artist_id}/messages/${job.message_id}.${ext}`;
}

async function readBounded(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) failure('media_too_large');
  // Stream the body and stop at the cap: a missing or understated length
  // must not let an oversized file fill the shared drain Worker's memory.
  const reader = response.body?.getReader?.();
  if (!reader) failure('media_download_failed');
  const chunks = [];
  let total = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch {
      failure('media_download_failed');
    }
    if (step.done) break;
    const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
    total += chunk.byteLength;
    if (total > MAX_MEDIA_BYTES) {
      try { await reader.cancel(); } catch { /* the cap already decided */ }
      failure('media_too_large');
    }
    chunks.push(chunk);
  }
  if (total < 1) failure('media_download_failed');
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

function mimeOf(response) {
  return (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
}

async function downloadWhatsapp(env, job, fetchImpl) {
  const binding = resolveWhatsappMediaBinding(env, job);
  const headers = { Authorization: 'Bearer ' + binding.accessToken };
  let meta;
  try {
    meta = await fetchImpl(
      'https://graph.facebook.com/' + GRAPH_API_VERSION + '/' + job.media_id
        + '?phone_number_id=' + encodeURIComponent(binding.phoneNumberId),
      { method: 'GET', headers, redirect: 'manual' },
    );
  } catch {
    failure('media_meta_unreachable');
  }
  if (!meta.ok) failure(meta.status === 404 ? 'media_source_invalid' : 'media_meta_error');
  let descriptor;
  try {
    descriptor = await meta.json();
  } catch {
    failure('media_meta_error');
  }
  if (!isWhatsappMediaUrl(descriptor?.url)) failure('media_source_invalid');
  if (Number(descriptor?.file_size) > MAX_MEDIA_BYTES) failure('media_too_large');
  let media;
  try {
    media = await fetchImpl(descriptor.url, { method: 'GET', headers, redirect: 'manual' });
  } catch {
    failure('media_download_unreachable');
  }
  if (!media.ok) failure('media_download_failed');
  const mime = typeof descriptor?.mime_type === 'string'
    ? descriptor.mime_type.split(';', 1)[0].trim().toLowerCase()
    : mimeOf(media);
  return { buffer: await readBounded(media), mime };
}

// Only fixed domain families, never a hostname, URL, query or identifier.
// This distinguishes a Meta login/redirect from a CDN or unknown destination
// without storing the provider's signed URL in logs.
function instagramHostClass(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return 'invalid_origin';
    const h = u.hostname;
    for (const domain of ['fbsbx.com', 'fbcdn.net', 'cdninstagram.com', 'facebook.com', 'instagram.com']) {
      if (h === domain || h.endsWith('.' + domain)) return domain;
    }
    return 'other';
  } catch { return 'invalid_origin'; }
}

// Fixed forensic categories only. These classifications never authorize a
// request and must not include the actual hostname, path, query, or fragments.
function instagramOriginDetail(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) {
      return { origin: 'invalid_origin', path: 'unclassified' };
    }
    const h = u.hostname;
    let origin = 'other';
    if (h === 'lookaside.fbsbx.com') origin = 'meta_lookaside';
    else if (h.endsWith('.fbcdn.net')) origin = 'meta_fbcdn';
    else if (h.endsWith('.cdninstagram.com')) origin = 'meta_instagram_cdn';
    else if (h === 'facebook.com') origin = 'facebook_bare';
    else if (h === 'www.facebook.com') origin = 'facebook_www';
    else if (h === 'm.facebook.com') origin = 'facebook_mobile';
    else if (h === 'l.facebook.com' || h === 'lm.facebook.com') origin = 'facebook_link_shim';
    else if (h === 'graph.facebook.com') origin = 'facebook_graph';
    else if (h.endsWith('.facebook.com')) origin = 'facebook_other';
    else if (h === 'instagram.com' || h.endsWith('.instagram.com')) origin = 'instagram_web';

    let path = 'unclassified';
    if (origin !== 'other') {
      const p = u.pathname;
      if (p === '/ig_messaging_cdn' || p === '/ig_messaging_cdn/') path = 'ig_messaging_cdn';
      else if (p === '/login.php' || p === '/login' || p.startsWith('/login/')) path = 'login';
      else if (p === '/checkpoint' || p.startsWith('/checkpoint/')) path = 'checkpoint';
      else if (p === '/l.php' || p === '/flx/warn') path = 'link_shim';
      else if (p === '/help' || p.startsWith('/help/')) path = 'help';
      else if (p === '/') path = 'root';
      else path = 'other';
    }
    return { origin, path };
  } catch { return { origin: 'invalid_origin', path: 'unclassified' }; }
}

async function downloadInstagram(job, fetchImpl) {
  let url = job.media_url;
  let redirectStatus = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isInstagramMediaUrl(url)) {
      const source = instagramOriginDetail(job.media_url);
      const rejected = instagramOriginDetail(url);
      failure('media_redirect_host_refused', {
        host_class: instagramHostClass(url), hop, ...(redirectStatus === null ? {} : { status: redirectStatus }),
        source_origin_class: source.origin, source_path_class: source.path,
        rejected_origin_class: rejected.origin, rejected_path_class: rejected.path,
      });
    }
    let response;
    try {
      response = await fetchImpl(url, { method: 'GET', redirect: 'manual' });
    } catch {
      failure('media_download_unreachable');
    }
    if (response.status >= 300 && response.status < 400) {
      redirectStatus = response.status;
      const next = response.headers.get('location');
      if (!next) failure('media_download_failed', { status: response.status, host_class: instagramHostClass(url), hop });
      try { url = new URL(next, url).href; } catch { failure('media_source_invalid', { status: response.status, hop }); }
      continue;
    }
    if (response.status === 403 || response.status === 404 || response.status === 410) {
      failure('media_source_expired', { status: response.status, host_class: instagramHostClass(url), hop });
    }
    if (!response.ok) failure('media_download_failed', { status: response.status, host_class: instagramHostClass(url), hop });
    return { buffer: await readBounded(response), mime: mimeOf(response) };
  }
  failure('media_redirect_limit');
}

// Validate the actual container, not the provider's MIME alone. Preserve
// original bytes, with canonical audio MIME/extension for private playback.
export function sniffAudio(buffer, declared) {
  const b = new Uint8Array(buffer,0,Math.min(32,buffer.byteLength));
  const ascii = (start,count) => String.fromCharCode(...b.slice(start,start+count));
  if (b.length>=4 && ascii(0,4)==='OggS') return {mime:'audio/ogg',ext:'ogg'};
  if (b.length>=12 && ascii(4,4)==='ftyp') return {mime:'audio/mp4',ext:'m4a'};
  if (b.length>=12 && ascii(0,4)==='RIFF' && ascii(8,4)==='WAVE') return {mime:'audio/wav',ext:'wav'};
  if (ascii(0,6)==='#!AMR\n'||ascii(0,9)==='#!AMR-WB\n') return {mime:'audio/amr',ext:'amr'};
  if (b.length>=3 && ascii(0,3)==='ID3') return {mime:'audio/mpeg',ext:'mp3'};
  if (b.length>=2 && b[0]===255 && (b[1]&0xe0)===0xe0) {
    if (declared==='audio/aac' && (b[1]&0xf6)===0xf0) return {mime:'audio/aac',ext:'aac'};
    if (declared==='audio/mpeg' && (b[1]&0x06)!==0) return {mime:'audio/mpeg',ext:'mp3'};
  }
  return null;
}

async function uploadMedia(supabase, path, buffer, mime, fetchImpl) {
  if (!/^artists\/[0-9a-f-]{36}\/messages\/[0-9a-f-]{36}\.(jpg|png|webp|ogg|m4a|mp3|aac|amr|wav)$/.test(path)) {
    failure('media_job_invalid');
  }
  let response;
  try {
    response = await fetchImpl(`${supabase.url}/storage/v1/object/${MEDIA_BUCKET}/${path}`, {
      method: 'POST',
      headers: {
        ...supabase.authHeaders,
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=0, no-store',
        'x-upsert': 'true',
      },
      body: buffer,
      redirect: 'manual',
    });
  } catch {
    failure('media_storage_unreachable');
  }
  if (!response.ok) failure('media_storage_failed');
}

async function readStoredAudio(db, job, path, fetchImpl) {
  if (!['ogg','m4a','mp3','aac','amr','wav'].some(ext=>path===mediaPath(job,ext))) failure('media_job_invalid');
  let response;
  try {
    response=await fetchImpl(`${db.url}/storage/v1/object/authenticated/${MEDIA_BUCKET}/${path}`,{
      method:'GET',headers:db.authHeaders,redirect:'manual',
    });
  } catch { failure('media_storage_unreachable'); }
  if (!response.ok) failure('media_storage_failed');
  const buffer=await readBounded(response);
  const audio=sniffAudio(buffer,mimeOf(response));
  if (!audio||path!==mediaPath(job,audio.ext)) failure('media_type_invalid');
  return buffer;
}

function stageAudio(db, job, workerId, path=null) {
  if (!workerId) failure('media_job_invalid');
  return db.rpc('service_stage_communication_audio',{
    p_job_id:job.job_id,p_worker_id:workerId,p_media_path:path,
  });
}

/** One leased job. Store original audio before inference, and reuse the
 * durable checkpoint on a transient retry instead of fetching it again. */
export async function processMediaJob(env, supabase, raw, fetchImpl = fetch, workerId = null) {
  const job = validateJob(raw);
  const download=()=>job.channel === 'whatsapp'
    ? downloadWhatsapp(env,job,fetchImpl) : downloadInstagram(job,fetchImpl);

  if (job.kind === 'image') {
    const {buffer}=await download();
    const image=sniffImage(buffer);
    if (!image) failure('media_type_invalid');
    const path=mediaPath(job,image.ext);
    await uploadMedia(supabase,path,buffer,image.mime,fetchImpl);
    return {media_path:path};
  }

  let stage=await stageAudio(supabase,job,workerId);
  let buffer;
  if (stage?.media_path) {
    if (typeof stage.transcript==='string' && stage.transcript.trim()) return {transcript:stage.transcript};
    buffer=await readStoredAudio(supabase,job,stage.media_path,fetchImpl);
  } else {
    const media=await download();
    if (media.mime && media.mime!=='application/octet-stream' && !AUDIO_MIME.has(media.mime)) failure('media_type_invalid');
    const audio=sniffAudio(media.buffer,media.mime);
    if (!audio) failure('media_type_invalid');
    buffer=media.buffer;
    const path=mediaPath(job,audio.ext);
    await uploadMedia(supabase,path,buffer,audio.mime,fetchImpl);
    stage=await stageAudio(supabase,job,workerId,path);
    if (stage?.media_path!==path) failure('media_storage_failed');
    if (typeof stage.transcript==='string' && stage.transcript.trim()) return {transcript:stage.transcript};
  }

  if (!env?.AI || typeof env.AI.run !== 'function') failure('media_ai_missing');
  let result;
  try {
    result=await env.AI.run(MODEL,{audio:bufferToBase64(buffer),task:'transcribe'});
  } catch { failure('media_inference_failed'); }
  const transcript=typeof result?.text==='string'?result.text.trim():'';
  if (!transcript||transcript.length>4096) failure('media_transcript_invalid');
  return {transcript};
}

export async function drainCommunicationMedia(env, {
  supabase = null,
  transferProofSupabase = null,
  fetchImpl = fetch,
  workerId = 'media-' + crypto.randomUUID().replace(/-/g, ''),
} = {}) {
  if (env?.COMMUNICATION_MEDIA_ENABLED !== 'true') {
    return { skipped: true, claimed: 0, stored: 0, transcribed: 0, failed: 0, unrecorded: 0 };
  }
  if (env?.VISHAR_ENVIRONMENT !== 'production') failure('media_environment_invalid');
  const db = supabase || createSupabaseClient(env);
  const rows = await db.rpc('service_claim_communication_media', {
    p_worker_id: workerId, p_limit: 3, p_lease_seconds: 180,
  });
  if (!Array.isArray(rows) || rows.length > 3) failure('media_claim_invalid');

  const outcome = { skipped: false, claimed: rows.length, stored: 0, transcribed: 0, failed: 0, unrecorded: 0 };
  for (const raw of rows) {
    let result = null;
    let errorCode = null;
    try {
      result = await processMediaJob(env, db, raw, fetchImpl, workerId);
    } catch (error) {
      errorCode = safeCode(error);
      // Preserve the actual first failure before the recovery RPC replaces the
      // queue's error_code. Never emit source links, identities, or body text.
      if (raw?.channel === 'instagram' && (raw.kind === 'audio' || raw.kind === 'image')) {
        const diagnostic = error instanceof CommunicationMediaError ? error.diagnostic : null;
        console.warn('instagram media download outcome', JSON.stringify({
          kind: raw.kind, code: errorCode, ...(diagnostic || {}),
        }));
      }
    }
    try {
      await db.rpc('service_complete_communication_media', {
        p_job_id: raw?.job_id,
        p_worker_id: workerId,
        p_media_path: result?.media_path ?? null,
        p_transcript: result?.transcript ?? null,
        p_error_code: errorCode,
        p_retry: errorCode ? !FINAL_CODES.has(errorCode) : true,
      });
      if (result?.media_path) {
        outcome.stored += 1;
        // Dormant by default: requires both TRANSFER_PROOF_VISION_ENABLED=true
        // and TRANSFER_PROOF_VISION_CLEARED=true. Enqueues a durable idempotent
        // job only for stored inbound contact images; never fails the media job.
        if (raw?.kind === 'image' && isTransferProofVisionActive(env)) {
          try {
            const proofDb = transferProofSupabase || createTransferProofSupabaseClient(env, fetchImpl);
            const enqueued = await proofDb.rpc('service_enqueue_transfer_proof_job', {
              p_message_id: raw.message_id,
              p_activated_at: transferProofActivationCutoff(env),
            });
            if (enqueued?.queued === true) {
              outcome.transfer_proof_enqueued = (outcome.transfer_proof_enqueued ?? 0) + 1;
            }
          } catch { /* best-effort: claim sweep reconciles missed enqueues */ }
        }
      }
      else if (result?.transcript) outcome.transcribed += 1;
      else outcome.failed += 1;
    } catch {
      outcome.unrecorded += 1;
    }
  }
  return outcome;
}

/**
 * Webhook side: queue a source after the message is recorded. Media is best
 * effort, so a refusal (for example an echo the CRM chose not to record) never
 * fails the provider delivery. The source itself is never logged.
 */
export async function queueCommunicationMedia(supabase, args) {
  try {
    await supabase.rpc('service_queue_communication_media', {
      p_artist_id: args.artistId,
      p_channel: args.channel,
      p_integration_key: args.integrationKey,
      p_provider_message_id: args.providerMessageId,
      p_kind: args.kind,
      p_media_id: args.mediaId ?? null,
      p_media_url: args.mediaUrl ?? null,
      p_caption: args.caption ?? null,
    });
    return true;
  } catch (error) {
    console.warn('communication media not queued', JSON.stringify({
      channel: args.channel, kind: args.kind, code: error?.code || 'media_queue_failed',
    }));
    return false;
  }
}

export const __testing = { FINAL_CODES, MODEL, safeCode, downloadInstagram, readBounded };
