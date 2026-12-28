// Bounded reduced preview of an already authorized CRM image. No network, no
// storage, no logging: bytes in, smaller JPEG out, or a fixed refusal.
// A Worker isolate has 128 MB shared by all its requests. Peak process growth
// for one preview, measured in Node (not a Workers guarantee), was about 60-70
// MB at these pixel limits and 100-145 MB at 4-8 megapixels.
// mcp-private-image-read.js also allows only one large image per isolate.

export const PREVIEW_LIMITS = Object.freeze({
  edge: 4096,
  pixels: Object.freeze({ png: 8_000_000, jpeg: 3_200_000, progressive: 1_300_000, webp: 3_200_000 }),
  jpegScans: 64,
  iccBytes: 16 * 1024,
  // Whole JSON-RPC result, and the room kept for everything that is not image data.
  resultBytes: 768 * 1024,
  envelopeBytes: 4 * 1024,
});
// Finite ladder: [long edge, JPEG quality].
const PASSES = Object.freeze([[1280, 80], [1280, 65], [1024, 65], [800, 55]]);

export class McpPreviewError extends Error {
  constructor(reason) {
    super('A preview of the CRM image could not be made.');
    this.name = 'McpPreviewError';
    this.code = 'preview_unavailable';
    this.reason = reason;
  }
}
function refuse(reason) { throw new McpPreviewError(reason); }

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => b[o] * 0x1000000 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const le24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const le32 = (b, o) => le24(b, o) + b[o + 3] * 0x1000000;
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

// Orientation from a TIFF block; 1 when absent.
function tiffOrientation(t) {
  if (t.length < 14) return 1;
  const little = t[0] === 0x49;
  const r16 = o => (little ? t[o] | (t[o + 1] << 8) : u16(t, o));
  const r32 = o => (little ? le32(t, o) : u32(t, o));
  const ifd = r32(4);
  if (ifd + 2 > t.length) return 1;
  for (let i = 0, n = r16(ifd); i < n && ifd + 14 + i * 12 <= t.length; i++) {
    const entry = ifd + 2 + i * 12;
    if (r16(entry) === 0x0112) {
      const value = r16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function parsePng(b) {
  if (b.length < 45 || u32(b, 0) !== 0x89504e47 || u32(b, 12) !== 0x49484452) refuse('unsupported_format');
  const info = { format: 'png', width: u32(b, 16), height: u32(b, 20), depth: b[24], color: b[25],
    orientation: 1, idat: [], palette: null, alphaTable: null, iccDeflated: null };
  if (info.depth !== 8 || ![0, 2, 3, 4, 6].includes(info.color) || b[26] || b[27] || b[28] !== 0) refuse('unsupported_format');
  let ended = false;
  for (let at = 8; at + 12 <= b.length && !ended;) {
    const size = u32(b, at), type = ascii(b, at + 4, 4);
    if (size > b.length - at - 12) refuse('decode_failed');
    const data = b.subarray(at + 8, at + 8 + size);
    if (type === 'IDAT') info.idat.push(data);
    else if (type === 'PLTE') info.palette = data;
    else if (type === 'tRNS') {
      // A transparent colour key would need its own compositing rule.
      if (info.color !== 3) refuse('unsupported_format');
      info.alphaTable = data;
    } else if (type === 'acTL') refuse('unsupported_format');
    else if (type === 'eXIf') info.orientation = tiffOrientation(data);
    else if (type === 'iCCP') {
      const name = data.indexOf(0);
      if (name < 1 || data[name + 1] !== 0) refuse('decode_failed');
      info.iccDeflated = data.subarray(name + 2);
    } else if (type === 'IEND') ended = true;
    at += size + 12;
  }
  if (!ended || !info.idat.length || (info.color === 3 && !info.palette)) refuse('decode_failed');
  return info;
}

function parseJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) refuse('unsupported_format');
  const info = { format: 'jpeg', width: 0, height: 0, orientation: 1, progressive: false, icc: [] };
  let at = 2, scans = 0, ended = false;
  while (at + 1 < b.length) {
    if (b[at] !== 0xff) { at++; continue; }
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; }
    // Stuffed byte, restart or standalone markers carry no length.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xd9) { ended = true; break; }
    if (at + 4 > b.length) break;
    const size = u16(b, at + 2);
    if (size < 2 || at + 2 + size > b.length) refuse('decode_failed');
    const data = b.subarray(at + 4, at + 2 + size);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // Baseline, extended or progressive Huffman, 8 bit, grey or YCbCr, once.
      if (marker > 0xc2 || info.width || data[0] !== 8 || ![1, 3].includes(data[5])) refuse('unsupported_format');
      info.height = u16(data, 1); info.width = u16(data, 3);
      info.progressive = marker === 0xc2; info.components = data[5];
    } else if (marker === 0xda) {
      if (++scans > PREVIEW_LIMITS.jpegScans) refuse('unsupported_format');
    } else if (marker === 0xe1 && ascii(data, 0, 6) === 'Exif\0\0') info.orientation = tiffOrientation(data.subarray(6));
    else if (marker === 0xe2 && ascii(data, 0, 12) === 'ICC_PROFILE\0') info.icc.push(b.subarray(at, at + 2 + size));
    at += 2 + size;
  }
  // A cut file would decode into grey areas that look like part of the photo.
  if (!ended || !scans || !info.width) refuse('decode_failed');
  return info;
}

function parseWebp(b) {
  if (b.length < 30 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') refuse('unsupported_format');
  if (le32(b, 4) + 8 > b.length) refuse('decode_failed');
  const info = { format: 'webp', width: 0, height: 0, orientation: 1, iccRaw: null };
  let canvas = null;
  for (let at = 12; at + 8 <= b.length;) {
    const type = ascii(b, at, 4), size = le32(b, at + 4);
    if (size > b.length - at - 8) refuse('decode_failed');
    const data = b.subarray(at + 8, at + 8 + size);
    let frame = null;
    if (type === 'VP8X') {
      if (data[0] & 0x02) refuse('unsupported_format');
      canvas = [le24(data, 4) + 1, le24(data, 7) + 1];
    } else if (type === 'ANIM' || type === 'ANMF') refuse('unsupported_format');
    else if (type === 'VP8 ') frame = [(data[6] | (data[7] << 8)) & 0x3fff, (data[8] | (data[9] << 8)) & 0x3fff];
    else if (type === 'VP8L') {
      const bits = le32(data, 1);
      frame = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    } else if (type === 'ICCP') info.iccRaw = data;
    else if (type === 'EXIF') info.orientation = tiffOrientation(ascii(data, 0, 6) === 'Exif\0\0' ? data.subarray(6) : data);
    if (frame) {
      if (info.width) refuse('unsupported_format');
      [info.width, info.height] = frame;
    }
    at += 8 + size + (size & 1);
  }
  if (!info.width || (canvas && (canvas[0] !== info.width || canvas[1] !== info.height))) refuse('decode_failed');
  return info;
}

export function parseImageHeader(bytes, mimeType) {
  const parse = { 'image/png': parsePng, 'image/jpeg': parseJpeg, 'image/webp': parseWebp }[mimeType];
  if (!parse) refuse('unsupported_format');
  return parse(bytes);
}

// Width and height as a viewer shows them.
export function displayedSize(info) {
  return info.orientation >= 5 ? [info.height, info.width] : [info.width, info.height];
}

function checkDimensions({ format, width, height, progressive }) {
  const pixels = PREVIEW_LIMITS.pixels[progressive ? 'progressive' : format];
  if (!width || !height || width > PREVIEW_LIMITS.edge || height > PREVIEW_LIMITS.edge || width * height > pixels) {
    refuse('dimensions_exceed_limit');
  }
}

// Area average, one source row at a time, so no full-size copy is needed.
// Transparency is composited onto white.
function downscaler(width, height, edge) {
  const scale = Math.min(1, edge / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const sums = new Uint32Array(w * h * 3), counts = new Uint32Array(w * h);
  const column = new Uint32Array(width);
  for (let x = 0; x < width; x++) column[x] = Math.floor(x * w / width);
  let transparent = false;
  return {
    // rgba holds one row starting at offset.
    row(y, rgba, offset = 0) {
      const base = Math.floor(y * h / height) * w;
      for (let x = 0, p = offset; x < width; x++, p += 4) {
        const at = base + column[x], alpha = rgba[p + 3];
        counts[at]++;
        for (let c = 0; c < 3; c++) {
          sums[at * 3 + c] += alpha === 255 ? rgba[p + c] : Math.round((rgba[p + c] * alpha + 255 * (255 - alpha)) / 255);
        }
        if (alpha !== 255) transparent = true;
      }
    },
    finish() {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(sums[i * 3 + c] / counts[i]);
        data[i * 4 + 3] = 255;
      }
      return { data, width: w, height: h, transparent };
    },
  };
}

function resize(image, edge) {
  if (Math.max(image.width, image.height) <= edge) return image;
  const scaler = downscaler(image.width, image.height, edge);
  for (let y = 0; y < image.height; y++) scaler.row(y, image.data, y * image.width * 4);
  return scaler.finish();
}

async function inflate(chunks, onChunk, limit) {
  let next = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (next < chunks.length) controller.enqueue(chunks[next++]);
      else controller.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate')).getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return total;
      total += value.length;
      if (total > limit) refuse('decode_failed');
      onChunk(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof McpPreviewError) throw error;
    return refuse('decode_failed');
  }
}

async function decodePng(info, edge) {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[info.color];
  const stride = info.width * channels, expected = info.height * (stride + 1);
  const scaler = downscaler(info.width, info.height, edge);
  let line = new Uint8Array(stride + 1), previous = new Uint8Array(stride + 1);
  const rgba = new Uint8Array(info.width * 4);
  let filled = 0, y = 0;
  const emit = () => {
    const filter = line[0];
    if (filter > 4) refuse('decode_failed');
    for (let i = 1; filter && i <= stride; i++) {
      const left = i > channels ? line[i - channels] : 0, up = previous[i];
      let add = left;
      if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const corner = i > channels ? previous[i - channels] : 0;
        const p = left + up - corner;
        const a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      line[i] = (line[i] + add) & 255;
    }
    for (let x = 0, i = 1, o = 0; x < info.width; x++, i += channels, o += 4) {
      if (info.color === 3) {
        const index = line[i];
        if (index * 3 + 2 >= info.palette.length) refuse('decode_failed');
        rgba[o] = info.palette[index * 3]; rgba[o + 1] = info.palette[index * 3 + 1];
        rgba[o + 2] = info.palette[index * 3 + 2]; rgba[o + 3] = info.alphaTable?.[index] ?? 255;
      } else {
        const grey = channels < 3;
        rgba[o] = line[i]; rgba[o + 1] = line[grey ? i : i + 1]; rgba[o + 2] = line[grey ? i : i + 2];
        rgba[o + 3] = info.color === 4 ? line[i + 1] : info.color === 6 ? line[i + 3] : 255;
      }
    }
    scaler.row(y++, rgba);
    [line, previous] = [previous, line];
  };
  const total = await inflate(info.idat, (chunk) => {
    for (let at = 0; at < chunk.length;) {
      const take = Math.min(stride + 1 - filled, chunk.length - at);
      line.set(chunk.subarray(at, at + take), filled);
      filled += take; at += take;
      if (filled === stride + 1) { filled = 0; emit(); }
    }
  }, expected);
  if (total !== expected) refuse('decode_failed');
  return scaler.finish();
}

// ICC bytes travel with the pixels, otherwise wide-gamut photos change colour.
async function iccSegments(info) {
  if (info.format === 'jpeg') {
    if (info.icc.reduce((n, s) => n + s.length, 0) > PREVIEW_LIMITS.iccBytes) refuse('unsupported_format');
    if (info.icc.length && info.components !== 3) refuse('unsupported_format');
    return info.icc;
  }
  let profile = info.iccRaw ?? null;
  if (info.iccDeflated) {
    const parts = [];
    const total = await inflate([info.iccDeflated], part => parts.push(part), PREVIEW_LIMITS.iccBytes);
    profile = new Uint8Array(total);
    parts.reduce((at, part) => (profile.set(part, at), at + part.length), 0);
  }
  if (!profile) return [];
  if (profile.length > PREVIEW_LIMITS.iccBytes || ascii(profile, 16, 4) !== 'RGB ') refuse('unsupported_format');
  const segment = new Uint8Array(18 + profile.length);
  segment.set([0xff, 0xe2, (profile.length + 16) >> 8, (profile.length + 16) & 255]);
  segment.set(new TextEncoder().encode('ICC_PROFILE\0'), 4);
  segment.set([1, 1], 16);
  segment.set(profile, 18);
  return [segment];
}

function orient(image, orientation) {
  if (orientation === 1) return image;
  const { data, width: w, height: h } = image;
  const [ow, oh] = orientation >= 5 ? [h, w] : [w, h];
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [dx, dy] = [null, [w - 1 - x, y], [w - 1 - x, h - 1 - y], [x, h - 1 - y],
        [y, x], [h - 1 - y, x], [h - 1 - y, w - 1 - x], [y, w - 1 - x]][orientation - 1];
      out.set(data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (dy * ow + dx) * 4);
    }
  }
  return { ...image, data: out, width: ow, height: oh };
}

function withProfile(jpeg, segments) {
  if (!segments.length) return jpeg;
  // After SOI and the JFIF header the encoder writes.
  const head = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + u16(jpeg, 4) : 2;
  const out = new Uint8Array(jpeg.length + segments.reduce((n, s) => n + s.length, 0));
  out.set(jpeg.subarray(0, head));
  let at = head;
  for (const segment of segments) { out.set(segment, at); at += segment.length; }
  out.set(jpeg.subarray(head), at);
  return out;
}

export function base64(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(''));
}

/**
 * modules: compiled WebAssembly.Module objects and their Emscripten factories.
 * Every call gets a fresh instance, so grown decoder memory is not retained.
 */
export function createImagePreviewer(codecs) {
  const instantiate = ({ factory, module }) => factory({
    noInitialRun: true,
    instantiateWasm: (imports, done) => {
      const instance = new WebAssembly.Instance(module, imports);
      done(instance);
      return instance.exports;
    },
  });
  async function decodeWithCodec(bytes, info, edge) {
    globalThis.ImageData ??= class ImageData {
      constructor(data, width, height) { Object.assign(this, { data, width, height }); }
    };
    let pixels;
    try {
      const codec = await instantiate(info.format === 'jpeg' ? codecs.jpegDecoder : codecs.webpDecoder);
      pixels = info.format === 'jpeg' ? codec.decode(bytes, false) : codec.decode(bytes);
    } catch { refuse('decode_failed'); }
    if (!pixels || pixels.width !== info.width || pixels.height !== info.height) refuse('decode_failed');
    const scaler = downscaler(info.width, info.height, edge);
    for (let y = 0; y < info.height; y++) scaler.row(y, pixels.data, y * info.width * 4);
    return scaler.finish();
  }

  return async function preview(bytes, mimeType, { maxBytes }) {
    const info = parseImageHeader(bytes, mimeType);
    checkDimensions(info);
    const profile = await iccSegments(info);
    const edge = PASSES[0][0];
    const base = info.format === 'png' ? await decodePng(info, edge) : await decodeWithCodec(bytes, info, edge);
    const room = Math.floor((PREVIEW_LIMITS.resultBytes - PREVIEW_LIMITS.envelopeBytes) / 4) * 3;
    const limit = Math.min(maxBytes, room);
    let image = null, size = 0;
    // One encoder for all passes: a new instance per pass would leave up to
    // four grown WASM memories for the collector at once.
    let encoder = null;
    for (const [longEdge, quality] of PASSES) {
      if (size !== longEdge) { image = orient(resize(base, longEdge), info.orientation); size = longEdge; }
      let jpeg;
      try {
        encoder ??= await instantiate(codecs.jpegEncoder);
        jpeg = encoder.encode(image.data, image.width, image.height, {
          quality, baseline: true, arithmetic: false, progressive: false, optimize_coding: true,
          smoothing: 0, color_space: 3, quant_table: 3, trellis_multipass: false, trellis_opt_zero: false,
          trellis_opt_table: false, trellis_loops: 1, auto_subsample: true, chroma_subsample: 2,
          separate_chroma_quality: false, chroma_quality: quality,
        });
      } catch { refuse('encode_failed'); }
      const output = withProfile(new Uint8Array(jpeg), profile);
      if (output.length > limit) continue;
      const [width, height] = displayedSize(info);
      return {
        image: { type: 'image', mimeType: 'image/jpeg', data: base64(output) },
        preview: { mime_type: 'image/jpeg', byte_size: output.length, width: image.width, height: image.height },
        source: { width, height },
        ...(base.transparent ? { alpha_flattened: 'white' } : {}),
        ...(profile.length ? { color_profile: 'preserved' } : {}),
      };
    }
    return refuse('output_too_large');
  };
}
