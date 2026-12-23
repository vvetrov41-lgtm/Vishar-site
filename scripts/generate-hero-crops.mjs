#!/usr/bin/env node
/*
 * Opening frames that need a crop or size the galleries do not provide.
 *
 * Every frame is a plain crop and resize of a published photograph:
 * no colour, contrast or retouching changes. Sources stay untouched; the
 * output in assets/hero/ is committed.
 *
 *   node scripts/generate-hero-crops.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

// x, y: centre of the crop; w: crop width. All fractions of the source frame.
const EYES = { ratio: 2.4, widths: [400, 700] };
const FRAMES = [
  { out: 'eyes-1', src: 'colour-realism/09.jpg', x: 0.5, y: 0.385, w: 0.44, ...EYES },
  { out: 'eyes-2', src: 'black-grey/11.jpg', x: 0.53, y: 0.372, w: 0.42, ...EYES },
  { out: 'eyes-3', src: 'colour-realism/06.jpg', x: 0.49, y: 0.49, w: 0.42, ...EYES },
  { out: 'eyes-4', src: 'cover-ups/after-17.jpg', x: 0.44, y: 0.525, w: 0.5, ...EYES, widths: [400, 560] },
  { out: 'eyes-5', src: 'colour-realism/08.jpg', x: 0.57, y: 0.352, w: 0.36, ...EYES },
  { out: 'eyes-6', src: 'colour-realism/04.jpg', x: 0.5, y: 0.405, w: 0.4, ...EYES },
  { out: 'black-grey', src: 'black-grey/11.jpg', x: 0.5, y: 0.42, w: 1, ratio: 1.12, widths: [800, 1280, 1800] },
  { out: 'artist-studio', src: 'artist/studio.jpg', x: 0.55, y: 0.551, w: 0.652, ratio: 0.8, widths: [640, 960, 1280, 1800] },
  { out: 'magazine', src: 'gallery/03.jpg', x: 0.5, y: 0.5, w: 1, ratio: 0.7285, widths: [480, 800, 1200] },
  { out: 'large-scale', src: 'large-scale/04.jpg', x: 0.5, y: 0.5, w: 1, ratio: 0.75, widths: [640, 1080, 1600] }
];

await Promise.all(FRAMES.map(async (frame) => {
  const file = path.join(assets, frame.src);
  const { width: sw, height: sh } = await sharp(file).metadata();
  const width = Math.round(sw * frame.w);
  const height = Math.min(sh, Math.round(width / frame.ratio));
  const clamp = (value, max) => Math.max(0, Math.min(max, Math.round(value)));
  const area = {
    left: clamp(sw * frame.x - width / 2, sw - width),
    top: clamp(sh * frame.y - height / 2, sh - height),
    width,
    height
  };
  await Promise.all(frame.widths.map((w) => sharp(file)
    .extract(area)
    .resize({ width: w, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(path.join(assets, 'hero', `${frame.out}-${w}.webp`))));
}));
