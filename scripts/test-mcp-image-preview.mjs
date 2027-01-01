// Synthetic images only. The codecs are the pinned packages the Worker bundles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import jpegDecoderFactory from '@jsquash/jpeg/codec/dec/mozjpeg_dec.js';
import jpegEncoderFactory from '@jsquash/jpeg/codec/enc/mozjpeg_enc.js';
import webpDecoderFactory from '@jsquash/webp/codec/dec/webp_dec.js';
import { createImagePreviewer, PREVIEW_LIMITS } from '../workers/lib/mcp-image-preview.js';
import { handlePluginMcpRequest, PRIVATE_IMAGE_TOOL, PRIVATE_IMAGE_PREVIEW_TOOL } from '../workers/lib/mcp-plugin-server.js';
import { createImageLease } from '../workers/lib/mcp-private-image-read.js';
import { MCP_PROTOCOL_VERSION } from '../workers/lib/mcp-server.js';

const require = createRequire(import.meta.url);
const wasm = name => new WebAssembly.Module(fs.readFileSync(require.resolve(name)));
const previewer = createImagePreviewer({
  jpegDecoder: { factory: jpegDecoderFactory, module: wasm('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm') },
  jpegEncoder: { factory: jpegEncoderFactory, module: wasm('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm') },
  webpDecoder: { factory: webpDecoderFactory, module: wasm('@jsquash/webp/codec/dec/webp_dec.wasm') },
});

// Noise compresses badly, which is the worst case for the output bound.
const noise = (width, height, channels) => {
  const data = Buffer.alloc(width * height * channels);
  for (let i = 0, state = 2463534242; i < data.length; i++) {
    state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
    data[i] = state & 255;
  }
  return sharp(data, { raw: { width, height, channels } });
};
const flat = (width, height, background) => sharp({ create: { width, height, channels: background.alpha === undefined ? 3 : 4, background } });
const decoded = result => sharp(Buffer.from(result.image.data, 'base64'));
const pixel = async (result, x, y) => {
  const { data, info } = await decoded(result).raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
};
const close = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 6, `${actual} != ${expected}`));
const make = (bytes, mime, maxBytes = 1048576) => previewer(new Uint8Array(bytes), mime, { maxBytes });
const refused = (bytes, mime, reason) => assert.rejects(make(bytes, mime), e => e.code === 'preview_unavailable' && e.reason === reason);

test('previews are bounded, proportional and keep orientation, alpha and colour honest', async () => {
  for (const [mime, bytes] of [
    ['image/png', await noise(1800, 900, 3).png().toBuffer()],
    ['image/jpeg', await noise(1800, 900, 3).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer()],
    ['image/webp', await noise(1800, 900, 3).webp({ lossless: true }).toBuffer()],
  ]) {
    assert.ok(bytes.length > 1048576, mime);
    const result = await make(bytes, mime);
    const meta = await decoded(result).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(Math.max(meta.width, meta.height) <= 1280);
    assert.equal(meta.width, meta.height * 2);
    assert.deepEqual(result.source, { width: 1800, height: 900 });
    assert.equal(result.preview.byte_size, Buffer.from(result.image.data, 'base64').length);
    assert.ok(result.image.data.length + PREVIEW_LIMITS.envelopeBytes <= PREVIEW_LIMITS.resultBytes);
  }
  // Exact colour through the own PNG reader, every row filter and colour type.
  for (const [input, expected] of [
    [flat(40, 20, { r: 200, g: 40, b: 10 }).png({ adaptiveFiltering: true }), [200, 40, 10]],
    [flat(40, 20, { r: 200, g: 40, b: 10 }).png({ palette: true }), [200, 40, 10]],
    [flat(40, 20, { r: 90, g: 90, b: 90 }).toColourspace('b-w').png(), [90, 90, 90]],
    [flat(40, 20, { r: 0, g: 0, b: 0, alpha: 0 }).png(), [255, 255, 255]],
  ]) {
    const result = await make(await input.toBuffer(), 'image/png');
    close(await pixel(result, 20, 10), expected);
    assert.equal(result.preview.width, 40, 'no enlargement');
  }
  assert.equal((await make(await flat(8, 8, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer(), 'image/png')).alpha_flattened, 'white');
  // EXIF orientation 6: the preview is upright and the metadata itself is gone.
  const turned = await make(await flat(40, 20, { r: 10, g: 10, b: 10 }).jpeg().withMetadata({ orientation: 6 }).toBuffer(), 'image/jpeg');
  assert.deepEqual([turned.preview.width, turned.preview.height, turned.source.width], [20, 40, 20]);
  assert.equal((await decoded(turned).metadata()).orientation, undefined);
  const wide = await flat(40, 20, { r: 200, g: 40, b: 10 }).withIccProfile('p3').jpeg().toBuffer();
  const kept = await make(wide, 'image/jpeg');
  assert.equal(kept.color_profile, 'preserved');
  assert.deepEqual((await decoded(kept).metadata()).icc, (await sharp(wide).metadata()).icc);
});

test('unsafe, unsupported and damaged images are refused', async () => {
  const png = await flat(64, 64, { r: 1, g: 2, b: 3 }).png().toBuffer();
  const bomb = Buffer.from(png); bomb.writeUInt32BE(4096, 16); bomb.writeUInt32BE(4096, 20);
  await refused(bomb, 'image/png', 'dimensions_exceed_limit');
  const inflated = Buffer.from(png); inflated.writeUInt32BE(8, 20);
  await refused(inflated, 'image/png', 'decode_failed');
  await refused(png.subarray(0, 60), 'image/png', 'decode_failed');
  const jpeg = await noise(64, 64, 3).jpeg().toBuffer();
  await refused(jpeg.subarray(0, jpeg.length - 40), 'image/jpeg', 'decode_failed');
  await refused(await flat(16, 16, { r: 1, g: 2, b: 3 }).toColourspace('cmyk').jpeg().toBuffer(), 'image/jpeg', 'unsupported_format');
  await refused(await flat(2600, 2000, { r: 1, g: 2, b: 3 }).jpeg({ progressive: true }).toBuffer(), 'image/jpeg', 'dimensions_exceed_limit');
  await refused(await flat(16, 16, { r: 1, g: 2, b: 3 }).png({ progressive: true }).toBuffer(), 'image/png', 'unsupported_format');
  await refused(png, 'image/gif', 'unsupported_format');
  // An ordinary 12 MP phone photo is over the memory budget and is refused.
  const phone = flat(4032, 3024, { r: 1, g: 2, b: 3 });
  await refused(await phone.clone().jpeg().toBuffer(), 'image/jpeg', 'dimensions_exceed_limit');
  await refused(await phone.clone().webp().toBuffer(), 'image/webp', 'dimensions_exceed_limit');
});

const HOST = 'mcp.example.test', SUPABASE = 'https://exampleproject.supabase.co';
const USER = '11111111-1111-4111-8111-111111111111', CLIENT = 'plugin-client-1234567890';
const PARENT = '22222222-2222-4222-8222-222222222222', IMAGE = '33333333-3333-4333-8333-333333333333';
const b = v => Buffer.from(JSON.stringify(v)).toString('base64url');
const TOKEN = b({ alg: 'RS256' }) + '.' + b({ iss: SUPABASE + '/auth/v1', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600, sub: USER, client_id: CLIENT }) + '.synthetic';
const env = (override = {}) => ({
  MCP_ENABLED: 'true', MCP_PLUGIN_TOOLS_ENABLED: 'true', MCP_PUBLIC_HOST: HOST, MCP_PLUGIN_OAUTH_CLIENT_ID: CLIENT,
  SUPABASE_URL: SUPABASE, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_value_1234567890',
  GPT_ACTIONS_SERVICE: { fetch: () => { throw new Error('unexpected bridge'); } },
  MCP_PRIVATE_IMAGE_READ_ENABLED: 'true', MCP_PRIVATE_IMAGE_MAX_BYTES: '1048576',
  MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'true', ...override,
});
const rpc = async (e, method, params, fetcher, imagePreviewer = previewer) => {
  const headers = { 'content-type': 'application/json', 'mcp-protocol-version': MCP_PROTOCOL_VERSION, 'mcp-method': method, authorization: 'Bearer ' + TOKEN };
  if (params.name) headers['mcp-name'] = params.name;
  const request = new Request('https://' + HOST + '/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method,
    params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } }) });
  return (await (await handlePluginMcpRequest(request, e, fetcher, { imagePreviewer })).json()).result;
};

test('the tool previews only when switched on and only for the unchanged authorized object', async () => {
  const bytes = await noise(1400, 1000, 3).png().toBuffer();
  const small = await flat(40, 20, { r: 1, g: 2, b: 3 }).png().toBuffer();
  const locator = file => ({ bucket: 'communication-media', path: `artists/${USER}/messages/${IMAGE}.png`, mime_type: 'image/png',
    byte_size: file.length, object_id: PARENT, updated_at: '2026-12-12T10:00:00Z', version: '1' });
  const backend = (file, after = {}) => {
    let resolves = 0;
    return async url => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: USER });
      if (url.endsWith('/rpc/gpt_resolve_private_image')) return Response.json({ ...locator(file), ...(resolves++ ? after : {}) });
      return new Response(file, { headers: { 'content-type': 'image/png' } });
    };
  };
  const view = (e, file, args = {}, after) => rpc(e, 'tools/call',
    { name: 'crm_view_original_image', arguments: { source: 'message', parent_id: PARENT, image_id: IMAGE, ...args } }, backend(file, after));
  const error = result => (assert.equal(result.isError, true), assert.equal(result.content.length, 1), JSON.parse(result.content[0].text).error);

  const result = await view(env(), bytes);
  assert.equal(result.isError, false);
  assert.deepEqual(result.content.map(c => c.type), ['image']);
  assert.equal(result.content[0].mimeType, 'image/jpeg');
  const meta = result._meta['vishar/imageRepresentation'];
  assert.equal(meta.representation, 'preview');
  assert.deepEqual(meta.source, { mime_type: 'image/png', byte_size: bytes.length, width: 1400, height: 1000 });
  assert.ok(!/artists|messages\/|https:/.test(JSON.stringify(meta)), 'no path or URL');
  assert.ok(JSON.stringify(result).length <= PREVIEW_LIMITS.resultBytes);

  const original = await view(env(), small);
  assert.equal(original._meta['vishar/imageRepresentation'].representation, 'original');
  assert.equal(original.content[0].data, small.toString('base64'));

  assert.equal(error(await view(env(), bytes, { representation: 'original' })), 'image_too_large');
  const off = env({ MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'false' });
  assert.equal(error(await view(off, bytes)), 'image_too_large');
  assert.equal(error(await view(off, bytes, { representation: 'auto' })), 'invalid_argument');
  assert.deepEqual((await view(off, small)).content, [{ type: 'image', mimeType: 'image/png', data: small.toString('base64') }]);
  assert.equal(error(await view(env(), bytes, {}, { version: '2' })), 'image_unavailable');
  assert.equal(error(await view(env(), bytes.subarray(0, bytes.length - 20))), 'preview_unavailable');

  const offered = async e => (await rpc(e, 'tools/list', {})).tools.find(t => t.name === 'crm_view_original_image');
  assert.deepEqual(await offered(off), PRIVATE_IMAGE_TOOL);
  assert.deepEqual(await offered(env()), PRIVATE_IMAGE_PREVIEW_TOOL);
});

test('one large image per isolate: the second is refused before any download', async (t) => {
  const large = await noise(1400, 1000, 3).png().toBuffer();
  const small = await flat(40, 20, { r: 1, g: 2, b: 3 }).png().toBuffer();
  const gate = () => { let open; const wait = new Promise(resolve => { open = resolve; }); return { wait, open }; };
  const run = (file, { previewWith = previewer, storage = async () => {} } = {}) => {
    const seen = { downloads: 0 };
    const result = rpc(env(), 'tools/call', { name: 'crm_view_original_image', arguments: { source: 'message', parent_id: PARENT, image_id: IMAGE } }, async (url) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: USER });
      if (url.endsWith('/rpc/gpt_resolve_private_image')) return Response.json({ bucket: 'communication-media',
        path: `artists/${USER}/messages/${IMAGE}.png`, mime_type: 'image/png', byte_size: file.length, object_id: PARENT, updated_at: '2026-12-12T10:00:00Z', version: '1' });
      seen.downloads++;
      await storage();
      return new Response(file, { headers: { 'content-type': 'image/png' } });
    }, previewWith);
    return { result, seen };
  };
  const code = result => result.isError ? JSON.parse(result.content[0].text).error : 'ok';

  // Held from before the download, through encoding and result serialization.
  const encoding = gate(), started = gate();
  let heldWhileSerializing = false;
  const first = run(large, { previewWith: async (...args) => {
    started.open();
    await encoding.wait;
    const made = await previewer(...args);
    made.image.toJSON = function () {
      assert.throws(() => createImageLease().acquire(), e => e.code === 'image_busy');
      heldWhileSerializing = true;
      return { type: this.type, mimeType: this.mimeType, data: this.data };
    };
    return made;
  } });
  await started.wait;
  // Age alone never frees a holder that is still working.
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 2 * 60_000);
  const second = run(large);
  const refusal = await second.result;
  assert.equal(code(refusal), 'image_busy');
  assert.equal(second.seen.downloads, 0);
  assert.ok(!/artists|messages\/|https:|byte_size/.test(JSON.stringify(refusal)));
  assert.equal(code(await run(small).result), 'ok', 'small reads are not serialized');
  encoding.open();
  assert.equal(code(await first.result), 'ok');
  assert.ok(heldWhileSerializing);

  // Released after a failed or aborted download, and after a refused preview.
  assert.equal(code(await run(large, { storage: async () => { throw new DOMException('cancelled', 'AbortError'); } }).result), 'image_unavailable');
  assert.equal(code(await run(large.subarray(0, large.length - 20)).result), 'preview_unavailable');
  assert.equal(code(await run(large).result), 'ok');
});

test('a stored JPEG copy leaves the tool in the same result shape as a small original', async () => {
  const small = await flat(40, 20, { r: 1, g: 2, b: 3 }).jpeg().toBuffer();
  const copy = await flat(64, 32, { r: 4, g: 5, b: 6 }).jpeg().toBuffer();
  const digest = createHash('sha256').update(copy).digest('hex');
  const locator = byteSize => ({ bucket: 'crm-files', path: `clients/${USER}/enquiries/${PARENT}/references/${IMAGE}.jpg`,
    mime_type: 'image/jpeg', byte_size: byteSize, object_id: PARENT, updated_at: '2026-12-12T10:00:00Z', version: '1' });
  const derivative = { algorithm: 'jpeg-wasm-v1', bucket: 'crm-files', mime_type: 'image/jpeg', byte_size: copy.length,
    path: `mcp-enquiry-previews/${IMAGE}/${PARENT}/jpeg-wasm-v1/${digest}.jpg`, object_id: USER,
    updated_at: '2026-12-12T10:00:00Z', sha256: digest };
  const view = (byteSize, body) => rpc(env({ MCP_PRIVATE_IMAGE_PREVIEW_ENABLED: 'false', MCP_PRIVATE_STORED_DERIVATIVE_ENABLED: 'true' }),
    'tools/call', { name: 'crm_view_original_image', arguments: { source: 'enquiry', parent_id: PARENT, image_id: IMAGE } }, async url => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: USER });
      if (url.endsWith('/rpc/gpt_resolve_private_image')) return Response.json(locator(byteSize));
      if (url.endsWith('/rpc/gpt_resolve_stored_enquiry_derivative')) return Response.json(derivative);
      return new Response(body, { headers: { 'content-type': 'image/jpeg' } });
    });
  const original = await view(small.length, small);
  const stored = await view(1_400_000, copy);
  const image = bytes => ({ type: 'image', mimeType: 'image/jpeg', data: bytes.toString('base64') });
  assert.deepEqual(original.content, [image(small)]);
  assert.deepEqual(stored, { ...original, content: [image(copy)] });
});
