// Locally bundled, version-pinned WASM codecs. Wrangler turns each .wasm import
// into a compiled module; nothing is fetched at runtime.
import jpegDecoderFactory from '@jsquash/jpeg/codec/dec/mozjpeg_dec.js';
import jpegEncoderFactory from '@jsquash/jpeg/codec/enc/mozjpeg_enc.js';
import webpDecoderFactory from '@jsquash/webp/codec/dec/webp_dec.js';
import jpegDecoderModule from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm';
import jpegEncoderModule from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm';
import webpDecoderModule from '@jsquash/webp/codec/dec/webp_dec.wasm';

export const imageCodecs = Object.freeze({
  jpegDecoder: { factory: jpegDecoderFactory, module: jpegDecoderModule },
  jpegEncoder: { factory: jpegEncoderFactory, module: jpegEncoderModule },
  webpDecoder: { factory: webpDecoderFactory, module: webpDecoderModule },
});
