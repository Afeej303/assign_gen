import {
  createSmoothNoiseField,
  sampleSmoothNoise,
  type SmoothNoiseField2D,
} from '../utils/inkDeposition';
import type { GlyphEntry } from './types';

export interface NormalizedMask {
  width: number;
  height: number;
  alpha: Float32Array; // [0..1]
  dt: Float32Array; // approximate Euclidean distance to background (in source px)
  ridgeKeep: Float32Array; // [0..1] soft centerline & dot protection mask
}

const normalizedCache = new Map<string, NormalizedMask>();
const erodedCache = new Map<string, Float32Array>();
const tintedCanvasCache = new Map<string, HTMLCanvasElement>();
const noiseFieldCache = new Map<number, { primary: SmoothNoiseField2D; secondary: SmoothNoiseField2D }>();

const MAX_TINTED_CACHE = 1800;
const MAX_ERODED_CACHE = 1200;

export function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 27, g: 42, b: 74 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function getNoiseFields(slot: number) {
  const cached = noiseFieldCache.get(slot);
  if (cached) return cached;
  const pair = {
    primary: createSmoothNoiseField(1337 + slot * 7919, 30, 64),
    secondary: createSmoothNoiseField(4243 + slot * 3571, 14, 64),
  };
  noiseFieldCache.set(slot, pair);
  return pair;
}

/**
 * Fast two-pass 3-4 chamfer distance transform approximating Euclidean distance
 * from each ink pixel to the nearest background pixel (normAlpha < 0.45).
 */
function computeDistanceToBackground(alpha: Float32Array, w: number, h: number): Float32Array {
  const n = w * h;
  const INF = 1e6;
  const dt = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    dt[i] = alpha[i] >= 0.45 ? INF : 0;
  }

  // Forward pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      let d = dt[i];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dt[i - 1] + 1);
      if (y > 0) {
        d = Math.min(d, dt[i - w] + 1);
        if (x > 0) d = Math.min(d, dt[i - w - 1] + 1.4142);
        if (x < w - 1) d = Math.min(d, dt[i - w + 1] + 1.4142);
      }
      dt[i] = d;
    }
  }

  // Backward pass
  for (let y = h - 1; y >= 0; y--) {
    const row = y * w;
    for (let x = w - 1; x >= 0; x--) {
      const i = row + x;
      let d = dt[i];
      if (d === 0) continue;
      if (x < w - 1) d = Math.min(d, dt[i + 1] + 1);
      if (y < h - 1) {
        d = Math.min(d, dt[i + w] + 1);
        if (x < w - 1) d = Math.min(d, dt[i + w + 1] + 1.4142);
        if (x > 0) d = Math.min(d, dt[i + w - 1] + 1.4142);
      }
      dt[i] = d;
    }
  }

  return dt;
}

/**
 * Computes a soft centerline/dot preservation mask from the distance field so
 * fractional erosion never erases dots (i, j, ., !, ?, :, ;) or breaks thin joins.
 */
function computeRidgeKeepMask(
  alpha: Float32Array,
  dt: Float32Array,
  w: number,
  h: number
): Float32Array {
  const n = w * h;
  const raw = new Float32Array(n);
  const eps = 0.08;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const d = dt[i];
      if (d < 0.9 || alpha[i] < 0.5) continue;

      const l = dt[i - 1];
      const r = dt[i + 1];
      const u = dt[i - w];
      const dn = dt[i + w];
      const ul = dt[i - w - 1];
      const dr = dt[i + w + 1];
      const ur = dt[i - w + 1];
      const dl = dt[i + w - 1];

      const isH = d + eps >= l && d + eps >= r && (d > l || d > r || d >= 2.0);
      const isV = d + eps >= u && d + eps >= dn && (d > u || d > dn || d >= 2.0);
      const isD1 = d + eps >= ul && d + eps >= dr && (d > ul || d > dr || d >= 2.0);
      const isD2 = d + eps >= ur && d + eps >= dl && (d > ur || d > dl || d >= 2.0);

      if (isH || isV || isD1 || isD2) {
        raw[i] = 1;
      }
    }
  }

  // Smoothly expand 1px around the ridge so protected thin joins/dots keep soft edges
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (raw[i] >= 1) {
        out[i] = 1;
        continue;
      }
      let best = 0;
      if (x > 0 && raw[i - 1] > 0) best = Math.max(best, 0.58);
      if (x < w - 1 && raw[i + 1] > 0) best = Math.max(best, 0.58);
      if (y > 0 && raw[i - w] > 0) best = Math.max(best, 0.58);
      if (y < h - 1 && raw[i + w] > 0) best = Math.max(best, 0.58);
      out[i] = best;
    }
  }

  return out;
}

/**
 * Extracts only the PNG's alpha channel (ignoring scanned RGB completely) and
 * normalizes core opacity so all 4 sheets have equal peak darkness with soft edges intact.
 */
export function getNormalizedMask(glyph: GlyphEntry, img: HTMLImageElement): NormalizedMask {
  const cached = normalizedCache.get(glyph.id);
  if (cached) return cached;

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scratch = document.createElement('canvas');
  scratch.width = w;
  scratch.height = h;
  const ctx = scratch.getContext('2d');
  if (!ctx) {
    const empty = new Float32Array(w * h);
    return { width: w, height: h, alpha: empty, dt: empty, ridgeKeep: empty };
  }

  ctx.drawImage(img, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const rawAlpha = new Uint8Array(n);
  const nonZero: number[] = [];

  for (let i = 0; i < n; i++) {
    const a = src[i * 4 + 3];
    rawAlpha[i] = a;
    if (a > 24) nonZero.push(a);
  }

  // Normalize peak/90th-percentile core alpha to 1.0 while keeping soft anti-aliased ramps
  nonZero.sort((a, b) => a - b);
  const ref = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length * 0.88)] : 255;
  const scale = ref > 0 ? Math.min(2.2, 255 / ref) : 1;

  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = (rawAlpha[i] * scale) / 255;
    alpha[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
  }

  const dt = computeDistanceToBackground(alpha, w, h);
  const ridgeKeep = computeRidgeKeepMask(alpha, dt, w, h);

  const mask: NormalizedMask = { width: w, height: h, alpha, dt, ridgeKeep };
  normalizedCache.set(glyph.id, mask);
  return mask;
}

function buildDiscOffsets(radius: number): Array<[number, number]> {
  const offsets: Array<[number, number]> = [];
  const r2 = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= r2) {
        offsets.push([dx, dy]);
      }
    }
  }
  return offsets;
}

const discOffsetCache = new Map<number, Array<[number, number]>>();
function getDiscOffsets(radius: number): Array<[number, number]> {
  const cached = discOffsetCache.get(radius);
  if (cached) return cached;
  const offsets = buildDiscOffsets(radius);
  discOffsetCache.set(radius, offsets);
  return offsets;
}

function erodeIntegerDisc(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  if (radius <= 0) return src;
  const offsets = getDiscOffsets(radius);
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (src[idx] === 0) {
        out[idx] = 0;
        continue;
      }
      let minVal = 1;
      for (let k = 0; k < offsets.length; k++) {
        const nx = x + offsets[k][0];
        const ny = y + offsets[k][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) {
          minVal = 0;
          break;
        }
        const v = src[ny * w + nx];
        if (v < minVal) {
          minVal = v;
          if (minVal === 0) break;
        }
      }
      out[idx] = minVal;
    }
  }

  return out;
}

/**
 * Erodes the normalized alpha mask in fractional pixels at native source resolution
 * (BEFORE downscaling) using interpolated Euclidean disc erosion plus ridge/dot
 * protection so dots and thin joins stay intact.
 */
export function getErodedAlpha(
  glyph: GlyphEntry,
  mask: NormalizedMask,
  erosionPx: number
): Float32Array {
  const clamped = Math.max(0, Math.min(4.5, Math.round(erosionPx * 10) / 10));
  if (clamped <= 0.001) return mask.alpha;

  const key = `${glyph.id}|${clamped.toFixed(1)}`;
  const cached = erodedCache.get(key);
  if (cached) return cached;

  const { width: w, height: h, alpha, ridgeKeep } = mask;
  const r0 = Math.floor(clamped);
  const frac = clamped - r0;

  const e0 = erodeIntegerDisc(alpha, w, h, r0);
  const e1 = frac > 0.001 ? erodeIntegerDisc(alpha, w, h, r0 + 1) : e0;

  const merged = new Float32Array(w * h);
  for (let i = 0; i < merged.length; i++) {
    let v = e0[i] * (1 - frac) + e1[i] * frac;
    const guard = ridgeKeep[i];
    if (guard > 0) {
      // Softly protect centerline/dot peaks so thin joins and punctuation dots remain solid
      const minKeep = alpha[i] * guard * 0.94;
      if (minKeep > v) v = minKeep;
    }
    merged[i] = v;
  }

  // Light 3x3 anti-alias smoothing at source resolution (only when eroding)
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (alpha[i] <= 0.002) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        out[i] = merged[i];
        continue;
      }
      const blur =
        (merged[i] * 4 +
          (merged[i - 1] + merged[i + 1] + merged[i - w] + merged[i + w]) * 2 +
          merged[i - w - 1] +
          merged[i - w + 1] +
          merged[i + w - 1] +
          merged[i + w + 1]) /
        16;
      // Blend toward smooth blur proportionally to erosion amount (keeps low erosion razor crisp)
      const mix = Math.min(0.65, 0.25 + clamped * 0.12);
      out[i] = merged[i] * (1 - mix) + blur * mix;
    }
  }

  if (erodedCache.size >= MAX_ERODED_CACHE) {
    erodedCache.clear();
  }
  erodedCache.set(key, out);
  return out;
}

/**
 * Returns a cached source-resolution canvas for a glyph where:
 * - Scanned RGB is completely ignored; alpha is normalized as a soft mask.
 * - Optional fractional-pixel erosion narrows strokes before downscaling while keeping dots/joins intact.
 * - Filled with a single unified dark ink color + very subtle smooth intra-stroke variation.
 */
export function getProcessedGlyphCanvas(
  glyph: GlyphEntry,
  img: HTMLImageElement,
  erosionPx: number,
  inkColor: string,
  variationSlot = 0
): HTMLCanvasElement {
  const clampedErosion = Math.max(0, Math.min(4.5, Math.round(erosionPx * 10) / 10));
  const slot = Math.abs(variationSlot) % 4;
  const colorKey = inkColor.toLowerCase();
  const key = `${glyph.id}|${clampedErosion.toFixed(1)}|${colorKey}|${slot}`;
  const cached = tintedCanvasCache.get(key);
  if (cached) return cached;

  const mask = getNormalizedMask(glyph, img);
  const eroded = getErodedAlpha(glyph, mask, clampedErosion);
  const { width: w, height: h } = mask;
  const rgb = parseHexRgb(inkColor);
  const { primary, secondary } = getNoiseFields(slot);

  // Subtle deterministic offset per glyph so variation differs smoothly across letters
  const ox = ((glyph.char.charCodeAt(0) * 37 + glyph.variant * 53 + slot * 19) & 127);
  const oy = ((glyph.char.charCodeAt(0) * 29 + glyph.variant * 71 + slot * 23) & 127);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const imgData = ctx.createImageData(w, h);
  const data = imgData.data;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const a = eroded[i];
      if (a <= 0.002) continue;

      // Very subtle smooth variation inside strokes (±5.5% shade, ±3.5% opacity)
      const n1 = sampleSmoothNoise(primary, x + ox, y + oy) - 0.5;
      const n2 = sampleSmoothNoise(secondary, x + ox * 0.7, y + oy * 0.7) - 0.5;
      const smoothVar = n1 * 0.7 + n2 * 0.3; // centered around 0, ~[-0.5, 0.5]

      const shadeMult = 1 + smoothVar * 0.14;
      const alphaMult = 1 + smoothVar * 0.07;

      const px = i * 4;
      data[px] = Math.max(0, Math.min(255, Math.round(rgb.r * shadeMult)));
      data[px + 1] = Math.max(0, Math.min(255, Math.round(rgb.g * shadeMult)));
      data[px + 2] = Math.max(0, Math.min(255, Math.round(rgb.b * shadeMult)));
      data[px + 3] = Math.max(0, Math.min(255, Math.round(a * alphaMult * 255)));
    }
  }

  ctx.putImageData(imgData, 0, 0);

  if (tintedCanvasCache.size >= MAX_TINTED_CACHE) {
    tintedCanvasCache.clear();
  }
  tintedCanvasCache.set(key, canvas);
  return canvas;
}
