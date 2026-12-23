import test from 'node:test';
import assert from 'node:assert/strict';
import { originalImageContent, McpImageContentError } from '../workers/lib/mcp-image-content.js';

// Synthetic tiny PNG; no client data.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
const response = (bytes = png, headers = {}, status = 200) => new Response(bytes, {
  status, headers: { 'content-type': 'image/png', ...headers },
});
const rejects = (promise, code) => assert.rejects(promise, e =>
  e instanceof McpImageContentError && e.code === code && e.message === 'The original CRM image is unavailable.');

test('native MCP image item preserves exact bytes, with no text or URL', async () => {
  const image = await originalImageContent(response());
  assert.deepEqual(Object.keys(image).sort(), ['data','mimeType','type']);
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(image.data, 'base64'), png);
});
test('handles a valid exact content length', async () => {
  assert.equal((await originalImageContent(response(png, {'content-length': String(png.length)}))).data, png.toString('base64'));
});
test('rejects private read failure and redirect with same safe error', async () => {
  for (const status of [302, 401, 403, 404, 500]) await rejects(originalImageContent(response('private details', {}, status)), 'image_unavailable');
});
test('rejects HTML, SVG and non-image types', async () => {
  for (const mime of ['text/html','image/svg+xml','application/octet-stream']) await rejects(originalImageContent(response(png, {'content-type':mime})), 'image_type_invalid');
});
test('rejects a declared image with a different signature', async () => {
  await rejects(originalImageContent(response(png, {'content-type':'image/jpeg'})), 'image_type_invalid');
  await rejects(originalImageContent(response('not an image')), 'image_type_invalid');
});
test('declared oversize is rejected before reading', async () => {
  await rejects(originalImageContent(response(png, {'content-length':'1000'}), {maxBytes:100}), 'image_too_large');
});
test('actual oversize without declared length is rejected', async () => {
  await rejects(originalImageContent(response(), {maxBytes:10}), 'image_too_large');
});
test('stream cancellation on overflow, including understated length', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(8)); },
    cancel() { cancelled = true; },
  });
  await rejects(originalImageContent(response(stream, {'content-length':'2'}), {maxBytes:10}), 'image_too_large');
  assert.equal(cancelled, true);
});
test('empty, truncated, understated and malformed lengths fail', async () => {
  await rejects(originalImageContent(response(new Uint8Array())), 'image_length_invalid');
  for (const length of ['1','1000','1x','-1']) await rejects(originalImageContent(response(png, {'content-length':length})), 'image_length_invalid');
});
test('stream failures do not leak upstream detail', async () => {
  const stream = new ReadableStream({pull(c) { c.error(new Error('private upstream detail')); }});
  await rejects(originalImageContent(response(stream)), 'image_unavailable');
});
test('invalid cap cannot disable bounding', async () => {
  for (const maxBytes of [0,-1,Infinity,8388609,1.5]) await rejects(originalImageContent(response(), {maxBytes}), 'image_limit_invalid');
});
test('multi-chunk encoding preserves every byte', async () => {
  const bytes = Buffer.concat([png, Buffer.alloc(20000, 0xab)]);
  const stream = new ReadableStream({start(c) { c.enqueue(bytes.subarray(0, 3)); c.enqueue(bytes.subarray(3, 8201)); c.enqueue(bytes.subarray(8201)); c.close(); }});
  assert.deepEqual(Buffer.from((await originalImageContent(response(stream))).data, 'base64'), bytes);
});
