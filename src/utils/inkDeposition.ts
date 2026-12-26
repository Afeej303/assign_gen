import type { PenProfileSpec, WritingTool } from '../types/handwriting';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/**
 * Deterministic Mulberry32 PRNG for reproducible spatial fields and writing-session rhythm.
 */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Approximate zero-mean bell-shaped random sample in [-1, +1] (sum of two uniforms).
 * Avoids harsh uniform extremes while remaining deterministic and fast.
 */
function bellRandom(rng: () => number): number {
  return rng() + rng() - 1;
}

/**
 * Smoothstep interpolation (3t^2 - 2t^3) so spatial noise fields have continuous
 * first derivatives — preventing grid seams or patchy speckles inside strokes.
 */
function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

export interface SmoothNoiseField2D {
  grid: Float32Array;
  size: number;
  mask: number;
  invWavelength: number;
}

export function createSmoothNoiseField(
  seed: number,
  wavelengthPx: number,
  size = 64
): SmoothNoiseField2D {
  const rng = createSeededRng(seed);
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = rng();
  }
  return {
    grid,
    size,
    mask: size - 1,
    invWavelength: 1 / Math.max(1, wavelengthPx),
  };
}

export function sampleSmoothNoise(field: SmoothNoiseField2D, x: number, y: number): number {
  const gx = x * field.invWavelength;
  const gy = y * field.invWavelength;

  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);
  const fx = smoothstep(gx - ix0);
  const fy = smoothstep(gy - iy0);

  const x0 = ix0 & field.mask;
  const x1 = (x0 + 1) & field.mask;
  const y0 = iy0 & field.mask;
  const y1 = (y0 + 1) & field.mask;

  const row0 = y0 * field.size;
  const row1 = y1 * field.size;
  const v00 = field.grid[row0 + x0];
  const v10 = field.grid[row0 + x1];
  const v01 = field.grid[row1 + x0];
  const v11 = field.grid[row1 + x1];

  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

/**
 * Continuous, gradually varying pen pressure wave across a line and within words.
 * Returns a smooth normalized baseline tendency in [-1, +1] centered at 0.
 */
export function createContinuousPressureModel(
  seed: number
): (lineProgress: number, wordProgress: number) => number {
  const rng = createSeededRng(seed + 1907);
  const phase1 = rng() * Math.PI * 2;
  const phase2 = rng() * Math.PI * 2;
  const freq1 = 1.3 + rng() * 1.3;
  const freq2 = 3.0 + rng() * 2.0;

  return (lineProgress: number, wordProgress: number): number => {
    const p = Math.max(0, Math.min(1, lineProgress));
    const wp = Math.max(0, Math.min(1, wordProgress));

    const lineWave =
      Math.sin(p * Math.PI * freq1 + phase1) * 0.58 +
      Math.sin(p * Math.PI * freq2 + phase2) * 0.28;

    // Gentle pen-down initial contact & pen-lift easing along the word envelope
    const contactBump = wp < 0.2 ? (1 - wp / 0.2) * 0.22 : 0;
    const liftEase = wp > 0.8 ? -((wp - 0.8) / 0.2) * 0.28 : 0;

    return Math.max(-1, Math.min(1, lineWave + contactBump + liftEase));
  };
}

// Very subtle physical ballpoint shape tendencies (strictly secondary to session state;
// identical letters must vary freely across occurrences based on writing conditions).
const DENSE_TURN_LATIN = new Set('eagmwskxftdbpqBRMWGQ&8690'.split(''));
const FAST_OPEN_LATIN = new Set('lircvjnu17-/\\'.split(''));
const FIRM_PUNCTUATION = new Set('.,;:!?'.split(''));
const DENSE_ARABIC_RE = /[عغفقمهةضصطظكش]/;
const FAST_ARABIC_ONLY_RE = /^[\u0621-\u0625\u0627\u062F-\u0632\u0648\u064B-\u065F\u0670]+$/;

function getGlyphShapeInkBias(token: string): number {
  if (!token) return 0;
  if (token.length === 1) {
    if (DENSE_TURN_LATIN.has(token)) return 0.08;
    if (FAST_OPEN_LATIN.has(token)) return -0.07;
    if (FIRM_PUNCTUATION.has(token)) return 0.08;
    if (token >= 'A' && token <= 'Z') return 0.05;
    if (FAST_ARABIC_ONLY_RE.test(token)) return -0.06;
    if (DENSE_ARABIC_RE.test(token)) return 0.06;
    return 0;
  }

  // Subtle Arabic connected-cluster shape hint
  if (FAST_ARABIC_ONLY_RE.test(token)) return -0.06;
  if (DENSE_ARABIC_RE.test(token)) return 0.05;
  return 0;
}

export interface GlyphInkSample {
  /** Normalized effective ink deposition in [-1, +1] */
  densityLevel: number;
  /** Subtle continuous pressure signal in [-1, +1] for micro-contact response */
  pressureSignal: number;
}

export interface GlyphInkSessionOptions {
  /** Smooth adjacent correlation slightly more for connected cursive / Arabic joins */
  isCursiveConnected: boolean;
  /** Weight of gradual baseline pressure wave (0 - 3.0) */
  pressureVariation: number;
}

/**
 * Correlated writing-session ink-density model.
 *
 * Density variation arises primarily from simulated writing conditions rather than
 * hardcoded character identities or forced adjacent alternation:
 * 1. Slowly varying baseline pressure wave across the line.
 * 2. Smoothly drifting word-level writing rhythm.
 * 3. Correlated AR(1) local pen-contact state (consecutive letters can naturally
 *    share similar density, while repeated letters differ across occurrences).
 * 4. Gentle pen-down / pen-lift sequence dynamics & occasional natural light glide.
 * 5. Minimal physical shape hint (capped strictly to a minor secondary factor).
 */
export function createGlyphInkSessionModel(
  lineSeed: number,
  options: GlyphInkSessionOptions
) {
  const rng = createSeededRng(lineSeed + 4219);
  const linePressureAt = createContinuousPressureModel(lineSeed);

  // Correlated persistence: consecutive glyphs naturally flow together rather than alternating
  const rho = options.isCursiveConnected ? 0.48 : 0.36;
  const innovScale = Math.sqrt(1 - rho * rho);

  let lastWordId = -1;
  let wordTendency = bellRandom(rng) * 0.55;
  let localState = bellRandom(rng) * 0.45;
  let lastWasGlideDip = false;

  return {
    nextGlyph(params: {
      token: string;
      lineProgress: number;
      wordProgress: number;
      wordId: number;
      isWordStart: boolean;
      isWordEnd: boolean;
    }): GlyphInkSample {
      if (params.wordId !== lastWordId) {
        wordTendency = wordTendency * 0.48 + bellRandom(rng) * 0.68;
        wordTendency = Math.max(-1, Math.min(1, wordTendency));
        lastWordId = params.wordId;
      }

      const pressureSignal = linePressureAt(params.lineProgress, params.wordProgress);
      localState = rho * localState + innovScale * bellRandom(rng);

      const shapeBias = getGlyphShapeInkBias(params.token);

      // Natural sequence start (pen-down) and end (pen-lift) contact dynamics
      let sequenceBias = 0;
      if (params.isWordStart) {
        // Most word starts land with steady/slightly firmer contact; occasional dry ballpoint start
        sequenceBias = rng() < 0.14 ? -0.22 : 0.14 + rng() * 0.12;
      } else if (params.isWordEnd) {
        sequenceBias = -(0.14 + rng() * 0.14);
      } else if (!lastWasGlideDip && rng() < 0.09) {
        // Occasional natural quick-glide lighter stroke mid-word
        sequenceBias = -(0.18 + rng() * 0.14);
        lastWasGlideDip = true;
      } else {
        lastWasGlideDip = false;
      }

      const pressureWeight = 0.24 + options.pressureVariation * 0.36;
      const raw =
        pressureSignal * pressureWeight +
        wordTendency * 0.28 +
        localState * 0.56 +
        shapeBias * 0.15 +
        sequenceBias * 0.34;

      const densityLevel = Math.max(-1, Math.min(1, raw));

      return { densityLevel, pressureSignal };
    },
  };
}

export interface ResolvedGlyphInkStyle {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

/**
 * Translates a glyph's coherent densityLevel [-1, +1] into crisp opacity, Beer-Lambert
 * pigment darkening/lightening, and subtle ink-saturation modulation — keeping stroke
 * width 100% independent of ink darkness.
 */
export function resolveGlyphInkStyle(
  rgb: RgbColor,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  inkDensity: number,
  letterInkVariation: number,
  densityLevel: number
): ResolvedGlyphInkStyle {
  const toolDensityBase =
    tool === 'pencil'
      ? inkDensity * 0.84
      : tool === 'marker'
      ? inkDensity * 0.86
      : tool === 'gel'
      ? Math.min(1, inkDensity * 1.03)
      : inkDensity;

  const toolVarScale =
    tool === 'pencil' ? 1.12 : tool === 'gel' ? 0.68 : tool === 'marker' ? 0.78 : 1.0;

  const effRange = letterInkVariation * penProfile.letterVariationRange * toolVarScale;

  // Reserve a small amount of optical headroom below 1.0 so darker letters visibly deepen
  // while lighter letters cleanly ease — keeping median darkness crisp and readable.
  const headroomShift = effRange * 0.26;
  const centeredAlpha = Math.max(0.56, toolDensityBase - headroomShift);

  const alphaDelta =
    densityLevel >= 0
      ? densityLevel * effRange * 0.68
      : densityLevel * effRange * 0.84;

  const alpha = Math.max(0.52, Math.min(0.985, centeredAlpha + alphaDelta));

  let r = rgb.r;
  let g = rgb.g;
  let b = rgb.b;

  if (effRange > 0.005) {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    if (densityLevel > 0) {
      // Beer-Lambert optical deepening + subtle chroma richness on fuller ink contact
      const deepen = Math.min(0.36, densityLevel * effRange * 1.12);
      const mul = 1 - deepen;
      const satBoost = 1 + Math.min(0.14, densityLevel * effRange * 0.36);

      r = (lum + (r - lum) * satBoost) * mul;
      g = (lum + (g - lum) * satBoost) * mul;
      b = (lum + (b - lum) * satBoost) * mul;
    } else if (densityLevel < 0) {
      // Thinner oil-paste ink film lets slightly more diffuse paper reflectance show through
      const lighten = Math.min(0.22, -densityLevel * effRange * 0.62);
      const satEase = 1 - Math.min(0.12, -densityLevel * effRange * 0.32);

      const sr = lum + (r - lum) * satEase;
      const sg = lum + (g - lum) * satEase;
      const sb = lum + (b - lum) * satEase;

      r = sr + (214 - sr) * lighten;
      g = sg + (217 - sg) * lighten;
      b = sb + (224 - sb) * lighten;
    }
  }

  return {
    r: Math.max(0, Math.min(255, Math.round(r))),
    g: Math.max(0, Math.min(255, Math.round(g))),
    b: Math.max(0, Math.min(255, Math.round(b))),
    alpha,
  };
}

export interface ArabicClusterSpan {
  start: number;
  end: number;
  text: string;
}

// Right-joining-only Arabic letters that NEVER cursively connect to the following letter
const ARABIC_NON_LEFT_JOINING = new Set([
  '\u0621', // ء
  '\u0622', // آ
  '\u0623', // أ
  '\u0624', // ؤ
  '\u0625', // إ
  '\u0627', // ا
  '\u0629', // ة
  '\u062F', // د
  '\u0630', // ذ
  '\u0631', // ر
  '\u0632', // ز
  '\u0648', // و
  '\u0671', // ٱ
]);

const ARABIC_COMBINING_RE = /[\u064B-\u065F\u0670]/;

/**
 * Identifies natural non-joining Arabic rasm cluster boundaries within a word.
 * Used strictly for measuring cumulative spans on the intact word (never for splitting
 * fillText calls), guaranteeing 100% preservation of Arabic contextual shaping and ligatures.
 */
export function splitArabicNonJoiningClusters(word: string): ArabicClusterSpan[] {
  if (!word) return [];
  const clusters: ArabicClusterSpan[] = [];
  let start = 0;
  let i = 0;

  while (i < word.length) {
    const ch = word[i];
    i++;
    // Keep any attached Arabic diacritics (harakat) with their base character
    while (i < word.length && ARABIC_COMBINING_RE.test(word[i])) {
      i++;
    }
    if (ARABIC_NON_LEFT_JOINING.has(ch) && i < word.length) {
      clusters.push({ start, end: i, text: word.slice(start, i) });
      start = i;
    }
  }

  if (start < word.length) {
    clusters.push({ start, end: word.length, text: word.slice(start) });
  }

  return clusters;
}

/**
 * Computes fast O(1)-per-pixel local ink coverage density C(x, y) in [0, 1] over the
 * active row band [minY..maxY] using a separable sliding window of radius R.
 */
function computeLocalStrokeCoverage(
  alphaBuf: Uint8ClampedArray,
  width: number,
  minY: number,
  maxY: number,
  radius: number
): Float32Array {
  const bandHeight = maxY - minY + 1;
  const r = Math.max(1, Math.round(radius));
  const diam = 2 * r + 1;
  const invDiam = 1 / diam;

  const horiz = new Float32Array(width * bandHeight);
  const coverage = new Float32Array(width * bandHeight);

  // Pass 1: Horizontal sliding sum of normalized alpha [0..1]
  for (let row = 0; row < bandHeight; row++) {
    const y = minY + row;
    const srcRowOffset = y * width * 4;
    const dstRowOffset = row * width;

    let sum = 0;
    for (let dx = -r; dx <= r; dx++) {
      const cx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      sum += alphaBuf[srcRowOffset + cx * 4 + 3];
    }
    horiz[dstRowOffset] = (sum * invDiam) / 255;

    for (let x = 1; x < width; x++) {
      const addX = x + r >= width ? width - 1 : x + r;
      const remX = x - r - 1 < 0 ? 0 : x - r - 1;
      sum += alphaBuf[srcRowOffset + addX * 4 + 3] - alphaBuf[srcRowOffset + remX * 4 + 3];
      horiz[dstRowOffset + x] = (sum * invDiam) / 255;
    }
  }

  // Pass 2: Vertical sliding sum over horizontal averages
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy++) {
      const cy = dy < 0 ? 0 : dy >= bandHeight ? bandHeight - 1 : dy;
      sum += horiz[cy * width + x];
    }
    coverage[x] = sum * invDiam;

    for (let row = 1; row < bandHeight; row++) {
      const addRow = row + r >= bandHeight ? bandHeight - 1 : row + r;
      const remRow = row - r - 1 < 0 ? 0 : row - r - 1;
      sum += horiz[addRow * width + x] - horiz[remRow * width + x];
      coverage[row * width + x] = sum * invDiam;
    }
  }

  return coverage;
}

export interface InkDepositionParams {
  edgeRoughness: number; // 0 - 1
  pressureVariation: number; // 0 - 3.0
  inkFlowVariation: number; // 0 - 1 (secondary subtle intra-stroke density)
  inkAccumulation: number; // 0 - 1 (subtle intersections, joins & tight bends)
  terminalVariation: number; // 0 - 1 (subtle pen-down / pen-lift stroke endings)
  paperGrain: number; // 0 - 1 (subtle paper cellulose interaction)
  tool: WritingTool;
  penProfile: PenProfileSpec;
  renderScale: number;
  pageSeed: number;
}

/**
 * Secondary, restrained stroke-aware physical ink deposition pass applied to the
 * transparent offscreen ink layer after per-letter ink densities are rendered.
 *
 * Intentionally kept subtle so each letter remains visually coherent throughout its
 * own body and letter-to-letter variation stays the primary cue.
 */
export function applyStrokeAwareInkDeposition(
  inkCanvas: HTMLCanvasElement,
  params: InkDepositionParams
): void {
  const ctx = inkCanvas.getContext('2d');
  if (!ctx) return;

  const w = inkCanvas.width;
  const h = inkCanvas.height;
  const srcImg = ctx.getImageData(0, 0, w, h);
  const src = srcImg.data;

  // Locate active vertical ink band so blank margins take ~0 ms
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x += 3) {
      if (src[rowOffset + x * 4 + 3] > 0) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        break;
      }
    }
  }
  if (maxY < minY) return;

  const pad = Math.ceil(4 * params.renderScale);
  minY = Math.max(0, minY - pad);
  maxY = Math.min(h - 1, maxY + pad);

  // Step 1: Optional restrained sub-pixel edge irregularity (preserves fine loops & Arabic ligatures)
  const toolRoughScale = params.tool === 'pencil' ? 1.2 : 1.0;
  const dispScale =
    params.edgeRoughness *
    params.penProfile.maxDisplacementPx *
    toolRoughScale *
    params.renderScale;

  let workingImg = srcImg;
  if (dispScale > 0.05) {
    const dxField = createSmoothNoiseField(params.pageSeed + 6131, 6.2 * params.renderScale, 64);
    const dyField = createSmoothNoiseField(params.pageSeed + 7919, 6.2 * params.renderScale, 64);
    const dispImg = ctx.createImageData(w, h);
    const dst = dispImg.data;

    for (let y = minY; y <= maxY; y++) {
      const rowIdx = y * w;
      for (let x = 0; x < w; x++) {
        const idx = (rowIdx + x) * 4;
        const centerA = src[idx + 3];

        if (
          centerA === 0 &&
          (x === 0 || src[idx - 1] === 0) &&
          (x === w - 1 || src[idx + 7] === 0) &&
          (y === 0 || src[idx - w * 4 + 3] === 0) &&
          (y === h - 1 || src[idx + w * 4 + 3] === 0)
        ) {
          continue;
        }

        const ox = (sampleSmoothNoise(dxField, x, y) * 2 - 1) * dispScale;
        const oy = (sampleSmoothNoise(dyField, x, y) * 2 - 1) * dispScale;
        const sx = x + ox;
        const sy = y + oy;
        const sx0 = Math.floor(sx);
        const sy0 = Math.floor(sy);
        if (sx0 < 0 || sy0 < 0 || sx0 >= w - 1 || sy0 >= h - 1) continue;

        const tx = sx - sx0;
        const ty = sy - sy0;
        const itx = 1 - tx;
        const ity = 1 - ty;

        const p00 = (sy0 * w + sx0) * 4;
        const p10 = p00 + 4;
        const p01 = p00 + w * 4;
        const p11 = p01 + 4;

        const a00 = src[p00 + 3];
        const a10 = src[p10 + 3];
        const a01 = src[p01 + 3];
        const a11 = src[p11 + 3];
        if ((a00 | a10 | a01 | a11) === 0) continue;

        const b00 = itx * ity;
        const b10 = tx * ity;
        const b01 = itx * ty;
        const b11 = tx * ty;

        const sampledA = a00 * b00 + a10 * b10 + a01 * b01 + a11 * b11;
        if (sampledA < 1) continue;

        dst[idx] =
          (src[p00] * a00 * b00 +
            src[p10] * a10 * b10 +
            src[p01] * a01 * b01 +
            src[p11] * a11 * b11) /
          sampledA;
        dst[idx + 1] =
          (src[p00 + 1] * a00 * b00 +
            src[p10 + 1] * a10 * b10 +
            src[p01 + 1] * a01 * b01 +
            src[p11 + 1] * a11 * b11) /
          sampledA;
        dst[idx + 2] =
          (src[p00 + 2] * a00 * b00 +
            src[p10 + 2] * a10 * b10 +
            src[p01 + 2] * a01 * b01 +
            src[p11 + 2] * a11 * b11) /
          sampledA;
        dst[idx + 3] = sampledA;
      }
    }
    workingImg = dispImg;
  }

  const data = workingImg.data;

  // Step 2: Geometry-aware local stroke coverage map C(x, y) tuned for fine 0.3-0.38mm strokes
  const coverageRadius = Math.max(
    1,
    Math.round(params.penProfile.coverageRadiusPx * params.renderScale)
  );
  const coverage = computeLocalStrokeCoverage(data, w, minY, maxY, coverageRadius);

  // Step 3: Smooth spatially correlated secondary fields (zero single-pixel white noise)
  const macroFlowField = createSmoothNoiseField(
    params.pageSeed + 1013,
    22 * params.renderScale,
    64
  );
  const midFlowField = createSmoothNoiseField(
    params.pageSeed + 2027,
    9.5 * params.renderScale,
    64
  );
  const terminalField = createSmoothNoiseField(
    params.pageSeed + 3037,
    18 * params.renderScale,
    64
  );
  const paperToothField = createSmoothNoiseField(
    params.pageSeed + 4051,
    4.0 * params.renderScale,
    64
  );

  const toolFlowScale =
    params.tool === 'pencil' ? 1.35 : params.tool === 'gel' ? 0.6 : 1.0;
  const flowAmp =
    params.inkFlowVariation * params.penProfile.densityFluctuation * toolFlowScale;
  const accumAmp =
    params.inkAccumulation *
    params.penProfile.accumulationStrength *
    (params.tool === 'pencil' ? 0.6 : 1.0);
  const termAmp =
    params.terminalVariation * params.penProfile.terminalVariationRange;
  const paperAmp =
    params.paperGrain *
    params.penProfile.paperInteractionStrength *
    (params.tool === 'pencil' ? 1.55 : 1.0);

  if (flowAmp < 0.002 && accumAmp < 0.002 && termAmp < 0.002 && paperAmp < 0.002) {
    ctx.putImageData(workingImg, 0, 0);
    return;
  }

  // Step 4: Subtle secondary modulation preserving each letter's coherent body
  for (let y = minY; y <= maxY; y++) {
    const bandRowOffset = (y - minY) * w;
    const rowIdx = y * w;

    for (let x = 0; x < w; x++) {
      const idx = (rowIdx + x) * 4;
      const baseAlpha = data[idx + 3];
      if (baseAlpha === 0) continue;

      const localCov = coverage[bandRowOffset + x];
      const coreWeight = baseAlpha >= 135 ? 1 : baseAlpha / 135;

      // 4a. Restrained smooth intra-stroke ink sheen (strictly secondary to glyph-level variation)
      let flowShift = 0;
      if (flowAmp > 0.002) {
        const macroN = sampleSmoothNoise(macroFlowField, x, y);
        const midN = sampleSmoothNoise(midFlowField, x, y);
        const correlatedFlow = (macroN * 0.7 + midN * 0.3) * 2 - 1;
        flowShift = correlatedFlow * flowAmp;
      }

      // 4b. Subtle geometry-aware junction accumulation strictly on crossings & tight bends (> 0.39)
      let accumFactor = 0;
      if (accumAmp > 0.003 && localCov > 0.39) {
        const t = Math.min(1, (localCov - 0.39) / 0.28);
        accumFactor = smoothstep(t) * accumAmp * coreWeight;
      }

      // 4c. Subtle open stroke-tip variation strictly on true terminals (< 0.21)
      let terminalShift = 0;
      if (termAmp > 0.003 && localCov < 0.21 && baseAlpha > 72) {
        const tipWeight = smoothstep(Math.min(1, (0.21 - localCov) / 0.14)) * coreWeight;
        const polarity = sampleSmoothNoise(terminalField, x, y);
        if (polarity < 0.56) {
          terminalShift = -tipWeight * ((0.56 - polarity) / 0.56) * termAmp;
        } else {
          terminalShift = tipWeight * ((polarity - 0.56) / 0.44) * termAmp * 0.5;
        }
      }

      // 4d. Ultra-subtle paper-tooth transfer modulation
      let paperShift = 0;
      if (paperAmp > 0.002) {
        const tooth = sampleSmoothNoise(paperToothField, x, y) * 2 - 1;
        const pressureResistance = Math.max(0.5, 1 - Math.max(0, accumFactor) * 1.2);
        paperShift = tooth * paperAmp * pressureResistance * (0.4 + 0.6 * coreWeight);
      }

      const densityDelta = flowShift + accumFactor * 0.48 + terminalShift + paperShift;
      const densityMul = Math.max(0.84, Math.min(1.18, 1 + densityDelta));
      const nextAlpha = Math.min(252, baseAlpha * densityMul);

      const pigmentDarken =
        accumFactor * 0.28 +
        Math.max(0, flowShift) * 0.16 +
        Math.max(0, terminalShift) * 0.14;
      const pigmentLighten =
        Math.max(0, -flowShift) * 0.1 + Math.max(0, -terminalShift) * 0.12;

      const r0 = data[idx];
      const g0 = data[idx + 1];
      const b0 = data[idx + 2];

      const darkMul = Math.max(0.76, 1 - pigmentDarken);
      let r = r0 * darkMul;
      let g = g0 * darkMul;
      let b = b0 * darkMul;

      if (pigmentLighten > 0.002) {
        r += (214 - r) * pigmentLighten * 0.3;
        g += (217 - g) * pigmentLighten * 0.3;
        b += (224 - b) * pigmentLighten * 0.3;
      }

      data[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      data[idx + 3] = nextAlpha;
    }
  }

  ctx.putImageData(workingImg, 0, 0);
}

export interface BallpointTextureParams {
  tool: WritingTool;
  renderScale: number;
  pageSeed: number;
}

/**
 * Optional Latin-only ballpoint paste texture applied to a transparent LTR ink layer.
 * Reuses this module's smooth noise field helpers to add:
 * - Fine oil-paste micro-grain inside strokes (scaled to renderScale for 150/300 DPI)
 * - Slight intra-stroke darkness pooling and thin-film variation
 *
 * Strictly preserves pixels outside letter strokes (alpha === 0 untouched) and stays
 * entirely in the chosen ink color (deepens RGB via Beer-Lambert scaling on rich spots
 * and eases alpha toward the underlying paper on thin grain valleys — never adds white/gray).
 */
export function applyBallpointInkTexture(
  latinInkCanvas: HTMLCanvasElement,
  params: BallpointTextureParams
): void {
  const ctx = latinInkCanvas.getContext('2d');
  if (!ctx) return;

  const w = latinInkCanvas.width;
  const h = latinInkCanvas.height;
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;

  // Locate active vertical ink band so blank margins take ~0 ms
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x += 2) {
      if (data[rowOffset + x * 4 + 3] > 0) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        break;
      }
    }
  }
  if (maxY < minY) return;

  // Fine ball-roll grain + subtle tonal pooling along each stroke (reusing existing noise helpers)
  const fineGrainField = createSmoothNoiseField(
    params.pageSeed + 8821,
    1.35 * params.renderScale,
    64
  );
  const midMottleField = createSmoothNoiseField(
    params.pageSeed + 9311,
    5.4 * params.renderScale,
    64
  );

  const toolScale =
    params.tool === 'pencil'
      ? 1.25
      : params.tool === 'gel'
      ? 0.55
      : params.tool === 'marker'
      ? 0.7
      : 1.0;

  const grainAmp = 0.24 * toolScale;
  const mottleAmp = 0.16 * toolScale;
  const seedHash = (params.pageSeed * 374761393) | 0;

  for (let y = minY; y <= maxY; y++) {
    const rowIdx = y * w;
    for (let x = 0; x < w; x++) {
      const idx = (rowIdx + x) * 4;
      const baseAlpha = data[idx + 3];
      if (baseAlpha === 0) continue;

      // Full texture inside stroke body; softened on anti-aliased edge pixels so shapes stay crisp
      const coreWeight = baseAlpha >= 140 ? 1 : baseAlpha / 140;

      // Fine correlated ballpoint grain blended with crisp sub-dot speckle
      const smoothFine = sampleSmoothNoise(fineGrainField, x, y) * 2 - 1;
      let hx = (seedHash ^ Math.imul(x, 668265263) ^ Math.imul(y, 2147483647)) | 0;
      hx = Math.imul(hx ^ (hx >>> 15), 2246822519);
      const speck = ((hx >>> 0) / 4294967295) * 2 - 1;
      const fineGrain = smoothFine * 0.65 + speck * 0.35;

      const mottle = sampleSmoothNoise(midMottleField, x, y) * 2 - 1;

      const combined = (fineGrain * grainAmp + mottle * mottleAmp) * coreWeight;

      if (combined >= 0) {
        // Richer ink paste: subtle Beer-Lambert RGB deepening + modest alpha boost
        const deepen = Math.min(0.26, combined * 0.62);
        const darkMul = 1 - deepen;
        data[idx] = data[idx] * darkMul;
        data[idx + 1] = data[idx + 1] * darkMul;
        data[idx + 2] = data[idx + 2] * darkMul;
        data[idx + 3] = Math.min(254, baseAlpha * (1 + combined * 0.32));
      } else {
        // Thin oil-paste grain valley: keep exact ink RGB hue untouched, ease alpha
        // so the real paper color shows through naturally inside the stroke
        const alphaMul = Math.max(0.58, 1 + combined * 1.1);
        data[idx + 3] = Math.max(1, baseAlpha * alphaMul);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}

