import type { PenProfileSpec, WritingTool } from '../types/handwriting';

/**
 * Deterministic Mulberry32 PRNG for reproducible spatial fields and stroke pressure.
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
 * Smoothstep interpolation (3t^2 - 2t^3) so value noise fields have continuous
 * first derivatives — preventing grid seams or patchy speckles inside strokes.
 */
function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

interface SmoothNoiseField2D {
  grid: Float32Array;
  size: number;
  mask: number;
  invWavelength: number;
}

function createSmoothNoiseField(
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

function sampleSmoothNoise(field: SmoothNoiseField2D, x: number, y: number): number {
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
 * Continuous, gradually varying pen pressure model across a line and within words.
 *
 * Physical behavior modeled:
 * - Gradual wrist pressure rhythm across the line (two low-frequency harmonics).
 * - Slightly firmer initial contact at the start of a word (wordProgress ~ 0.0–0.18).
 * - Subtle pen-lift easing at the trailing edge of a word (wordProgress ~ 0.84–1.0).
 * - Returns a smooth normalized pressure in [-1, +1] centered at 0.
 */
export function createContinuousPressureModel(
  seed: number
): (lineProgress: number, wordProgress: number) => number {
  const rng = createSeededRng(seed + 1907);
  const phase1 = rng() * Math.PI * 2;
  const phase2 = rng() * Math.PI * 2;
  const freq1 = 1.4 + rng() * 1.4;
  const freq2 = 3.2 + rng() * 2.2;

  return (lineProgress: number, wordProgress: number): number => {
    const p = Math.max(0, Math.min(1, lineProgress));
    const wp = Math.max(0, Math.min(1, wordProgress));

    // Gradual continuous pressure wave along the writing stroke
    const lineWave =
      Math.sin(p * Math.PI * freq1 + phase1) * 0.55 +
      Math.sin(p * Math.PI * freq2 + phase2) * 0.3;

    // Natural pen-down initial contact (slightly firmer) & pen-lift (slightly lighter)
    const contactBump = wp < 0.2 ? (1 - wp / 0.2) * 0.28 : 0;
    const liftEase = wp > 0.8 ? -((wp - 0.8) / 0.2) * 0.34 : 0;

    return Math.max(-1, Math.min(1, lineWave + contactBump + liftEase));
  };
}

/**
 * Computes fast O(1)-per-pixel local ink coverage density C(x, y) in [0, 1] over the
 * active row band [minY..maxY] using a separable sliding window of radius R.
 *
 * Geometry-aware interpretation for fine-tip monoline strokes:
 * - C(x, y) ≈ 0.36–0.50: regular continuous stroke interior
 * - C(x, y) > 0.54:      stroke intersection, T-junction, tight loop, or connected letter overlap
 * - C(x, y) < 0.30:      stroke beginning / ending terminal (open tip)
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
  pressureVariation: number; // 0 - 1
  inkFlowVariation: number; // 0 - 1 (smooth correlated intra-stroke density)
  inkAccumulation: number; // 0 - 1 (intersections, joins & slow direction transitions)
  terminalVariation: number; // 0 - 1 (natural pen-down / pen-lift stroke endings)
  paperGrain: number; // 0 - 1 (paper cellulose interaction with ballpoint ink)
  tool: WritingTool;
  penProfile: PenProfileSpec;
  renderScale: number;
  pageSeed: number;
}

/**
 * Stroke-aware physical ink deposition pass applied to the transparent offscreen ink layer.
 *
 * Separates and combines five physical phenomena without artificial speckles, blobs, or blur:
 * 1. Subtle micro-displacement (edgeRoughness) strictly capped to fine-tip limits.
 * 2. Smooth correlated 2-octave intra-stroke ink density variation (never single-pixel noise).
 * 3. Geometry-aware Beer-Lambert ink accumulation at intersections, overlaps, & tight bends.
 * 4. Natural stroke beginnings/endings detected via low local coverage at open terminals.
 * 5. Subtle paper-fiber transfer modulation coupled with local ink pressure.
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

  const pad = Math.ceil(5 * params.renderScale);
  minY = Math.max(0, minY - pad);
  maxY = Math.min(h - 1, maxY + pad);

  // Step 1: Optional restrained sub-pixel edge irregularity (preserves fine loops & Arabic ligatures)
  const toolRoughScale = params.tool === 'pencil' ? 1.25 : 1.0;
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

        // Skip pixels with zero ink in immediate neighborhood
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

  // Step 2: Geometry-aware local stroke coverage map C(x, y)
  // Radius is calibrated to physical pen tip width so intersections vs. straight stems vs. terminals separate cleanly
  const coverageRadius = Math.max(
    1,
    Math.round(params.penProfile.coverageRadiusPx * params.renderScale)
  );
  const coverage = computeLocalStrokeCoverage(data, w, minY, maxY, coverageRadius);

  // Step 3: Smooth spatially correlated physical fields (NO single-pixel white noise!)
  // - Macro intra-stroke flow (~24 logical px): smooth gradual density variation along strokes
  // - Mid-scale ball-roll flow (~8.5 logical px): subtle curve/straight contact modulation
  // - Terminal polarity (~19 logical px): distinguishes pen-down contact vs. pen-lift endings
  // - Paper cellulose interaction (~3.8 logical px): subtle fine paper tooth under lighter ink
  const macroFlowField = createSmoothNoiseField(
    params.pageSeed + 1013,
    24 * params.renderScale,
    64
  );
  const midFlowField = createSmoothNoiseField(
    params.pageSeed + 2027,
    8.5 * params.renderScale,
    64
  );
  const terminalField = createSmoothNoiseField(
    params.pageSeed + 3037,
    19 * params.renderScale,
    64
  );
  const paperToothField = createSmoothNoiseField(
    params.pageSeed + 4051,
    3.8 * params.renderScale,
    64
  );

  // Tool-aware physical scaling (ballpoint vs pencil vs gel)
  const toolFlowScale =
    params.tool === 'pencil' ? 1.35 : params.tool === 'gel' ? 0.65 : 1.0;
  const flowAmp =
    params.inkFlowVariation * params.penProfile.densityFluctuation * toolFlowScale;
  const accumAmp =
    params.inkAccumulation *
    params.penProfile.accumulationStrength *
    (params.tool === 'pencil' ? 0.65 : 1.0);
  const termAmp =
    params.terminalVariation * params.penProfile.terminalVariationRange;
  const paperAmp =
    params.paperGrain *
    params.penProfile.paperInteractionStrength *
    (params.tool === 'pencil' ? 1.65 : 1.0);

  // Step 4: Modulate ink deposition & Beer-Lambert optical darkening strictly on inked pixels
  for (let y = minY; y <= maxY; y++) {
    const bandRowOffset = (y - minY) * w;
    const rowIdx = y * w;

    for (let x = 0; x < w; x++) {
      const idx = (rowIdx + x) * 4;
      const baseAlpha = data[idx + 3];
      if (baseAlpha === 0) continue;

      const localCov = coverage[bandRowOffset + x];

      // Solid-core weight [0..1] prevents anti-aliased outer edge pixels from haloing or eroding
      const coreWeight = baseAlpha >= 140 ? 1 : baseAlpha / 140;

      // 4a. Smooth correlated intra-stroke ink density variation (centered near 0)
      const macroN = sampleSmoothNoise(macroFlowField, x, y);
      const midN = sampleSmoothNoise(midFlowField, x, y);
      const correlatedFlow = (macroN * 0.66 + midN * 0.34) * 2 - 1; // [-1, +1]
      const flowShift = correlatedFlow * flowAmp;

      // 4b. Geometry-aware intersection, overlap & slow-turn ink accumulation
      // Smooth ramp strictly on solid stroke pixels where local coverage exceeds a normal straight stem (> 0.45)
      let accumFactor = 0;
      if (accumAmp > 0.005 && localCov > 0.45) {
        const t = Math.min(1, (localCov - 0.45) / 0.32);
        accumFactor = smoothstep(t) * accumAmp * coreWeight;
      }

      // 4c. Natural stroke beginnings & endings (low local coverage at solid open terminals < 0.29)
      let terminalShift = 0;
      if (termAmp > 0.005 && localCov < 0.29 && baseAlpha > 72) {
        const tipWeight = smoothstep(Math.min(1, (0.29 - localCov) / 0.19)) * coreWeight;
        const polarity = sampleSmoothNoise(terminalField, x, y); // [0, 1]
        if (polarity < 0.58) {
          // Pen-lift easing: slightly lighter ink film at lifting terminal
          const liftAmt = (0.58 - polarity) / 0.58;
          terminalShift = -tipWeight * liftAmt * termAmp;
        } else {
          // Initial pen-down touch: subtle contact richness
          const touchAmt = (polarity - 0.58) / 0.42;
          terminalShift = tipWeight * touchAmt * termAmp * 0.54;
        }
      }

      // 4d. Subtle paper cellulose interaction (valleys receive slightly less ballpoint paste
      // when local pressure/flow is lighter; firmer strokes press ink into paper valleys)
      let paperShift = 0;
      if (paperAmp > 0.003) {
        const tooth = sampleSmoothNoise(paperToothField, x, y) * 2 - 1; // [-1, +1]
        const pressureResistance = Math.max(0.45, 1 - Math.max(0, flowShift + accumFactor) * 1.4);
        paperShift = tooth * paperAmp * pressureResistance * (0.4 + 0.6 * coreWeight);
      }

      // Combine deposition delta multiplicatively so anti-aliased edge pixels remain crisp with zero halo
      const densityDelta = flowShift + accumFactor * 0.78 + terminalShift + paperShift;
      const densityMul = Math.max(0.64, Math.min(1.36, 1 + densityDelta));
      const nextAlpha = Math.min(252, baseAlpha * densityMul);

      // Beer-Lambert physical pigment response:
      // - Richer ink accumulation / higher flow deepens RGB slightly (darker, richer ink film)
      // - Lighter ink film allows tiny bit more diffuse paper reflectance (subtle RGB lift)
      const pigmentDarken =
        accumFactor * 0.42 +
        Math.max(0, flowShift) * 0.28 +
        Math.max(0, terminalShift) * 0.24;
      const pigmentLighten =
        Math.max(0, -flowShift) * 0.16 + Math.max(0, -terminalShift) * 0.18;

      const r0 = data[idx];
      const g0 = data[idx + 1];
      const b0 = data[idx + 2];

      const darkMul = Math.max(0.62, 1 - pigmentDarken);
      let r = r0 * darkMul;
      let g = g0 * darkMul;
      let b = b0 * darkMul;

      if (pigmentLighten > 0.002) {
        // Gentle shift toward lightened desaturated ink (never milky gray)
        r += (210 - r) * pigmentLighten * 0.35;
        g += (214 - g) * pigmentLighten * 0.35;
        b += (222 - b) * pigmentLighten * 0.35;
      }

      data[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      data[idx + 3] = nextAlpha;
    }
  }

  ctx.putImageData(workingImg, 0, 0);
}
