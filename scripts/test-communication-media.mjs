// Client photos and voice transcripts (specs/messages-media): synthetic
// providers only, no network, no sends.
import assert from 'node:assert/strict';
import {
  __testing, CommunicationMediaError, drainCommunicationMedia, isInstagramMediaUrl,
  mediaPath, processMediaJob, queueCommunicationMedia, sniffImage, validateJob,
} from '../workers/lib/communication-media.js';
import { imageCaption, normaliseEcho } from '../workers/lib/whatsapp-webhook.js';
import { normaliseMessage } from '../workers/lib/instagram-webhook.js';
import { getVoiceAttachment } from '../workers/lib/instagram.js';

const ARTIST = 'a1111111-1111-4111-8111-111111111111';
const OTHER = 'a2222222-2222-4222-8222-222222222222';
const JOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MESSAGE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const AUDIO = new Uint8Array([0,0,0,24,102,116,121,112,77,52,65,32,0,0,0,0,1,2,3,4]);

let modelCalls = 0;
const env = {
  VISHAR_ENVIRONMENT: 'production',
  COMMUNICATION_MEDIA_ENABLED: 'true',
  ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION: JSON.stringify({
    artistId: ARTIST, integrationKey: 'vladimir-production',
    phoneNumberId: '100000000001', accessToken: 'synthetic-test-token',
  }),
  AI: {
    async run(model, input) {
      modelCalls += 1;
      assert.equal(model, '@cf/openai/whisper-large-v3-turbo');
      assert.equal(input.task, 'transcribe');
      return { text: ' Can we move to Friday? ' };
    },
  },
};
const supabase = { url: 'https://db.example.test', authHeaders: { apikey: 'synthetic-service-key' } };
const waJob = {
  job_id: JOB, message_id: MESSAGE, artist_id: ARTIST, channel: 'whatsapp',
  integration_key: 'vladimir-production', kind: 'image', media_id: '123456789012', media_url: null,
};
const igJob = {
  ...waJob, channel: 'instagram', integration_key: 'vladimir-instagram', media_id: null,
  media_url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1&signature=x',
};

// ------------------------------------------------------------- pure checks
assert.deepEqual(sniffImage(JPEG.buffer), { mime: 'image/jpeg', ext: 'jpg' });
assert.deepEqual(sniffImage(PNG.buffer), { mime: 'image/png', ext: 'png' });
assert.deepEqual(sniffImage(WEBP.buffer), { mime: 'image/webp', ext: 'webp' });
assert.equal(sniffImage(new TextEncoder().encode('<svg onload=x>').buffer), null, 'SVG and HTML are never images');
assert.equal(mediaPath(waJob, 'jpg'), `artists/${ARTIST}/messages/${MESSAGE}.jpg`);

for (const bad of [
  'http://lookaside.fbsbx.com/x', 'https://evil.example/x', 'https://lookaside.fbsbx.com.evil.test/x',
  'https://user:pw@scontent.cdninstagram.com/x', 'https://scontent.cdninstagram.com:8443/x', 'https://fbcdn.net.evil/x',
]) assert.equal(isInstagramMediaUrl(bad), false, bad);
for (const good of ['https://lookaside.fbsbx.com/ig?x=1', 'https://scontent-lhr8-1.cdninstagram.com/v/1.jpg',
  'https://video.xx.fbcdn.net/v/1.mp4']) assert.equal(isInstagramMediaUrl(good), true, good);

assert.throws(() => validateJob({ ...waJob, media_url: igJob.media_url }), CommunicationMediaError);
assert.throws(() => validateJob({ ...igJob, media_url: 'https://evil.example/x' }), CommunicationMediaError);
assert.throws(() => validateJob({ ...waJob, kind: 'video' }), CommunicationMediaError);

assert.equal(imageCaption({ caption: '  Forearm, this size  ' }), 'Forearm, this size');
assert.equal(imageCaption({ caption: '   ' }), null);
assert.equal(imageCaption({ caption: 'x'.repeat(4097) }), null);

// -------------------------------------------------- webhook normalisation
const echo = normaliseEcho({
  to: '447700900404', id: 'wamid.SYNTHETICECHOIMAGE1', timestamp: '1764800000', type: 'image',
  image: { id: '987654321098', caption: 'Sketch v2' },
});
assert.equal(echo.mediaId, '987654321098');
assert.equal(echo.caption, 'Sketch v2');
assert.equal(echo.body, null, 'the caption never goes through the intake body');
const textEcho = normaliseEcho({ to: '447700900404', id: 'wamid.SYNTHETICECHOTEXT01', timestamp: '1764800000',
  type: 'text', text: { body: 'hello' } });
assert.equal(textEcho.mediaId, null);

const igImage = normaliseMessage({ mid: 'aWdfZAGSYNTHETICIMAGE0001', attachments: [
  { type: 'image', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=2' } }] });
assert.equal(igImage.messageType, 'image');
assert.equal(igImage.mediaUrl, 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=2');
assert.deepEqual(igImage.attachments, [{ type: 'image' }], 'the CDN URL is not stored on the message');
const igReel = normaliseMessage({ mid: 'aWdfZAGSYNTHETICREEL00001', attachments: [
  { type: 'ig_reel', payload: { url: 'https://lookaside.fbsbx.com/reel' } }] });
assert.equal(igReel.mediaUrl, null, 'Reels stay chips');
const igForeign = normaliseMessage({ mid: 'aWdfZAGSYNTHETICIMAGE0002', attachments: [
  { type: 'image', payload: { url: 'https://evil.example/x.jpg' } }] });
assert.equal(igForeign.mediaUrl, null, 'a non-Meta URL is never queued');

// ------------------------------------------------------ WhatsApp photo
const calls = [];
const waFetch = async (url, init) => {
  calls.push({ url, init });
  if (url.startsWith('https://graph.facebook.com/')) {
    assert.equal(init.headers.Authorization, 'Bearer synthetic-test-token');
    assert.equal(init.redirect, 'manual');
    return Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp?sig=1', mime_type: 'image/jpeg', file_size: JPEG.byteLength });
  }
  if (url.startsWith('https://lookaside.fbsbx.com/')) {
    assert.equal(init.headers.Authorization, 'Bearer synthetic-test-token');
    return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
  }
  if (url.startsWith('https://db.example.test/storage/v1/object/communication-media/')) {
    assert.equal(url, `https://db.example.test/storage/v1/object/communication-media/artists/${ARTIST}/messages/${MESSAGE}.jpg`);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'image/jpeg', 'the sniffed type, not the declared one');
    assert.equal(init.headers.apikey, 'synthetic-service-key');
    return new Response('{}', { status: 200 });
  }
  throw new Error('unexpected fetch ' + url);
};
assert.deepEqual(await processMediaJob(env, supabase, waJob, waFetch),
  { media_path: `artists/${ARTIST}/messages/${MESSAGE}.jpg` });
assert.equal(calls.length, 3);

await assert.rejects(processMediaJob(env, supabase, { ...waJob, artist_id: OTHER }, waFetch),
  (error) => error.name === 'WhatsappAudioError' || error instanceof CommunicationMediaError,
  'another artist\'s job cannot use this binding');

const htmlFetch = async (url) => url.startsWith('https://graph.facebook.com/')
  ? Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp?sig=1', mime_type: 'image/jpeg', file_size: 20 })
  : new Response('<html>not an image</html>', { headers: { 'content-type': 'image/jpeg' } });
await assert.rejects(processMediaJob(env, supabase, waJob, htmlFetch),
  (error) => error.code === 'media_type_invalid');

const hugeFetch = async (url) => url.startsWith('https://graph.facebook.com/')
  ? Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp?sig=1', mime_type: 'image/jpeg', file_size: 9 * 1024 * 1024 })
  : new Response(JPEG);
await assert.rejects(processMediaJob(env, supabase, waJob, hugeFetch), (error) => error.code === 'media_too_large');

// ----------------------------------------------- Instagram photo and voice
const igCalls = [];
const igFetch = async (url, init) => {
  igCalls.push(url);
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers?.Authorization, undefined, 'no token is sent to the CDN');
  if (url.startsWith('https://lookaside.fbsbx.com/')) {
    return new Response(null, { status: 302, headers: { location: 'https://scontent-lhr8-1.cdninstagram.com/v/1.png' } });
  }
  if (url.startsWith('https://scontent-lhr8-1.cdninstagram.com/')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  if (url.includes('/storage/v1/object/communication-media/')) {
    assert.ok(url.endsWith(`${MESSAGE}.png`));
    return new Response('{}');
  }
  throw new Error('unexpected fetch ' + url);
};
assert.deepEqual(await processMediaJob(env, supabase, igJob, igFetch),
  { media_path: `artists/${ARTIST}/messages/${MESSAGE}.png` });

const evilRedirect = async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x.png' } });
await assert.rejects(processMediaJob(env, supabase, igJob, evilRedirect), (error) => error.code === 'media_redirect_host_refused' && error.diagnostic.host_class === 'other' && error.diagnostic.hop === 1 && error.diagnostic.status === 302,
  'a redirect off the Meta CDN is refused without logging the URL');
let refusedCalls = 0;
const loginRedirect = async (_url, init) => {
  refusedCalls += 1;
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers?.Authorization, undefined);
  return new Response(null, {
    status: 302, headers: { location: 'https://www.facebook.com/login.php?next=synthetic_signed_locator' },
  });
};
await assert.rejects(__testing.downloadInstagram(igJob, loginRedirect), (error) => {
  assert.equal(error.code, 'media_redirect_host_refused');
  assert.deepEqual(error.diagnostic, {
    host_class: 'facebook.com', hop: 1, status: 302,
    source_origin_class: 'meta_lookaside', source_path_class: 'ig_messaging_cdn',
    rejected_origin_class: 'facebook_www', rejected_path_class: 'login',
  });
  return true;
});
assert.equal(refusedCalls, 1, 'the refused destination must never be fetched');
const expired = async () => new Response('gone', { status: 403 });
await assert.rejects(processMediaJob(env, supabase, igJob, expired), (error) => error.code === 'media_source_expired' && error.diagnostic.status === 403 && error.diagnostic.host_class === 'fbsbx.com');

const audioPath=mediaPath(igJob,'m4a');
let storedPath=null, storedTranscript=null, upstreamCalls=0, writes=0, storedReads=0;
const voiceDb={...supabase,async rpc(name,args){
  assert.equal(name,'service_stage_communication_audio');
  assert.equal(args.p_worker_id,'voice-unit-test');
  if(args.p_media_path) { assert.equal(args.p_media_path,audioPath); storedPath=args.p_media_path; }
  return {media_path:storedPath,transcript:storedTranscript};
}};
const voiceFetch=async(url,init)=>{
  if(url.includes('/storage/v1/object/')) {
    if(init.method==='POST') {writes++;assert.equal(init.headers['Content-Type'],'audio/mp4');return new Response('{}');}
    storedReads++;return new Response(AUDIO,{headers:{'content-type':'audio/mp4'}});
  }
  upstreamCalls++;return new Response(AUDIO,{headers:{'content-type':'audio/mp4'}});
};
assert.deepEqual(await processMediaJob(env,voiceDb,{...igJob,kind:'audio'},voiceFetch,'voice-unit-test'),{transcript:'Can we move to Friday?'});
assert.equal(modelCalls,1); assert.equal(writes,1); assert.equal(upstreamCalls,1);
const failEnv={...env,AI:{async run(){throw new Error('temporary');}}};
await assert.rejects(processMediaJob(failEnv,voiceDb,{...igJob,kind:'audio'},voiceFetch,'voice-unit-test'),e=>e.code==='media_inference_failed');
assert.equal(upstreamCalls,1);assert.equal(writes,1);assert.equal(storedReads,1,'retry reads durable stored original');
storedTranscript='Can we move to Friday?';
assert.deepEqual(await processMediaJob(env,voiceDb,{...igJob,kind:'audio'},voiceFetch,'voice-unit-test'),{transcript:storedTranscript});
assert.equal(modelCalls,1,'existing transcript never invokes inference again');
storedPath=null;storedTranscript=null;
const imageAsVoice=async()=>new Response(AUDIO,{headers:{'content-type':'text/html'}});
await assert.rejects(processMediaJob(env,voiceDb,{...igJob,kind:'audio'},imageAsVoice,'voice-unit-test'),e=>e.code==='media_type_invalid');
assert.equal(modelCalls,1);
// WA now uses the same leased storage/transcribe path while provider auth
// stays artist-bound; the actual original is Ogg, not the Graph envelope.
{
 const ogg=new Uint8Array([79,103,103,83,0,0,0,1,2,3,4,5]);
 const job={...waJob,kind:'audio'};
 let path=null;
 const voiceDb={...supabase,async rpc(n,a){assert.equal(n,'service_stage_communication_audio');if(a.p_media_path) path=a.p_media_path;return {media_path:path,transcript:null};}};
 const fetchVoice=async(url,init)=>{
   if(url.startsWith('https://graph.facebook.com/')) {
     assert.equal(init.headers.Authorization,'Bearer synthetic-test-token');
     return Response.json({url:'https://lookaside.fbsbx.com/whatsapp?sig=1',mime_type:'audio/ogg',file_size:ogg.length});
   }
   if(url.startsWith('https://lookaside.fbsbx.com/')) return new Response(ogg,{headers:{'content-type':'audio/ogg'}});
   assert.equal(init.method,'POST'); assert.equal(init.headers['Content-Type'],'audio/ogg');
   assert.ok(url.endsWith('.ogg'));return new Response('{}');
 };
 const before=modelCalls;
 assert.deepEqual(await processMediaJob(env,voiceDb,job,fetchVoice,'voice-unit-wa'),{transcript:'Can we move to Friday?'});
 assert.equal(path,mediaPath(job,'ogg'));assert.equal(modelCalls,before+1);
}

// The Instagram recovery lookup accepts only the exact original message and
// the same sender/recipient account pair. Never send the token to the CDN.
{
 const messageId='ig_mid_SYNTHETIC_VOICE',accountId='17841400000000431',contactId='17840000000000431';
 const opts={messageId,accountId,contactId,accessToken:'synthetic-test-token'};
 const provider={id:messageId,from:{id:contactId},to:{data:[{id:accountId}]},attachments:{data:[{file_url:'https://lookaside.fbsbx.com/voice?signature=x'}]}};
 const fake=async(url,init)=>{assert.ok(url.startsWith('https://graph.instagram.com/v25.0/'));assert.equal(init.redirect,'manual');assert.equal(init.headers.Authorization,'Bearer synthetic-test-token');return Response.json(provider);};
 assert.equal(await getVoiceAttachment(opts,fake),provider.attachments.data[0].file_url);
 await assert.rejects(getVoiceAttachment(opts,async()=>Response.json({...provider,to:{data:[{id:'17841400000000432'}]}})),e=>e.code==='instagram_voice_identity_mismatch');
 await assert.rejects(getVoiceAttachment(opts,async()=>Response.json({...provider,attachments:{data:[]}})),e=>e.code==='instagram_voice_attachment_count');
 await assert.rejects(getVoiceAttachment(opts,async()=>Response.json({error:{message:'private-provider-body'}},{status:400})),e=>e.code==='instagram_voice_http_400'&&!e.message.includes('private-provider-body'));
 await assert.rejects(getVoiceAttachment(opts,async()=>Response.json({...provider,attachments:{data:[{}]}})),e=>e.code==='instagram_voice_unavailable');
}

// -------------------------------------------------------------- drain
const records = [];
const db = {
  ...supabase,
  async rpc(name, args) {
    records.push({ name, args });
    if (name === 'service_claim_communication_media') return [waJob, { ...igJob, job_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', media_url: 'https://evil.example/x' }];
    if (name === 'service_complete_communication_media') return { completed: true };
    throw new Error('unexpected rpc');
  },
};
const mediaWarnings=[];
const savedWarn=console.warn;
console.warn=(...args)=>mediaWarnings.push(args.join(' '));
let outcome;
try { outcome = await drainCommunicationMedia(env, { supabase: db, fetchImpl: waFetch, workerId: 'media-unit-test' }); }
finally { console.warn=savedWarn; }
assert.deepEqual(mediaWarnings,['instagram media download outcome {"kind":"image","code":"media_job_invalid"}']);
assert.deepEqual(outcome, { skipped: false, claimed: 2, stored: 1, transcribed: 0, failed: 1, unrecorded: 0 });
assert.deepEqual(records[1].args, {
  p_job_id: JOB, p_worker_id: 'media-unit-test',
  p_media_path: `artists/${ARTIST}/messages/${MESSAGE}.jpg`, p_transcript: null, p_error_code: null, p_retry: true,
});
assert.equal(records[2].args.p_error_code, 'media_job_invalid');
assert.equal(records[2].args.p_retry, false, 'an invalid source is not retried');
assert.ok(!JSON.stringify(records).includes('synthetic-test-token'));

const disabled = await drainCommunicationMedia({ ...env, COMMUNICATION_MEDIA_ENABLED: 'false' },
  { supabase: { rpc() { throw new Error('disabled means no claims'); } } });
assert.equal(disabled.skipped, true);
await assert.rejects(drainCommunicationMedia({ ...env, VISHAR_ENVIRONMENT: 'staging' }, { supabase: db }));

// --------------------------------------------------------- queue helper
const warned = [];
const originalWarn = console.warn;
console.warn = (...args) => warned.push(args.join(' '));
const refused = await queueCommunicationMedia({ rpc: async () => { throw Object.assign(new Error('raw source https://lookaside.fbsbx.com/secret'), { code: 'database_error' }); } },
  { artistId: ARTIST, channel: 'instagram', integrationKey: 'vladimir-instagram', providerMessageId: 'aWdfZAGSYNTHETIC', kind: 'image', mediaUrl: 'https://lookaside.fbsbx.com/secret' });
console.warn = originalWarn;
assert.equal(refused, false, 'a refused queue write never fails the delivery');
assert.ok(!warned.join('').includes('lookaside'), 'the source is never logged');
assert.ok(__testing.FINAL_CODES.has('media_too_large'));

console.log('Communication media tests passed: Meta-only sources, artist-pinned WhatsApp binding, sniffed image types, private paths, bounded size, transcripts, no retries for final errors, nothing logged or sent.');

// A body with no Content-Length is cut off at the cap while streaming, and the
// reader is cancelled rather than drained.
{
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  const endless = new ReadableStream({
    pull(controller) { pulled += 1; controller.enqueue(chunk); if (pulled > 64) controller.close(); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(__testing.readBounded(new Response(endless)), (error) => error.code === 'media_too_large');
  assert.ok(pulled <= 10, `read ${pulled} MB before stopping`);
  assert.equal(cancelled, true);

  const small = await __testing.readBounded(new Response(new Uint8Array([0xff, 0xd8, 0xff, 0x00])));
  assert.equal(small.byteLength, 4);
  await assert.rejects(__testing.readBounded(new Response(new Uint8Array(0))), (error) => error.code === 'media_download_failed');
}
console.log('streamed size cap ok');
