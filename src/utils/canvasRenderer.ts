import { ARABIC_FONTS, ENGLISH_FONTS } from '../constants/fontsAndPresets';
import { getPenProfile } from '../constants/penProfiles';
import {
  applyStrokeAwareInkDeposition,
  createContinuousPressureModel,
} from './inkDeposition';
import type {
  BlockType,
  DocumentLine,
  FontOption,
  HandwritingConfig,
  LineOverride,
  PenProfileSpec,
  RenderedPageMeta,
  TextDirection,
  TextRun,
  WritingTool,
} from '../types/handwriting';

// Logical A4 coordinate system (210mm x 297mm at 150 DPI baseline: ~5.905 px/mm)
export const LOGICAL_WIDTH = 1240;
export const LOGICAL_HEIGHT = 1754;

export const PREVIEW_DPI = 150;
export const EXPORT_DPI = 300;

// Restrained notebook heading hierarchy (distinct via size & spacing rather than heavy brush weight)
const HEADING_SIZE_SCALES: Record<BlockType, number> = {
  h1: 1.32,
  h2: 1.18,
  h3: 1.1,
  h4: 1.05,
  h5: 1.0,
  h6: 0.96,
  bullet: 1.0,
  paragraph: 1.0,
  blank: 1.0,
};

// Frequent lowercase letters whose repeated loops benefit from subtle monoline variant mixing
const VARIANT_CANDIDATE_CHARS = new Set([
  'a',
  'e',
  'g',
  'o',
  's',
  't',
  'n',
  'r',
  'd',
  'l',
  'h',
  'u',
]);

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): RgbColor {
  const cleaned = hex.replace('#', '').trim();
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) {
    return { r: 27, g: 42, b: 74 };
  }
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

/**
 * Deterministic Mulberry32 PRNG so handwriting perturbation stays stable across UI updates
 * and refreshes cleanly when randomSeed is incremented.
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

function getFontMeta(family: string, direction: TextDirection): FontOption | undefined {
  const list = direction === 'rtl' ? ARABIC_FONTS : ENGLISH_FONTS;
  return list.find((f) => f.family === family);
}

function getActiveFontFamily(config: HandwritingConfig, direction: TextDirection): string {
  if (direction === 'rtl') {
    return config.customArabicFont ? config.customArabicFont.family : config.arabicFont;
  }
  return config.customEnglishFont ? config.customEnglishFont.family : config.englishFont;
}

/**
 * Selects the closest genuinely supported weight for the active font without
 * triggering heavy browser faux-bold (700) on single-weight handwriting faces.
 */
function resolveOpticalFontWeight(
  fontMeta: FontOption | undefined,
  direction: TextDirection,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  isBoldEmphasis: boolean,
  isMajorHeading: boolean
): { cssWeight: number; needsRestrainedStrokePass: boolean } {
  const baseTarget =
    config.fontWeight !== 'auto'
      ? config.fontWeight
      : direction === 'rtl'
      ? penProfile.arabicWeight
      : penProfile.latinWeight;

  const supported = fontMeta?.supportedWeights ?? [400];
  const pickClosest = (target: number) =>
    supported.reduce((best, w) =>
      Math.abs(w - target) < Math.abs(best - target) ? w : best
    );

  const normalWeight = pickClosest(baseTarget);

  // If the font has a gentle +100 step available (e.g., Playpen Sans Arabic 300 -> 400),
  // use that native weight step for bold emphasis instead of synthetic offset expansion.
  if (isBoldEmphasis) {
    const stepped = supported.find((w) => w > normalWeight && w <= normalWeight + 150);
    if (stepped !== undefined) {
      return { cssWeight: stepped, needsRestrainedStrokePass: false };
    }
    return { cssWeight: normalWeight, needsRestrainedStrokePass: true };
  }

  if (isMajorHeading) {
    const stepped = supported.find((w) => w > normalWeight && w <= normalWeight + 100);
    if (stepped !== undefined) {
      return { cssWeight: stepped, needsRestrainedStrokePass: false };
    }
    return { cssWeight: normalWeight, needsRestrainedStrokePass: true };
  }

  return { cssWeight: normalWeight, needsRestrainedStrokePass: false };
}

function buildCanvasFont(
  family: string,
  sizePx: number,
  cssWeight: number,
  italic: boolean
): string {
  const stylePart = italic ? 'italic ' : '';
  return `${stylePart}${cssWeight} ${sizePx.toFixed(1)}px "${family}", cursive, serif`;
}

/**
 * Smooth low-frequency 1D baseline drift (1.5px–4.2px across page width)
 * so handwriting breathes organically across the notebook rule without erratic bouncing.
 */
function createBaselineDriftFn(messiness: number, rng: () => number): (t: number) => number {
  const amp1 = (0.85 + messiness * 2.0) * (0.65 + rng() * 0.5);
  const amp2 = (0.45 + messiness * 1.15) * (0.5 + rng() * 0.6);
  const freq1 = 0.75 + rng() * 0.85;
  const freq2 = 1.7 + rng() * 1.3;
  const phase1 = rng() * Math.PI * 2;
  const phase2 = rng() * Math.PI * 2;
  const linearSlope = (rng() - 0.5) * (0.9 + messiness * 3.0);

  return (t: number) => {
    const wave =
      Math.sin(t * Math.PI * freq1 + phase1) * amp1 +
      Math.sin(t * Math.PI * freq2 + phase2) * amp2;
    return wave + (t - 0.5) * linearSlope;
  };
}

interface StyledWordToken {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

interface WrappedVisualLine {
  sourceIndex: number;
  blockType: BlockType;
  direction: TextDirection;
  isFirstSubline: boolean;
  fontSize: number;
  fontFamily: string;
  fontMeta?: FontOption;
  companionFamily?: string;
  companionScale?: number;
  lineAdvance: number;
  runs: TextRun[];
  messiness: number;
  pressureVariation: number;
  inkColor: string;
  measuredWidth: number;
  availableWidth: number;
}

interface PaginatedPage {
  lines: Array<{ visualLine: WrappedVisualLine; y: number }>;
  hasRtl: boolean;
  hasLtr: boolean;
}

function tokenizeRunsToWords(runs: TextRun[]): StyledWordToken[] {
  const tokens: StyledWordToken[] = [];
  for (const run of runs) {
    const parts = run.text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      tokens.push({
        text: part,
        bold: run.bold,
        italic: run.italic,
        underline: run.underline,
      });
    }
  }
  return tokens;
}

function mergeWordTokensToRuns(tokens: StyledWordToken[]): TextRun[] {
  const runs: TextRun[] = [];
  for (const tok of tokens) {
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.bold === tok.bold &&
      prev.italic === tok.italic &&
      prev.underline === tok.underline
    ) {
      prev.text += tok.text;
    } else {
      runs.push({ ...tok });
    }
  }
  return runs;
}

function wrapRunsForLine(
  ctx: CanvasRenderingContext2D,
  line: DocumentLine,
  override: LineOverride | undefined,
  config: HandwritingConfig,
  penProfile: PenProfileSpec
): WrappedVisualLine[] {
  const direction: TextDirection =
    override?.direction && override.direction !== 'auto'
      ? override.direction
      : line.direction;

  const fontFamily = getActiveFontFamily(config, direction);
  const fontMeta = getFontMeta(fontFamily, direction);
  const fontAdjustment = fontMeta?.scaleAdjustment ?? 1.0;
  const headingScale = HEADING_SIZE_SCALES[line.blockType] ?? 1.0;
  const inlineScale = line.inlineFontScale ?? 1.0;
  const overrideSizeScale = override?.fontSizeMultiplier ?? 1.0;

  const fontSize = Math.max(
    12,
    config.baseFontSize * fontAdjustment * headingScale * inlineScale * overrideSizeScale
  );

  const isHeading = line.blockType.startsWith('h');
  const isMajorHeading = line.blockType === 'h1' || line.blockType === 'h2';
  const blockSpacingMult =
    line.blockType === 'blank'
      ? config.blankLineSpacing
      : isHeading
      ? config.headingLineSpacing
      : config.normalLineSpacing;

  const overrideSpacingMult = override?.lineSpacingMultiplier ?? 1.0;
  const lineAdvance = Math.max(
    fontSize * 0.9,
    config.baseLineSpacing * blockSpacingMult * overrideSpacingMult
  );

  const messiness =
    override?.messiness !== undefined ? override.messiness : config.messiness;
  const pressureVariation =
    override?.pressureVariation !== undefined
      ? override.pressureVariation
      : config.pressureVariation;
  const inkColor = override?.inkColor ?? config.inkColor;

  const useCompanion =
    direction === 'ltr' &&
    config.glyphVariantMixing &&
    !config.customEnglishFont &&
    Boolean(fontMeta?.companionFamily);

  const bulletIndent = line.blockType === 'bullet' ? Math.max(34, fontSize * 1.02) : 0;
  const maxWidth = Math.max(220, LOGICAL_WIDTH - config.marginX * 2 - bulletIndent);

  if (line.blockType === 'blank' || line.runs.length === 0) {
    return [
      {
        sourceIndex: line.index,
        blockType: 'blank',
        direction,
        isFirstSubline: true,
        fontSize,
        fontFamily,
        fontMeta,
        lineAdvance,
        runs: [],
        messiness,
        pressureVariation,
        inkColor,
        measuredWidth: 0,
        availableWidth: maxWidth,
      },
    ];
  }

  const tokens = tokenizeRunsToWords(line.runs);
  const wrappedLines: WrappedVisualLine[] = [];
  let currentTokens: StyledWordToken[] = [];
  let currentWidth = 0;

  const flushLine = () => {
    while (
      currentTokens.length > 0 &&
      /^\s+$/.test(currentTokens[currentTokens.length - 1].text)
    ) {
      const removed = currentTokens.pop()!;
      const { cssWeight } = resolveOpticalFontWeight(
        fontMeta,
        direction,
        config,
        penProfile,
        removed.bold,
        isMajorHeading
      );
      ctx.font = buildCanvasFont(fontFamily, fontSize, cssWeight, removed.italic);
      currentWidth -= ctx.measureText(removed.text).width;
    }
    const merged = mergeWordTokensToRuns(currentTokens);
    if (merged.length > 0) {
      wrappedLines.push({
        sourceIndex: line.index,
        blockType: line.blockType,
        direction,
        isFirstSubline: wrappedLines.length === 0,
        fontSize,
        fontFamily,
        fontMeta,
        companionFamily: useCompanion ? fontMeta?.companionFamily : undefined,
        companionScale: useCompanion ? fontMeta?.companionScale ?? 1 : undefined,
        lineAdvance,
        runs: merged,
        messiness,
        pressureVariation,
        inkColor,
        measuredWidth: Math.max(0, currentWidth),
        availableWidth: maxWidth,
      });
    }
    currentTokens = [];
    currentWidth = 0;
  };

  for (const token of tokens) {
    const isWhitespace = /^\s+$/.test(token.text);
    if (isWhitespace && currentTokens.length === 0) {
      continue;
    }

    const { cssWeight } = resolveOpticalFontWeight(
      fontMeta,
      direction,
      config,
      penProfile,
      token.bold,
      isMajorHeading
    );
    ctx.font = buildCanvasFont(fontFamily, fontSize, cssWeight, token.italic);
    const tokenWidth = ctx.measureText(token.text).width;

    if (!isWhitespace && tokenWidth > maxWidth && currentTokens.length === 0) {
      let chunk = '';
      for (const ch of token.text) {
        const nextWidth = ctx.measureText(chunk + ch).width;
        if (nextWidth > maxWidth && chunk.length > 0) {
          currentTokens.push({ ...token, text: chunk });
          currentWidth = ctx.measureText(chunk).width;
          flushLine();
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      if (chunk) {
        currentTokens.push({ ...token, text: chunk });
        currentWidth = ctx.measureText(chunk).width;
      }
      continue;
    }

    if (currentWidth + tokenWidth > maxWidth && currentTokens.length > 0) {
      flushLine();
      if (isWhitespace) continue;
    }

    currentTokens.push(token);
    currentWidth += tokenWidth;
  }

  flushLine();

  if (wrappedLines.length === 0) {
    wrappedLines.push({
      sourceIndex: line.index,
      blockType: 'blank',
      direction,
      isFirstSubline: true,
      fontSize,
      fontFamily,
      fontMeta,
      lineAdvance,
      runs: [],
      messiness,
      pressureVariation,
      inkColor,
      measuredWidth: 0,
      availableWidth: maxWidth,
    });
  }

  return wrappedLines;
}

function paginateLines(
  ctx: CanvasRenderingContext2D,
  lines: DocumentLine[],
  overrides: Record<number, LineOverride>,
  config: HandwritingConfig,
  penProfile: PenProfileSpec
): PaginatedPage[] {
  const pages: PaginatedPage[] = [];
  let currentPage: PaginatedPage = { lines: [], hasRtl: false, hasLtr: false };
  let y = config.marginTop + config.baseLineSpacing * 0.72;
  const maxY = LOGICAL_HEIGHT - config.marginBottom;

  for (const line of lines) {
    const override = overrides[line.index];
    const visualLines = wrapRunsForLine(ctx, line, override, config, penProfile);

    for (let i = 0; i < visualLines.length; i++) {
      const vl = visualLines[i];
      if (
        vl.isFirstSubline &&
        vl.blockType.startsWith('h') &&
        currentPage.lines.length > 0
      ) {
        y += config.baseLineSpacing * 0.34;
      }

      if (y > maxY && currentPage.lines.length > 0) {
        pages.push(currentPage);
        currentPage = { lines: [], hasRtl: false, hasLtr: false };
        y = config.marginTop + config.baseLineSpacing * 0.72;
      }

      if (vl.blockType !== 'blank') {
        if (vl.direction === 'rtl') currentPage.hasRtl = true;
        else currentPage.hasLtr = true;
      }

      currentPage.lines.push({ visualLine: vl, y });
      y += vl.lineAdvance;
    }
  }

  if (currentPage.lines.length > 0 || pages.length === 0) {
    pages.push(currentPage);
  }

  return pages;
}

// Cached tileable cellulose grain texture
let cachedGrainKey = '';
let cachedGrainCanvas: HTMLCanvasElement | null = null;

function getPaperGrainTile(seed: number, intensity: number): HTMLCanvasElement {
  const quantized = Math.round(intensity * 25);
  const key = `${seed % 17}_${quantized}`;
  if (cachedGrainCanvas && cachedGrainKey === key) {
    return cachedGrainCanvas;
  }

  const size = 256;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext('2d');
  if (!ctx) return tile;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  let x = ((seed + 31) * 747796405 + 2891336453) | 0;
  if (x === 0) x = 135792468;

  const alphaScale = intensity * 24;

  for (let i = 0; i < size * size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const n1 = (x >>> 0) / 4294967295;

    const isDark = n1 < 0.52;
    const px = i * 4;
    if (isDark) {
      data[px] = 118;
      data[px + 1] = 109;
      data[px + 2] = 95;
      data[px + 3] = Math.round(Math.pow(0.52 - n1, 0.85) * alphaScale * 2.0);
    } else {
      data[px] = 255;
      data[px + 1] = 253;
      data[px + 2] = 248;
      data[px + 3] = Math.round((n1 - 0.52) * alphaScale * 1.2);
    }
  }
  ctx.putImageData(img, 0, 0);

  const rng = createSeededRng(seed + 404);
  ctx.lineWidth = 0.65;
  for (let f = 0; f < 38; f++) {
    const fx = rng() * size;
    const fy = rng() * size;
    const len = 3 + rng() * 8;
    const ang = rng() * Math.PI * 2;
    ctx.strokeStyle = `rgba(128, 118, 102, ${(intensity * (0.035 + rng() * 0.045)).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + Math.cos(ang) * len, fy + Math.sin(ang) * len);
    ctx.stroke();
  }

  cachedGrainKey = key;
  cachedGrainCanvas = tile;
  return tile;
}

function drawPhysicalPaperAndRuling(
  ctx: CanvasRenderingContext2D,
  config: HandwritingConfig,
  page: PaginatedPage,
  pageSeed: number
) {
  ctx.fillStyle = config.paperColor;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

  if (config.paperGrain > 0.01) {
    const tile = getPaperGrainTile(pageSeed, config.paperGrain);
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern) {
      ctx.save();
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.restore();
    }

    const rng = createSeededRng(pageSeed + 511);
    ctx.save();
    for (let c = 0; c < 4; c++) {
      const cx = rng() * LOGICAL_WIDTH;
      const cy = rng() * LOGICAL_HEIGHT;
      const radius = 320 + rng() * 440;
      const g = ctx.createRadialGradient(cx, cy, 20, cx, cy, radius);
      const opacity = (config.paperGrain * 0.028).toFixed(4);
      g.addColorStop(0, `rgba(130, 118, 98, ${opacity})`);
      g.addColorStop(1, 'rgba(130, 118, 98, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    }
    ctx.restore();
  }

  if (config.showRuledLines) {
    ctx.save();
    ctx.strokeStyle = config.ruleLineColor;
    ctx.lineWidth = 1.0;
    ctx.globalAlpha = 0.52;

    const step = Math.max(24, config.baseLineSpacing * config.normalLineSpacing);
    const firstRuleY = config.marginTop + config.baseLineSpacing * 0.72 + 8;

    const headerRuleY = Math.max(48, config.marginTop - 10);
    ctx.beginPath();
    ctx.moveTo(0, headerRuleY);
    ctx.lineTo(LOGICAL_WIDTH, headerRuleY);
    ctx.stroke();

    for (let y = firstRuleY; y < LOGICAL_HEIGHT - config.marginBottom * 0.45; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(LOGICAL_WIDTH, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (config.showMarginLine) {
    ctx.save();
    ctx.strokeStyle = config.marginLineColor;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = 0.5;

    const showLeft = page.hasLtr || !page.hasRtl;
    const showRight = page.hasRtl;

    if (showLeft) {
      const leftX = Math.max(40, config.marginX - 24);
      ctx.beginPath();
      ctx.moveTo(leftX, 0);
      ctx.lineTo(leftX, LOGICAL_HEIGHT);
      ctx.stroke();
    }

    if (showRight) {
      const rightX = Math.min(LOGICAL_WIDTH - 40, LOGICAL_WIDTH - config.marginX + 24);
      ctx.beginPath();
      ctx.moveTo(rightX, 0);
      ctx.lineTo(rightX, LOGICAL_HEIGHT);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawLightingAndSpineShadows(
  ctx: CanvasRenderingContext2D,
  config: HandwritingConfig,
  page: PaginatedPage
) {
  if (config.spineLighting <= 0.01) return;

  const s = config.spineLighting;

  ctx.save();
  const spineOnRight = page.hasRtl && !page.hasLtr;
  const spineWidth = 140;
  const spineGrad = spineOnRight
    ? ctx.createLinearGradient(LOGICAL_WIDTH, 0, LOGICAL_WIDTH - spineWidth, 0)
    : ctx.createLinearGradient(0, 0, spineWidth, 0);

  spineGrad.addColorStop(0, `rgba(28, 25, 22, ${(s * 0.13).toFixed(3)})`);
  spineGrad.addColorStop(0.32, `rgba(38, 34, 30, ${(s * 0.048).toFixed(3)})`);
  spineGrad.addColorStop(1, 'rgba(38, 34, 30, 0)');
  ctx.fillStyle = spineGrad;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

  const overheadGrad = ctx.createLinearGradient(
    LOGICAL_WIDTH * 0.85,
    0,
    LOGICAL_WIDTH * 0.15,
    LOGICAL_HEIGHT
  );
  overheadGrad.addColorStop(0, `rgba(255, 255, 252, ${(s * 0.04).toFixed(3)})`);
  overheadGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0)');
  overheadGrad.addColorStop(1, `rgba(30, 27, 24, ${(s * 0.075).toFixed(3)})`);
  ctx.fillStyle = overheadGrad;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
  ctx.restore();
}

/**
 * Draws crisp fine-tip strokes governed independently by:
 * - penProfile (physical tip width: 0.3mm fine ballpoint uses ZERO artificial stroke widening)
 * - inkDensity (base optical darkness/saturation independent of stroke width)
 * - localPressure (smooth continuous [-1, +1] pressure across line & word, never jumping randomly)
 * - tool (ballpoint / pencil / gel / marker ink behavior)
 * - restrained emphasis passes ONLY for explicit **bold** or H1/H2 when native weight step isn't available
 */
function drawPenStrokeText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  rgb: RgbColor,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  inkDensity: number,
  pressureVariation: number,
  localPressure: number,
  emphasisMode: 'none' | 'bold' | 'heading',
  needsRestrainedStrokePass: boolean,
  rng: () => number
) {
  const toolDensityBase =
    tool === 'pencil'
      ? inkDensity * 0.84
      : tool === 'marker'
      ? inkDensity * 0.86
      : tool === 'gel'
      ? Math.min(1, inkDensity * 1.03)
      : inkDensity;

  const pressureRange =
    tool === 'pencil'
      ? 0.18
      : tool === 'gel'
      ? 0.07
      : penProfile.densityFluctuation;

  // Gradual continuous pressure modulation across words and lines (never random per-glyph flickering)
  const pressureShift = localPressure * pressureVariation * pressureRange;
  const primaryAlpha = Math.max(
    0.6,
    Math.min(0.97, toolDensityBase * (1 + pressureShift))
  );

  // Subtle Beer-Lambert pigment depth response to continuous contact pressure
  let r = rgb.r;
  let g = rgb.g;
  let b = rgb.b;
  if (localPressure > 0.15 && pressureVariation > 0.02) {
    const darken = Math.min(0.11, (localPressure - 0.15) * pressureVariation * 0.11);
    const mul = 1 - darken;
    r = Math.round(r * mul);
    g = Math.round(g * mul);
    b = Math.round(b * mul);
  } else if (localPressure < -0.2 && pressureVariation > 0.02) {
    const lift = Math.min(0.08, (-localPressure - 0.2) * pressureVariation * 0.08);
    r = Math.round(r + (210 - r) * lift);
    g = Math.round(g + (214 - g) * lift);
    b = Math.round(b + (222 - b) * lift);
  }

  ctx.shadowBlur = 0;

  if (tool === 'marker') {
    // Only marker explicitly uses broader soft translucent strokes
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(primaryAlpha * 0.8).toFixed(3)})`;
    ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(primaryAlpha * 0.3).toFixed(3)})`;
    ctx.shadowBlur = 0.65;
    ctx.fillText(text, x, y);
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(primaryAlpha * 0.48).toFixed(3)})`;
    ctx.fillText(text, x + 0.5, y + 0.22);
    return;
  }

  // Pass 1: Crisp core stroke (exact glyph outline — zero artificial widening on 0.3mm fine ballpoint!)
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${primaryAlpha.toFixed(3)})`;
  ctx.fillText(text, x, y);

  // Pass 2: Pen-profile width calibration ONLY for 0.5mm standard ballpoint / 0.7mm gel
  if (penProfile.strokeReinforcementPx > 0.01) {
    const rAlpha = Math.min(
      0.85,
      primaryAlpha *
        penProfile.reinforcementAlpha *
        (0.94 + localPressure * pressureVariation * 0.1)
    );
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${rAlpha.toFixed(3)})`;
    ctx.fillText(
      text,
      x + penProfile.strokeReinforcementPx,
      y + penProfile.strokeReinforcementPx * 0.45
    );
  }

  // Pencil dry-graphite micro-tooth without thickening strokes
  if (tool === 'pencil') {
    const toothAlpha = primaryAlpha * 0.22 * (0.65 + rng() * 0.35);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${toothAlpha.toFixed(3)})`;
    ctx.fillText(text, x + 0.14, y - 0.12);
  }

  // Pass 3: Restrained emphasis ONLY for explicit **bold** or H1/H2 when native weight step wasn't used
  if (needsRestrainedStrokePass && emphasisMode !== 'none') {
    const offset =
      emphasisMode === 'bold'
        ? penProfile.boldOffsetPx
        : penProfile.headingOffsetPx;
    const eAlpha =
      primaryAlpha *
      (emphasisMode === 'bold'
        ? penProfile.boldPassAlpha
        : penProfile.headingPassAlpha);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.85, eAlpha).toFixed(3)})`;
    ctx.fillText(text, x + offset, y + offset * 0.25);
  }
}

/**
 * Draws an organic hand-drawn underline calibrated to the active pen profile width
 * and inheriting the exact selected ink color (clean rgba(r, g, b, alpha)).
 */
function drawOrganicUnderline(
  ctx: CanvasRenderingContext2D,
  startX: number,
  endX: number,
  baselineY: number,
  fontSize: number,
  rgb: RgbColor,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  inkDensity: number,
  messiness: number,
  pressureVariation: number,
  localPressure: number,
  rng: () => number
) {
  const width = Math.abs(endX - startX);
  if (width < 4) return;

  const yOffset = Math.max(4, fontSize * 0.14);
  const underlineY = baselineY + yOffset;
  const alpha = Math.max(
    0.56,
    Math.min(0.92, inkDensity * 0.82 * (1 + localPressure * pressureVariation * 0.1))
  );

  ctx.save();
  ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;
  ctx.lineWidth =
    tool === 'marker'
      ? Math.max(2.0, penProfile.underlineWidthPx * 1.7)
      : penProfile.underlineWidthPx;
  ctx.lineCap = 'round';

  const midX = (startX + endX) / 2;
  const wave = (rng() - 0.5) * (0.8 + messiness * 2.4);
  const endDrift = (rng() - 0.5) * (0.6 + messiness * 1.8);

  ctx.beginPath();
  ctx.moveTo(startX, underlineY + (rng() - 0.5) * messiness * 1.1);
  ctx.quadraticCurveTo(midX, underlineY + wave, endX, underlineY + endDrift);
  ctx.stroke();
  ctx.restore();
}

function drawBulletDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  baselineY: number,
  fontSize: number,
  rgb: RgbColor,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  inkDensity: number,
  messiness: number,
  rng: () => number
) {
  const radius = Math.max(2.0, fontSize * penProfile.bulletRadiusScale);
  const cy = baselineY - fontSize * 0.28 + (rng() - 0.5) * messiness * 1.8;
  const alpha = tool === 'pencil' ? inkDensity * 0.78 : inkDensity * 0.92;

  ctx.save();
  ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.min(0.96, alpha).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(
    x + (rng() - 0.5) * messiness * 1.6,
    cy,
    radius * (0.9 + rng() * 0.2),
    radius * (0.86 + rng() * 0.2),
    (rng() - 0.5) * 0.6,
    0,
    Math.PI * 2
  );
  ctx.fill();
  ctx.restore();
}

function renderLtrVisualLine(
  ctx: CanvasRenderingContext2D,
  vl: WrappedVisualLine,
  baseY: number,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  lineSeed: number,
  rng: () => number
) {
  const rgb = hexToRgb(vl.inkColor);
  const isMajorHeading = vl.blockType === 'h1' || vl.blockType === 'h2';
  const bulletIndent = vl.blockType === 'bullet' ? Math.max(34, vl.fontSize * 1.02) : 0;

  // Natural per-line margin indent variance (±2.5px to ±7px)
  const marginJitter = (rng() * 2 - 1) * (2.5 + vl.messiness * 4.5);
  const startX = config.marginX + bulletIndent + marginJitter;
  let cursorX = startX;

  const baselineDrift = createBaselineDriftFn(vl.messiness, rng);
  const pressureAt = createContinuousPressureModel(lineSeed);
  const fillRatio = vl.availableWidth > 0 ? vl.measuredWidth / vl.availableWidth : 0;
  const needsEdgeSqueeze = fillRatio > 0.74;

  // Precompute word-internal progress [0..1] for smooth pen-down -> steady -> pen-lift pressure
  const fullText = vl.runs.map((r) => r.text).join('');
  const charWordProgress = new Float32Array(fullText.length);
  let wIdx = 0;
  while (wIdx < fullText.length) {
    if (/\s/.test(fullText[wIdx])) {
      charWordProgress[wIdx] = 0.5;
      wIdx++;
      continue;
    }
    const wStart = wIdx;
    while (wIdx < fullText.length && !/\s/.test(fullText[wIdx])) {
      wIdx++;
    }
    const wLen = wIdx - wStart;
    for (let k = 0; k < wLen; k++) {
      charWordProgress[wStart + k] = wLen <= 1 ? 0.35 : k / (wLen - 1);
    }
  }

  if (vl.blockType === 'bullet' && vl.isFirstSubline) {
    drawBulletDot(
      ctx,
      config.marginX + bulletIndent * 0.42 + marginJitter * 0.5,
      baseY + baselineDrift(0),
      vl.fontSize,
      rgb,
      config.tool,
      penProfile,
      config.inkDensity,
      vl.messiness,
      rng
    );
  }

  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Coordinated, natural student handwriting perturbation (never deliberately chaotic)
  const maxRotRad = ((1.1 + vl.messiness * 1.7) * Math.PI) / 180;
  const maxScaleJitter = 0.02 + vl.messiness * 0.026;
  const maxCharY = 0.75 + vl.messiness * 1.25;
  const maxKernJitter = 0.35 + vl.messiness * 0.9;

  let globalCharIdx = 0;

  for (const run of vl.runs) {
    const emphasisMode: 'none' | 'bold' | 'heading' = run.bold
      ? 'bold'
      : isMajorHeading
      ? 'heading'
      : 'none';

    const { cssWeight, needsRestrainedStrokePass } = resolveOpticalFontWeight(
      vl.fontMeta,
      'ltr',
      config,
      penProfile,
      run.bold,
      isMajorHeading
    );

    const primaryFont = buildCanvasFont(vl.fontFamily, vl.fontSize, cssWeight, run.italic);
    const variantFont =
      vl.companionFamily && vl.companionScale
        ? buildCanvasFont(
            vl.companionFamily,
            vl.fontSize * vl.companionScale,
            400,
            run.italic
          )
        : null;

    ctx.font = primaryFont;
    const runStartX = cursorX;
    const startProgress = Math.max(0, Math.min(1, (cursorX - startX) / vl.availableWidth));
    const runStartY = baseY + baselineDrift(startProgress);

    for (let i = 0; i < run.text.length; i++) {
      const ch = run.text[i];
      const wordProg = charWordProgress[globalCharIdx] ?? 0.5;
      globalCharIdx++;

      const progress = Math.max(0, Math.min(1, (cursorX - startX) / vl.availableWidth));
      const edgeFactor =
        needsEdgeSqueeze && progress > 0.7
          ? 1 - ((progress - 0.7) / 0.3) * (0.06 + vl.messiness * 0.05)
          : 1;

      const useVariant =
        variantFont !== null &&
        VARIANT_CANDIDATE_CHARS.has(ch) &&
        rng() < 0.14 + vl.messiness * 0.09;

      ctx.font = useVariant && variantFont ? variantFont : primaryFont;
      const charWidth = ctx.measureText(ch).width;

      if (ch === ' ') {
        const spaceJitter = (rng() * 2 - 1) * (0.65 + vl.messiness * 1.9);
        const squeezedSpace = charWidth * (edgeFactor < 1 ? edgeFactor * 0.93 : 1);
        cursorX += Math.max(charWidth * 0.66, squeezedSpace + spaceJitter);
        continue;
      }

      const localPressure = pressureAt(progress, wordProg);
      // Very restrained ballpoint pressure-to-geometry coupling (±1.2% max, zero calligraphic contrast)
      const pressureGeoScale = 1 + localPressure * vl.pressureVariation * 0.012;

      const charJitterX = (rng() * 2 - 1) * (0.28 + vl.messiness * 0.8);
      const charJitterY = (rng() * 2 - 1) * maxCharY;
      const charAngle = (rng() * 2 - 1) * maxRotRad;
      const scaleX = (1 + (rng() * 2 - 1) * maxScaleJitter) * edgeFactor * pressureGeoScale;
      const scaleY = (1 + (rng() * 2 - 1) * maxScaleJitter) * pressureGeoScale;
      const yAtCursor = baseY + baselineDrift(progress) + charJitterY;

      ctx.save();
      ctx.translate(cursorX + charJitterX, yAtCursor);
      ctx.rotate(charAngle);
      ctx.scale(scaleX, scaleY);

      drawPenStrokeText(
        ctx,
        ch,
        0,
        0,
        rgb,
        config.tool,
        penProfile,
        config.inkDensity,
        vl.pressureVariation,
        localPressure,
        emphasisMode,
        needsRestrainedStrokePass,
        rng
      );

      ctx.restore();

      const kerningDrift = (rng() * 2 - 1) * maxKernJitter;
      cursorX += charWidth * scaleX + kerningDrift;
    }

    if (run.underline && run.text.trim().length > 0) {
      const endProgress = Math.max(0, Math.min(1, (cursorX - startX) / vl.availableWidth));
      const runEndY = baseY + baselineDrift(endProgress);
      const midPressure = pressureAt((startProgress + endProgress) * 0.5, 0.5);
      drawOrganicUnderline(
        ctx,
        runStartX,
        cursorX,
        (runStartY + runEndY) / 2,
        vl.fontSize,
        rgb,
        config.tool,
        penProfile,
        config.inkDensity,
        vl.messiness,
        vl.pressureVariation,
        midPressure,
        rng
      );
    }
  }
}

/**
 * Arabic / RTL shaping-safe renderer:
 * Renders connected Arabic words intact (never character-by-character) so contextual
 * forms, ligatures, diacritics, and mixed Latin/punctuation bidi ordering stay exact.
 */
function renderRtlVisualLine(
  ctx: CanvasRenderingContext2D,
  vl: WrappedVisualLine,
  baseY: number,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  lineSeed: number,
  rng: () => number
) {
  const rgb = hexToRgb(vl.inkColor);
  const isMajorHeading = vl.blockType === 'h1' || vl.blockType === 'h2';
  const bulletIndent = vl.blockType === 'bullet' ? Math.max(34, vl.fontSize * 1.02) : 0;

  const marginJitter = (rng() * 2 - 1) * (2.5 + vl.messiness * 4.5);
  const rightEdge = LOGICAL_WIDTH - config.marginX - bulletIndent + marginJitter;
  const baselineDrift = createBaselineDriftFn(vl.messiness, rng);
  const pressureAt = createContinuousPressureModel(lineSeed);

  const fillRatio = vl.availableWidth > 0 ? vl.measuredWidth / vl.availableWidth : 0;
  const needsEdgeSqueeze = fillRatio > 0.74;

  if (vl.blockType === 'bullet' && vl.isFirstSubline) {
    drawBulletDot(
      ctx,
      LOGICAL_WIDTH - config.marginX - bulletIndent * 0.42 + marginJitter * 0.5,
      baseY + baselineDrift(0),
      vl.fontSize,
      rgb,
      config.tool,
      penProfile,
      config.inkDensity,
      vl.messiness,
      rng
    );
  }

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';

  let cursorX = rightEdge;
  const maxWordRotRad = ((0.75 + vl.messiness * 1.25) * Math.PI) / 180;
  const maxWordScale = 0.018 + vl.messiness * 0.022;
  const maxWordY = 0.75 + vl.messiness * 1.25;

  for (const run of vl.runs) {
    const emphasisMode: 'none' | 'bold' | 'heading' = run.bold
      ? 'bold'
      : isMajorHeading
      ? 'heading'
      : 'none';

    const { cssWeight, needsRestrainedStrokePass } = resolveOpticalFontWeight(
      vl.fontMeta,
      'rtl',
      config,
      penProfile,
      run.bold,
      isMajorHeading
    );

    ctx.font = buildCanvasFont(vl.fontFamily, vl.fontSize, cssWeight, run.italic);

    const words = run.text.split(/(\s+)/);
    const runStartX = cursorX;
    const startProgress = Math.max(0, Math.min(1, (rightEdge - cursorX) / vl.availableWidth));
    const runStartY = baseY + baselineDrift(startProgress);

    for (const word of words) {
      if (!word) continue;
      const w = ctx.measureText(word).width;
      const progress = Math.max(0, Math.min(1, (rightEdge - cursorX) / vl.availableWidth));
      const edgeFactor =
        needsEdgeSqueeze && progress > 0.7
          ? 1 - ((progress - 0.7) / 0.3) * (0.06 + vl.messiness * 0.04)
          : 1;

      if (/^\s+$/.test(word)) {
        const spaceJitter = (rng() * 2 - 1) * (0.7 + vl.messiness * 1.8);
        cursorX -= Math.max(w * 0.68, w * edgeFactor + spaceJitter);
        continue;
      }

      const wordMidProgress = Math.max(
        0,
        Math.min(1, (rightEdge - (cursorX - w * 0.5)) / vl.availableWidth)
      );
      const localPressure = pressureAt(wordMidProgress, 0.42);
      const pressureGeoScale = 1 + localPressure * vl.pressureVariation * 0.01;

      const wordY = baseY + baselineDrift(progress) + (rng() * 2 - 1) * maxWordY;
      const wordAngle = (rng() * 2 - 1) * maxWordRotRad;
      const scaleX = (1 + (rng() * 2 - 1) * maxWordScale) * edgeFactor * pressureGeoScale;
      const scaleY = (1 + (rng() * 2 - 1) * maxWordScale) * pressureGeoScale;

      ctx.save();
      ctx.translate(cursorX, wordY);
      ctx.rotate(wordAngle);
      ctx.scale(scaleX, scaleY);

      drawPenStrokeText(
        ctx,
        word,
        0,
        0,
        rgb,
        config.tool,
        penProfile,
        config.inkDensity,
        vl.pressureVariation,
        localPressure,
        emphasisMode,
        needsRestrainedStrokePass,
        rng
      );

      ctx.restore();

      cursorX -= w * scaleX;
    }

    if (run.underline && run.text.trim().length > 0) {
      const endProgress = Math.max(0, Math.min(1, (rightEdge - cursorX) / vl.availableWidth));
      const runEndY = baseY + baselineDrift(endProgress);
      const midPressure = pressureAt((startProgress + endProgress) * 0.5, 0.5);
      drawOrganicUnderline(
        ctx,
        runStartX,
        cursorX,
        (runStartY + runEndY) / 2,
        vl.fontSize,
        rgb,
        config.tool,
        penProfile,
        config.inkDensity,
        vl.messiness,
        vl.pressureVariation,
        midPressure,
        rng
      );
    }
  }
}

function drawReverseBleedThrough(
  ctx: CanvasRenderingContext2D,
  bleedSourceInk: HTMLCanvasElement,
  pageWidth: number,
  pageHeight: number,
  renderScale: number,
  intensity: number
) {
  if (intensity <= 0.01) return;

  const halfW = Math.round(pageWidth * 0.5);
  const halfH = Math.round(pageHeight * 0.5);
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = halfW;
  blurCanvas.height = halfH;
  const bCtx = blurCanvas.getContext('2d');
  if (!bCtx) return;

  bCtx.save();
  bCtx.filter = `blur(${(1.6 * renderScale).toFixed(1)}px)`;
  bCtx.translate(halfW, 0);
  bCtx.scale(-1, 1);
  bCtx.drawImage(bleedSourceInk, 0, Math.round(12 * renderScale), halfW, halfH);
  bCtx.restore();

  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.014 + intensity * 0.032;
  ctx.drawImage(blurCanvas, 0, 0, pageWidth, pageHeight);
  ctx.restore();
}

function applyScannedPostProcess(
  sourceCanvas: HTMLCanvasElement,
  config: HandwritingConfig,
  renderScale: number,
  pageSeed: number
): HTMLCanvasElement {
  const pageWidth = sourceCanvas.width;
  const pageHeight = sourceCanvas.height;
  const rng = createSeededRng(pageSeed + 9973);
  const out = document.createElement('canvas');
  out.width = pageWidth;
  out.height = pageHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;

  ctx.fillStyle = '#E4E2DC';
  ctx.fillRect(0, 0, pageWidth, pageHeight);

  const rawAngle = (rng() * 2 - 1) * config.scanRotation;
  const angleDeg =
    config.scanRotation >= 0.2 && Math.abs(rawAngle) < 0.14
      ? (rawAngle >= 0 ? 1 : -1) * Math.min(config.scanRotation, 0.22)
      : rawAngle;
  const angleRad = (angleDeg * Math.PI) / 180;
  const scale = 1 - Math.abs(angleDeg) * 0.0075;

  ctx.save();
  ctx.translate(pageWidth / 2, pageHeight / 2);
  ctx.rotate(angleRad);
  ctx.scale(scale, scale);
  ctx.shadowColor = 'rgba(18, 22, 28, 0.22)';
  ctx.shadowBlur = 16 * renderScale;
  if (config.scanBlur > 0.01) {
    ctx.filter = `blur(${(config.scanBlur * renderScale).toFixed(2)}px)`;
  }
  ctx.drawImage(sourceCanvas, -pageWidth / 2, -pageHeight / 2);
  ctx.restore();

  if (config.scanNoise > 0.01 || config.scanContrast > 0.01) {
    const imgData = ctx.getImageData(0, 0, pageWidth, pageHeight);
    const data = imgData.data;
    const noiseAmp = config.scanNoise * 22;
    const contrastFactor = 1 + config.scanContrast * 0.52;

    let x = (pageSeed * 747796405 + 2891336453) | 0;
    if (x === 0) x = 123456789;

    for (let i = 0; i < data.length; i += 4) {
      let grain = 0;
      if (noiseAmp > 0.1) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        grain = ((x >>> 0) / 4294967295 - 0.5) * noiseAmp;
      }

      for (let c = 0; c < 3; c++) {
        let v = data[i + c];
        if (config.scanContrast > 0.01) {
          v = (v - 128) * contrastFactor + 128;
        }
        v += grain;
        data[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  if (config.scanVignette > 0.01) {
    const grad = ctx.createRadialGradient(
      pageWidth * 0.5,
      pageHeight * 0.5,
      pageWidth * 0.34,
      pageWidth * 0.5,
      pageHeight * 0.5,
      pageHeight * 0.7
    );
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(0.75, `rgba(28, 25, 23, ${(config.scanVignette * 0.09).toFixed(3)})`);
    grad.addColorStop(1, `rgba(20, 18, 16, ${(config.scanVignette * 0.3).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, pageWidth, pageHeight);
  }

  return out;
}

export interface RenderOptions {
  /** 150 DPI for fast interactive preview, 300 DPI for print-grade A4 PDF/PNG export */
  targetDpi?: 150 | 300;
}

export interface RenderResult {
  canvases: HTMLCanvasElement[];
  pagesMeta: RenderedPageMeta[];
}

export function renderDocumentToCanvases(
  lines: DocumentLine[],
  overrides: Record<number, LineOverride>,
  config: HandwritingConfig,
  options: RenderOptions = {}
): RenderResult {
  const targetDpi = options.targetDpi ?? PREVIEW_DPI;
  const renderScale = targetDpi / PREVIEW_DPI;
  const pageWidth = Math.round(LOGICAL_WIDTH * renderScale);
  const pageHeight = Math.round(LOGICAL_HEIGHT * renderScale);

  const penProfile = getPenProfile(config.penProfile);

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 10;
  measureCanvas.height = 10;
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    return { canvases: [], pagesMeta: [] };
  }

  const paginated = paginateLines(measureCtx, lines, overrides, config, penProfile);

  // Pass 1: Transparent offscreen ink layer with fine-tip stroke geometry & restrained micro-physics
  const inkLayers: HTMLCanvasElement[] = [];
  const lineIndexSets: number[][] = [];

  paginated.forEach((page, pageIdx) => {
    const inkCanvas = document.createElement('canvas');
    inkCanvas.width = pageWidth;
    inkCanvas.height = pageHeight;
    const inkCtx = inkCanvas.getContext('2d');
    if (!inkCtx) return;

    inkCtx.scale(renderScale, renderScale);

    const lineSet = new Set<number>();

    for (let i = 0; i < page.lines.length; i++) {
      const { visualLine, y } = page.lines[i];
      lineSet.add(visualLine.sourceIndex);
      if (visualLine.blockType === 'blank' || visualLine.runs.length === 0) {
        continue;
      }

      const lineSeed = config.randomSeed * 31337 + visualLine.sourceIndex * 997 + i * 53;
      const lineRng = createSeededRng(lineSeed);

      if (visualLine.direction === 'rtl') {
        renderRtlVisualLine(inkCtx, visualLine, y, config, penProfile, lineSeed, lineRng);
      } else {
        renderLtrVisualLine(inkCtx, visualLine, y, config, penProfile, lineSeed, lineRng);
      }
    }

    const pageSeed = config.randomSeed * 1009 + (pageIdx + 1) * 7919;
    if (
      config.edgeRoughness > 0.01 ||
      config.pressureVariation > 0.01 ||
      config.inkFlowVariation > 0.01 ||
      config.inkAccumulation > 0.01 ||
      config.terminalVariation > 0.01 ||
      config.paperGrain > 0.01
    ) {
      applyStrokeAwareInkDeposition(inkCanvas, {
        edgeRoughness: config.edgeRoughness,
        pressureVariation: config.pressureVariation,
        inkFlowVariation: config.inkFlowVariation,
        inkAccumulation: config.inkAccumulation,
        terminalVariation: config.terminalVariation,
        paperGrain: config.paperGrain,
        tool: config.tool,
        penProfile,
        renderScale,
        pageSeed,
      });
    }

    inkLayers.push(inkCanvas);
    lineIndexSets.push(Array.from(lineSet));
  });

  // Pass 2: Composite paper grain + ruling + bleed-through + multiplied ink + spine lighting + optional scan
  const canvases: HTMLCanvasElement[] = [];
  const pagesMeta: RenderedPageMeta[] = [];

  paginated.forEach((page, pageIdx) => {
    const sheetCanvas = document.createElement('canvas');
    sheetCanvas.width = pageWidth;
    sheetCanvas.height = pageHeight;
    const ctx = sheetCanvas.getContext('2d');
    if (!ctx) return;

    const pageSeed = config.randomSeed * 1009 + (pageIdx + 1) * 7919;

    ctx.save();
    ctx.scale(renderScale, renderScale);
    drawPhysicalPaperAndRuling(ctx, config, page, pageSeed);
    ctx.restore();

    if (config.bleedThrough > 0.01 && inkLayers.length > 0) {
      const bleedSource = inkLayers[(pageIdx + 1) % inkLayers.length];
      if (bleedSource) {
        drawReverseBleedThrough(
          ctx,
          bleedSource,
          pageWidth,
          pageHeight,
          renderScale,
          config.bleedThrough
        );
      }
    }

    const inkCanvas = inkLayers[pageIdx];
    if (inkCanvas) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(inkCanvas, 0, 0);
      ctx.restore();
    }

    ctx.save();
    ctx.scale(renderScale, renderScale);
    drawLightingAndSpineShadows(ctx, config, page);
    ctx.restore();

    const finalCanvas = config.scanEnabled
      ? applyScannedPostProcess(sheetCanvas, config, renderScale, pageSeed)
      : sheetCanvas;

    canvases.push(finalCanvas);
    pagesMeta.push({
      pageNumber: pageIdx + 1,
      lineIndices: lineIndexSets[pageIdx] ?? [],
      hasRtl: page.hasRtl,
      hasLtr: page.hasLtr,
    });
  });

  return { canvases, pagesMeta };
}
