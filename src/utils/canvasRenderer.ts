import { ARABIC_FONTS, ENGLISH_FONTS, MY_HANDWRITING_FONT } from '../constants/fontsAndPresets';
import { getPenProfile } from '../constants/penProfiles';
import {
  buildVariantMap,
  createGlyphRng,
  DEFAULT_GLYPH_SPACE_PX,
  getEffectiveMetrics,
  pickNonRepeatingVariant,
} from '../glyph-test/variantPicker';
import {
  computeMeanNormalizedOWidth,
  computePairInkAdvanceNorm,
  DEFAULT_CENTERLINE_PRESSURE,
  DEFAULT_CENTERLINE_SMOOTHING,
  DEFAULT_CENTERLINE_WIDTH_PX,
  DEFAULT_TAPER_LENGTH_PCT,
  DEFAULT_TAPER_STRENGTH,
  getCenterlineGlyphCanvas,
  getGlyphInkProfile,
  type GlyphInkProfile,
} from '../glyph-test/centerlineEngine';
import type { GlyphEntry, GlyphMetrics, LoadedGlyphData, SheetInfo } from '../glyph-test/types';
import {
  applyBallpointInkTexture,
  applyStrokeAwareInkDeposition,
  createContinuousPressureModel,
  createGlyphInkSessionModel,
  resolveGlyphInkStyle,
  splitArabicNonJoiningClusters,
  type ResolvedGlyphInkStyle,
} from './inkDeposition';
import {
  deterministicSignedUnit,
  hashLineWordSeed,
  resolveGlobalSpacing,
  resolveParagraph,
  resolveSpacing,
  type ResolvedParagraph,
  type ResolvedSpacing,
} from './spacingResolver';
import { releaseCanvas } from './canvasDiagnostics';
import { detectTextDirection } from './documentParser';
import type {
  BlockSpacingOverrides,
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
  'n',
  'r',
  'd',
  'l',
  'h',
  'u',
]);

// Connected cursive Latin fonts that benefit from smoother adjacent letter ink correlation
export const CURSIVE_CONNECTED_FONTS = new Set([
  'Cedarville Cursive',
  'La Belle Aurore',
  'Homemade Apple',
  'Dancing Script',
  'Satisfy',
  'Alex Brush',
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

interface PlacedRenderGlyph {
  kind: 'glyph' | 'space' | 'missing';
  char: string;
  x: number;
  advance: number;
  underline: boolean;
  wordOffsetY: number;
  tintSlot: number;
  glyph?: GlyphEntry;
  sheet?: SheetInfo;
  metrics?: GlyphMetrics;
  /** True when x already includes exact ink-distance positioning (no leftOffset added) */
  usesInkDrawX?: boolean;
  /** Ink bounding edges relative to line startX (used for crisp underlines in ink-distance mode) */
  inkLeftX?: number;
  inkRightX?: number;
}

interface GlyphVisualLineData {
  items: PlacedRenderGlyph[];
  glyphScale: number;
  bulletIndent: number;
}

interface WrappedVisualLine {
  sourceIndex: number;
  sublineIndex?: number;
  isLastSubline?: boolean;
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
  spacing?: ResolvedSpacing;
  paragraph?: ResolvedParagraph;
  glyphLine?: GlyphVisualLineData;
}

function applyUnderlineOverride(
  runs: TextRun[],
  underlineOverride: 'on' | 'off' | null
): TextRun[] {
  if (!underlineOverride) return runs;
  const forceOn = underlineOverride === 'on';
  return runs.map((r) => (r.underline === forceOn ? r : { ...r, underline: forceOn }));
}

function computeParagraphPlacement(
  vl: WrappedVisualLine,
  config: HandwritingConfig,
  bulletIndent: number,
  isRtl: boolean,
  spaceCount: number,
  avgNormalSpacePx: number
): {
  boxLeft: number;
  boxRight: number;
  startOffsetX: number;
  bulletX: number;
  justifyExtraPerSpace: number;
} {
  const p = vl.paragraph;
  const indentLeft = p ? Math.max(0, p.indentLeft.value) : 0;
  const indentRight = p ? Math.max(0, p.indentRight.value) : 0;
  const indentFirst = p && vl.isFirstSubline ? p.indentFirstLine.value : 0;

  let boxLeft = Math.max(20, config.marginX + indentLeft + (isRtl ? 0 : bulletIndent + indentFirst));
  let boxRight = Math.min(
    LOGICAL_WIDTH - 20,
    LOGICAL_WIDTH - config.marginX - indentRight - (isRtl ? bulletIndent + indentFirst : 0)
  );
  if (boxRight - boxLeft < 140) {
    boxRight = Math.min(LOGICAL_WIDTH - 20, boxLeft + 140);
  }
  const boxWidth = boxRight - boxLeft;
  const align = p?.alignment.value ?? (isRtl ? 'right' : 'left');
  const alignVarPx = p?.alignmentVariation.value ?? 0;
  const alignJitter =
    alignVarPx > 0.001
      ? deterministicSignedUnit(
          config.randomSeed,
          vl.sourceIndex,
          vl.sublineIndex ?? 0,
          0,
          5171
        ) * alignVarPx
      : 0;

  let justifyExtraPerSpace = 0;
  if (
    align === 'justify' &&
    !vl.isLastSubline &&
    spaceCount > 0 &&
    vl.measuredWidth < boxWidth &&
    avgNormalSpacePx > 0.5
  ) {
    const slack = boxWidth - vl.measuredWidth;
    const perSpace = slack / spaceCount;
    // Never justify lines that would need word gaps over twice the normal size
    if (perSpace <= avgNormalSpacePx) {
      justifyExtraPerSpace = perSpace;
    }
  }

  let startOffsetX = 0;
  if (isRtl) {
    if (align === 'left') {
      startOffsetX = boxLeft + vl.measuredWidth + alignJitter;
    } else if (align === 'center') {
      startOffsetX = boxLeft + (boxWidth + vl.measuredWidth) * 0.5 + alignJitter;
    } else {
      // right or justify (visual right edge of page)
      startOffsetX = boxRight + alignJitter;
    }
  } else {
    if (align === 'right') {
      startOffsetX = boxRight - vl.measuredWidth + alignJitter;
    } else if (align === 'center') {
      startOffsetX = boxLeft + (boxWidth - vl.measuredWidth) * 0.5 + alignJitter;
    } else {
      // left or justify (visual left edge of page)
      startOffsetX = boxLeft + alignJitter;
    }
  }

  const bulletX = isRtl
    ? Math.min(LOGICAL_WIDTH - 12, boxRight + bulletIndent * 0.58)
    : Math.max(12, boxLeft - bulletIndent * 0.58);

  return { boxLeft, boxRight, startOffsetX, bulletX, justifyExtraPerSpace };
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

function isMyHandwritingActive(
  config: HandwritingConfig,
  direction: TextDirection
): boolean {
  return (
    direction === 'ltr' &&
    !config.customEnglishFont &&
    config.englishFont === MY_HANDWRITING_FONT
  );
}

interface GlyphLayoutContext {
  data: LoadedGlyphData;
  variantMap: Map<string, GlyphEntry[]>;
  lastVariantByChar: Map<string, number>;
  rng: () => number;
  missingChars: Set<string>;
}

/**
 * Wraps Latin lines using the exact real advance widths of the selected non-repeating
 * scanned glyph PNGs so line breaks match rendered pixel placement identically.
 */
function wrapGlyphRunsForLine(
  line: DocumentLine,
  override: LineOverride | undefined,
  config: HandwritingConfig,
  glyphCtx: GlyphLayoutContext,
  blockSpacingOverrides?: BlockSpacingOverrides
): WrappedVisualLine[] {
  const direction: TextDirection = 'ltr';
  const fontFamily = MY_HANDWRITING_FONT;
  const fontMeta = getFontMeta(fontFamily, direction);
  const resolvedParagraph = resolveParagraph(
    config,
    blockSpacingOverrides,
    line.blockType,
    direction,
    override
  );
  const headingScale = HEADING_SIZE_SCALES[line.blockType] ?? 1.0;
  const inlineScale = line.inlineFontScale ?? 1.0;
  const overrideSizeScale = resolvedParagraph.fontSizeMultiplier.value;

  const fontSize = Math.max(
    12,
    config.baseFontSize * headingScale * inlineScale * overrideSizeScale
  );
  const isHeading = line.blockType.startsWith('h');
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
  const bulletIndent = line.blockType === 'bullet' ? Math.max(34, fontSize * 1.02) : 0;
  const extraIndent = resolvedParagraph.hasAnyOverride
    ? Math.max(0, resolvedParagraph.indentLeft.value) +
      Math.max(0, resolvedParagraph.indentRight.value)
    : 0;
  const maxWidth = Math.max(180, LOGICAL_WIDTH - config.marginX * 2 - bulletIndent - extraIndent);
  const { manifest, overrides, images, centerlines, fallbackIds, reversedStrokes, strokeEdits } = glyphCtx.data;
  const glyphScale = (fontSize * 0.72) / manifest.commonCapHeightPx;
  const useInkSpacing = config.myHandwritingInkSpacing ?? true;
  const meanOWidthNorm = computeMeanNormalizedOWidth(manifest);
  const baseStrokeWidth = Math.max(
    2.5,
    Math.min(14.0, config.myHandwritingStrokeWidth ?? DEFAULT_CENTERLINE_WIDTH_PX)
  );
  const smoothing = Math.max(
    0,
    Math.min(1, config.myHandwritingSmoothing ?? DEFAULT_CENTERLINE_SMOOTHING)
  );
  const pressureStrength = Math.max(
    0,
    Math.min(3, config.myHandwritingPressureStrength ?? DEFAULT_CENTERLINE_PRESSURE)
  );
  const taperStrength = Math.max(
    0,
    Math.min(1, config.myHandwritingTaperStrength ?? DEFAULT_TAPER_STRENGTH)
  );
  const taperLengthPct = Math.max(
    0.03,
    Math.min(0.4, config.myHandwritingTaperLengthPct ?? DEFAULT_TAPER_LENGTH_PCT)
  );

  // Resolve effective spacing: line override > block-type override > global Style default
  const resolvedSpacing = resolveSpacing(
    config,
    blockSpacingOverrides,
    line.blockType,
    override
  );

  // Ink-distance spacing parameters (relative to mean normalized "o" width)
  const targetLetterGapNorm =
    Math.max(0.02, Math.min(0.45, resolvedSpacing.letterGap.value)) * meanOWidthNorm;
  const letterGapVariation = Math.max(
    0,
    Math.min(0.8, resolvedSpacing.letterGapVariation.value)
  );
  const minLetterGapNorm = Math.max(3.5, targetLetterGapNorm * 0.42);

  const wordGapVariation = Math.max(0, Math.min(0.8, resolvedSpacing.wordGapVariation.value));
  const targetWordGapNorm =
    Math.max(0.3, Math.min(1.5, resolvedSpacing.wordGapRatio.value)) * meanOWidthNorm;
  const minWordGapNorm = Math.max(targetLetterGapNorm * 2.2, meanOWidthNorm * 0.28);

  // Old metrics spacing parameters (preserved behind toggle for side-by-side comparison)
  const wordGapBase = config.myHandwritingWordGapBase ?? DEFAULT_GLYPH_SPACE_PX;
  const baseSpacePx = wordGapBase * glyphScale;
  const inkColor = resolvedParagraph.inkColor.value;
  const messiness =
    override?.messiness !== undefined ? override.messiness : config.messiness;
  const pressureVariation =
    override?.pressureVariation !== undefined
      ? override.pressureVariation
      : config.pressureVariation;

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

  // Group into word / whitespace tokens preserving underline state per character
  interface CharEntry {
    char: string;
    underline: boolean;
    bold: boolean;
    italic: boolean;
  }
  const tokens: Array<{ isSpace: boolean; chars: CharEntry[] }> = [];
  for (const run of line.runs) {
    const parts = run.text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      const isSpace = /^\s+$/.test(part);
      const chars = Array.from(part).map((char) => ({
        char,
        underline: run.underline,
        bold: run.bold,
        italic: run.italic,
      }));
      const prev = tokens[tokens.length - 1];
      if (prev && prev.isSpace === isSpace) {
        prev.chars.push(...chars);
      } else {
        tokens.push({ isSpace, chars });
      }
    }
  }

  // Per-line variant history so editing one line never shifts another line's variants or random draws
  const lineLastVariantByChar = new Map<string, number>();

  const measureLegacySpaceGap = (chars: CharEntry[], spaceIdx: number): number => {
    const unitCount = chars.reduce((sum, c) => sum + (c.char === '\t' ? 2.5 : 1), 0);
    const jitter =
      deterministicSignedUnit(config.randomSeed, line.index, spaceIdx, 0, 2311) *
      wordGapVariation;
    const factor = Math.max(0.45, 1 + jitter);
    return baseSpacePx * unitCount * factor;
  };

  const measureInkWordGapNorm = (chars: CharEntry[], spaceIdx: number): number => {
    const unitCount = chars.reduce((sum, c) => sum + (c.char === '\t' ? 2.5 : 1), 0);
    const jitter =
      deterministicSignedUnit(config.randomSeed, line.index, spaceIdx, 0, 2311) *
      wordGapVariation;
    return Math.max(minWordGapNorm * unitCount, targetWordGapNorm * unitCount * (1 + jitter));
  };

  const buildSyntheticProfile = (widthNorm: number): GlyphInkProfile => {
    const binPx = 2;
    const minY = -160;
    const rows = Math.ceil((100 - minY) / binPx);
    const left = new Float32Array(rows);
    const right = new Float32Array(rows);
    left.fill(Infinity);
    right.fill(-Infinity);
    const topBin = Math.max(0, Math.floor((-manifest.commonCapHeightPx - minY) / binPx));
    const botBin = Math.min(rows - 1, Math.floor((0 - minY) / binPx));
    for (let b = topBin; b <= botBin; b++) {
      left[b] = 0;
      right[b] = widthNorm;
    }
    return {
      binPx,
      minY,
      rows,
      left,
      right,
      minInkX: 0,
      maxInkX: widthNorm,
      hasInk: true,
    };
  };

  const measureNonSpaceChar = (
    ch: string,
    wordRng: () => number
  ): {
    kind: 'glyph' | 'missing';
    advance: number;
    tintSlot: number;
    glyph?: GlyphEntry;
    sheet?: SheetInfo;
    metrics?: GlyphMetrics;
    profile?: GlyphInkProfile;
  } => {
    const picked = pickNonRepeatingVariant(
      ch,
      glyphCtx.variantMap,
      lineLastVariantByChar,
      wordRng
    );
    const tintSlot = Math.floor(wordRng() * 4);
    if (!picked) {
      glyphCtx.missingChars.add(ch);
      const missingW = manifest.commonCapHeightPx * 0.45;
      return {
        kind: 'missing',
        advance: missingW * glyphScale,
        tintSlot,
        profile: useInkSpacing ? buildSyntheticProfile(missingW) : undefined,
      };
    }
    const sheet = manifest.sheets[picked.sheetId];
    const sheetScaleFactor = sheet?.commonScaleFactor ?? 1;
    const sheetScale = sheetScaleFactor * glyphScale;
    const metrics = getEffectiveMetrics(picked, overrides);
    const step = (metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset) * sheetScale;

    let profile: GlyphInkProfile | undefined;
    if (useInkSpacing) {
      const img = images.get(picked.id);
      const useOriginal = fallbackIds?.has(picked.id) ?? false;
      profile = getGlyphInkProfile(
        picked,
        img,
        metrics.baselineY,
        sheetScaleFactor,
        baseStrokeWidth / sheetScaleFactor,
        smoothing,
        pressureStrength,
        centerlines,
        useOriginal,
        reversedStrokes,
        taperStrength,
        taperLengthPct,
        strokeEdits
      );
    }

    return {
      kind: 'glyph',
      advance: Math.max(4 * glyphScale, step),
      tintSlot,
      glyph: picked,
      sheet,
      metrics,
      profile,
    };
  };

  // Slight seeded vertical baseline offset shared across each whole word (not per letter)
  const maxWordBaselineOffset = fontSize * 0.048;

  const wrappedLines: WrappedVisualLine[] = [];
  let lineItems: PlacedRenderGlyph[] = [];
  let lineChars: CharEntry[] = [];
  let cursorX = 0;
  let lineInkEndNorm = 0;
  let pendingSpaceChars: CharEntry[] | null = null;
  let pendingSpaceGapNorm = 0;

  const flushLine = () => {
    while (lineItems.length > 0 && lineItems[lineItems.length - 1].kind === 'space') {
      const removed = lineItems.pop()!;
      lineChars.pop();
      cursorX -= removed.advance;
    }
    if (lineItems.length > 0) {
      const ulOv = resolvedParagraph.underlineOverride.value;
      const runs = applyUnderlineOverride(
        mergeWordTokensToRuns(
          lineChars.map((c) => ({
            text: c.char,
            bold: c.bold,
            italic: c.italic,
            underline: c.underline,
          }))
        ),
        ulOv
      );
      const styledItems = ulOv
        ? lineItems.map((it) => ({ ...it, underline: ulOv === 'on' }))
        : lineItems;
      const measuredWidth = useInkSpacing
        ? Math.max(0, lineInkEndNorm * glyphScale)
        : Math.max(0, cursorX);
      wrappedLines.push({
        sourceIndex: line.index,
        sublineIndex: wrappedLines.length,
        blockType: line.blockType,
        direction,
        isFirstSubline: wrappedLines.length === 0,
        fontSize,
        fontFamily,
        fontMeta,
        lineAdvance,
        runs,
        messiness,
        pressureVariation,
        inkColor,
        measuredWidth,
        availableWidth: maxWidth,
        paragraph: resolvedParagraph.hasAnyOverride ? resolvedParagraph : undefined,
        glyphLine: {
          items: styledItems,
          glyphScale,
          bulletIndent,
        },
      });
    }
    lineItems = [];
    lineChars = [];
    cursorX = 0;
    lineInkEndNorm = 0;
    pendingSpaceChars = null;
    pendingSpaceGapNorm = 0;
  };

  let wordIdx = 0;
  let spaceIdx = 0;

  for (const token of tokens) {
    if (token.isSpace) {
      if (lineItems.length === 0) continue;
      if (useInkSpacing) {
        const gapNorm = measureInkWordGapNorm(token.chars, spaceIdx++);
        pendingSpaceChars = pendingSpaceChars ? pendingSpaceChars.concat(token.chars) : [...token.chars];
        pendingSpaceGapNorm += gapNorm;
        continue;
      }
      const gapWidth = measureLegacySpaceGap(token.chars, spaceIdx++);
      if (cursorX + gapWidth > maxWidth) {
        flushLine();
        continue;
      }
      lineItems.push({
        kind: 'space',
        char: token.chars.map((c) => c.char).join(''),
        x: cursorX,
        advance: gapWidth,
        underline: token.chars.every((c) => c.underline),
        wordOffsetY: 0,
        tintSlot: 0,
      });
      lineChars.push(...token.chars);
      cursorX += gapWidth;
      continue;
    }

    const curWordIdx = wordIdx++;
    const wordRng = createGlyphRng(hashLineWordSeed(config.randomSeed, line.index, curWordIdx, 577));
    const wordOffsetY = (wordRng() * 2 - 1) * maxWordBaselineOffset;
    const measured = token.chars.map((ce) => ({
      ce,
      m: measureNonSpaceChar(ce.char, wordRng),
    }));

    if (!useInkSpacing) {
      // Exact legacy metrics spacing mode
      const tokenWidth = measured.reduce((sum, item) => sum + item.m.advance, 0);

      if (tokenWidth > maxWidth && lineItems.length === 0) {
        for (const item of measured) {
          if (cursorX + item.m.advance > maxWidth && lineItems.length > 0) {
            flushLine();
          }
          lineItems.push({
            kind: item.m.kind,
            char: item.ce.char,
            x: cursorX,
            advance: item.m.advance,
            underline: item.ce.underline,
            wordOffsetY,
            tintSlot: item.m.tintSlot,
            glyph: item.m.glyph,
            sheet: item.m.sheet,
            metrics: item.m.metrics,
          });
          lineChars.push(item.ce);
          cursorX += item.m.advance;
        }
        continue;
      }

      if (cursorX + tokenWidth > maxWidth && lineItems.length > 0) {
        flushLine();
      }

      for (const item of measured) {
        lineItems.push({
          kind: item.m.kind,
          char: item.ce.char,
          x: cursorX,
          advance: item.m.advance,
          underline: item.ce.underline,
          wordOffsetY,
          tintSlot: item.m.tintSlot,
          glyph: item.m.glyph,
          sheet: item.m.sheet,
          metrics: item.m.metrics,
        });
        lineChars.push(item.ce);
        cursorX += item.m.advance;
      }
      continue;
    }

    // New row-by-row ink-distance spacing mode
    const relDrawXNorm: number[] = [];
    let relMaxInkNorm = 0;
    for (let i = 0; i < measured.length; i++) {
      const prof = measured[i].m.profile!;
      if (i === 0) {
        relDrawXNorm.push(-prof.minInkX);
        relMaxInkNorm = prof.maxInkX - prof.minInkX;
      } else {
        const prevItem = measured[i - 1];
        const prevProf = prevItem.m.profile!;
        const jitter =
          deterministicSignedUnit(config.randomSeed, line.index, curWordIdx, i, 911) *
          letterGapVariation;
        const desiredGapNorm = Math.max(minLetterGapNorm, targetLetterGapNorm * (1 + jitter));
        const delta = computePairInkAdvanceNorm(
          prevItem.ce.char,
          prevProf,
          measured[i].ce.char,
          prof,
          desiredGapNorm,
          meanOWidthNorm,
          minLetterGapNorm
        );
        const nextDrawX = relDrawXNorm[i - 1] + delta;
        relDrawXNorm.push(nextDrawX);
        const inkRight = nextDrawX + prof.maxInkX;
        if (inkRight > relMaxInkNorm) relMaxInkNorm = inkRight;
      }
    }

    const tokenWidthPx = relMaxInkNorm * glyphScale;
    const spacePx = pendingSpaceChars ? pendingSpaceGapNorm * glyphScale : 0;

    if (tokenWidthPx > maxWidth && lineItems.length === 0) {
      // Break an unusually long word character by character using exact ink spacing
      pendingSpaceChars = null;
      pendingSpaceGapNorm = 0;
      let prevPlaced: { ch: string; drawXNorm: number; prof: GlyphInkProfile } | null = null;
      for (let i = 0; i < measured.length; i++) {
        const item = measured[i];
        const prof = item.m.profile!;
        let drawXNorm = -prof.minInkX;
        if (prevPlaced) {
          const jitter =
            deterministicSignedUnit(config.randomSeed, line.index, curWordIdx, i, 911) *
            letterGapVariation;
          const desiredGapNorm = Math.max(minLetterGapNorm, targetLetterGapNorm * (1 + jitter));
          drawXNorm =
            prevPlaced.drawXNorm +
            computePairInkAdvanceNorm(
              prevPlaced.ch,
              prevPlaced.prof,
              item.ce.char,
              prof,
              desiredGapNorm,
              meanOWidthNorm,
              minLetterGapNorm
            );
        }
        const inkEndNorm = drawXNorm + prof.maxInkX;
        if (inkEndNorm * glyphScale > maxWidth && lineItems.length > 0) {
          flushLine();
          drawXNorm = -prof.minInkX;
        }
        const inkLeftX = (drawXNorm + prof.minInkX) * glyphScale;
        const inkRightX = (drawXNorm + prof.maxInkX) * glyphScale;
        lineItems.push({
          kind: item.m.kind,
          char: item.ce.char,
          x: drawXNorm * glyphScale,
          advance: Math.max(4 * glyphScale, inkRightX - inkLeftX),
          underline: item.ce.underline,
          wordOffsetY,
          tintSlot: item.m.tintSlot,
          glyph: item.m.glyph,
          sheet: item.m.sheet,
          metrics: item.m.metrics,
          usesInkDrawX: true,
          inkLeftX,
          inkRightX,
        });
        lineChars.push(item.ce);
        if (drawXNorm + prof.maxInkX > lineInkEndNorm) {
          lineInkEndNorm = drawXNorm + prof.maxInkX;
        }
        prevPlaced = { ch: item.ce.char, drawXNorm, prof };
      }
      continue;
    }

    if (lineItems.length > 0 && lineInkEndNorm * glyphScale + spacePx + tokenWidthPx > maxWidth) {
      flushLine();
    } else if (pendingSpaceChars && lineItems.length > 0) {
      const spaceStartPx = lineInkEndNorm * glyphScale;
      lineItems.push({
        kind: 'space',
        char: pendingSpaceChars.map((c) => c.char).join(''),
        x: spaceStartPx,
        advance: spacePx,
        underline: pendingSpaceChars.every((c) => c.underline),
        wordOffsetY: 0,
        tintSlot: 0,
        usesInkDrawX: true,
        inkLeftX: spaceStartPx,
        inkRightX: spaceStartPx + spacePx,
      });
      lineChars.push(...pendingSpaceChars);
      lineInkEndNorm += pendingSpaceGapNorm;
    }
    pendingSpaceChars = null;
    pendingSpaceGapNorm = 0;

    const wordStartNorm = lineInkEndNorm;
    for (let i = 0; i < measured.length; i++) {
      const item = measured[i];
      const prof = item.m.profile!;
      const drawXNorm = wordStartNorm + relDrawXNorm[i];
      const inkLeftX = (drawXNorm + prof.minInkX) * glyphScale;
      const inkRightX = (drawXNorm + prof.maxInkX) * glyphScale;
      lineItems.push({
        kind: item.m.kind,
        char: item.ce.char,
        x: drawXNorm * glyphScale,
        advance: Math.max(4 * glyphScale, inkRightX - inkLeftX),
        underline: item.ce.underline,
        wordOffsetY,
        tintSlot: item.m.tintSlot,
        glyph: item.m.glyph,
        sheet: item.m.sheet,
        metrics: item.m.metrics,
        usesInkDrawX: true,
        inkLeftX,
        inkRightX,
      });
      lineChars.push(item.ce);
      if (drawXNorm + prof.maxInkX > lineInkEndNorm) {
        lineInkEndNorm = drawXNorm + prof.maxInkX;
      }
    }
  }

  flushLine();

  if (wrappedLines.length === 0) {
    wrappedLines.push({
      sourceIndex: line.index,
      sublineIndex: 0,
      isLastSubline: true,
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
      paragraph: resolvedParagraph.hasAnyOverride ? resolvedParagraph : undefined,
    });
  } else {
    wrappedLines[wrappedLines.length - 1].isLastSubline = true;
  }

  return wrappedLines;
}

function wrapRunsForLine(
  ctx: CanvasRenderingContext2D,
  line: DocumentLine,
  override: LineOverride | undefined,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  glyphCtx?: GlyphLayoutContext,
  blockSpacingOverrides?: BlockSpacingOverrides
): WrappedVisualLine[] {
  const direction: TextDirection =
    override?.direction && override.direction !== 'auto'
      ? override.direction
      : line.direction;

  if (glyphCtx && isMyHandwritingActive(config, direction)) {
    return wrapGlyphRunsForLine(line, override, config, glyphCtx, blockSpacingOverrides);
  }

  const fontFamily = getActiveFontFamily(config, direction);
  const fontMeta = getFontMeta(fontFamily, direction);
  const resolvedParagraph = resolveParagraph(
    config,
    blockSpacingOverrides,
    line.blockType,
    direction,
    override
  );
  const fontAdjustment = fontMeta?.scaleAdjustment ?? 1.0;
  const headingScale = HEADING_SIZE_SCALES[line.blockType] ?? 1.0;
  const inlineScale = line.inlineFontScale ?? 1.0;
  const overrideSizeScale = resolvedParagraph.fontSizeMultiplier.value;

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
  const inkColor = resolvedParagraph.inkColor.value;

  const useCompanion =
    direction === 'ltr' &&
    config.glyphVariantMixing &&
    !config.customEnglishFont &&
    Boolean(fontMeta?.companionFamily);

  const bulletIndent = line.blockType === 'bullet' ? Math.max(34, fontSize * 1.02) : 0;
  const extraIndent = resolvedParagraph.hasAnyOverride
    ? Math.max(0, resolvedParagraph.indentLeft.value) +
      Math.max(0, resolvedParagraph.indentRight.value)
    : 0;
  const maxWidth = Math.max(180, LOGICAL_WIDTH - config.marginX * 2 - bulletIndent - extraIndent);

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

  const resolvedSpacing = resolveSpacing(
    config,
    blockSpacingOverrides,
    line.blockType,
    override
  );
  const globalSpacing = resolveGlobalSpacing(config);
  const hasCustomRegularSpacing = resolvedSpacing.hasAnyOverride;
  const oWidthPx = fontSize * 0.45;
  const isCursiveRegular =
    direction === 'ltr' && CURSIVE_CONNECTED_FONTS.has(fontFamily);

  const measureExtraWordWidth = (
    text: string,
    isWhitespace: boolean,
    wIdx: number,
    sIdx: number
  ): number => {
    if (!hasCustomRegularSpacing) return 0;
    if (isWhitespace) {
      const gapDelta = (resolvedSpacing.wordGapRatio.value - globalSpacing.wordGapRatio) * oWidthPx;
      const jitter =
        deterministicSignedUnit(config.randomSeed, line.index, sIdx, 0, 2311) *
        resolvedSpacing.wordGapVariation.value;
      const baseRef = Math.max(4, oWidthPx * resolvedSpacing.wordGapRatio.value);
      return gapDelta + jitter * baseRef * 0.45;
    }
    if (direction !== 'ltr' || isCursiveRegular) return 0;
    const chars = splitLatinGraphemes(text);
    if (chars.length <= 1) return 0;
    const baseDelta = (resolvedSpacing.letterGap.value - globalSpacing.letterGap) * oWidthPx;
    const jitterAmp =
      resolvedSpacing.letterGapVariation.value *
      Math.max(1.2, resolvedSpacing.letterGap.value * oWidthPx * 0.7);
    let extra = 0;
    for (let gi = 0; gi < chars.length - 1; gi++) {
      const jitter =
        deterministicSignedUnit(config.randomSeed, line.index, wIdx, gi + 1, 911) * jitterAmp;
      extra += baseDelta + jitter;
    }
    return extra;
  };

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
    const merged = applyUnderlineOverride(
      mergeWordTokensToRuns(currentTokens),
      resolvedParagraph.underlineOverride.value
    );
    if (merged.length > 0) {
      wrappedLines.push({
        sourceIndex: line.index,
        sublineIndex: wrappedLines.length,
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
        spacing: hasCustomRegularSpacing ? resolvedSpacing : undefined,
        paragraph: resolvedParagraph.hasAnyOverride ? resolvedParagraph : undefined,
      });
    }
    currentTokens = [];
    currentWidth = 0;
  };

  let regWordIdx = 0;
  let regSpaceIdx = 0;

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
    const curWIdx = isWhitespace ? 0 : regWordIdx++;
    const curSIdx = isWhitespace ? regSpaceIdx++ : 0;
    const rawTokenWidth = ctx.measureText(token.text).width;
    const tokenWidth = Math.max(
      isWhitespace ? rawTokenWidth * 0.45 : rawTokenWidth * 0.5,
      rawTokenWidth + measureExtraWordWidth(token.text, isWhitespace, curWIdx, curSIdx)
    );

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
      sublineIndex: 0,
      isLastSubline: true,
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
      paragraph: resolvedParagraph.hasAnyOverride ? resolvedParagraph : undefined,
    });
  } else {
    wrappedLines[wrappedLines.length - 1].isLastSubline = true;
  }

  return wrappedLines;
}

const BASELINE_ABOVE_RULE_PX = 2;

function getRuleGrid(config: HandwritingConfig): {
  step: number;
  firstBaselineY: number;
} {
  const step = Math.max(24, config.baseLineSpacing * config.normalLineSpacing);
  const firstBaselineY = config.marginTop + config.baseLineSpacing * 0.72;
  return { step, firstBaselineY };
}

function measureVisualLineVerticalMetrics(
  ctx: CanvasRenderingContext2D,
  vl: WrappedVisualLine,
  config: HandwritingConfig,
  penProfile: PenProfileSpec
): { ascent: number; descent: number } {
  if (vl.blockType === 'blank' || vl.runs.length === 0) {
    return { ascent: 0, descent: 0 };
  }

  if (vl.glyphLine) {
    let maxAsc = 0;
    let maxDesc = 0;
    for (const item of vl.glyphLine.items) {
      if (item.kind === 'glyph' && item.glyph && item.metrics && item.sheet) {
        const s = item.sheet.commonScaleFactor * vl.glyphLine.glyphScale;
        const a = Math.max(0, item.metrics.baselineY * s);
        const d = Math.max(0, (item.glyph.height - item.metrics.baselineY) * s);
        if (a > maxAsc) maxAsc = a;
        if (d > maxDesc) maxDesc = d;
      } else if (item.kind === 'missing') {
        const a = vl.fontSize * 0.72;
        if (a > maxAsc) maxAsc = a;
      }
    }
    return {
      ascent: maxAsc > 0 ? maxAsc : vl.fontSize * 0.72,
      descent: maxDesc,
    };
  }

  const isMajorHeading = vl.blockType === 'h1' || vl.blockType === 'h2';
  let maxAscent = 0;
  let maxDescent = 0;

  for (const run of vl.runs) {
    if (!run.text.trim()) continue;
    const { cssWeight } = resolveOpticalFontWeight(
      vl.fontMeta,
      vl.direction,
      config,
      penProfile,
      run.bold,
      isMajorHeading
    );
    ctx.font = buildCanvasFont(vl.fontFamily, vl.fontSize, cssWeight, run.italic);
    const metrics = ctx.measureText(run.text);
    const a =
      typeof metrics.actualBoundingBoxAscent === 'number' &&
      metrics.actualBoundingBoxAscent > 0
        ? metrics.actualBoundingBoxAscent
        : vl.fontSize * 0.78;
    const d =
      typeof metrics.actualBoundingBoxDescent === 'number' &&
      metrics.actualBoundingBoxDescent >= 0
        ? metrics.actualBoundingBoxDescent
        : vl.fontSize * 0.24;
    if (a > maxAscent) maxAscent = a;
    if (d > maxDescent) maxDescent = d;
  }

  if (maxAscent === 0 && maxDescent === 0) {
    return { ascent: vl.fontSize * 0.78, descent: vl.fontSize * 0.24 };
  }

  return { ascent: maxAscent, descent: maxDescent };
}

function paginateLines(
  ctx: CanvasRenderingContext2D,
  lines: DocumentLine[],
  overrides: Record<number, LineOverride>,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  glyphCtx?: GlyphLayoutContext,
  blockSpacingOverrides?: BlockSpacingOverrides
): PaginatedPage[] {
  const { step, firstBaselineY } = getRuleGrid(config);
  const pages: PaginatedPage[] = [];
  let currentPage: PaginatedPage = { lines: [], hasRtl: false, hasLtr: false };
  let row = 0;
  let y = firstBaselineY;
  let lastNonBlankRow: number | null = null;
  let lastNonBlankDescent = 0;
  const maxY = LOGICAL_HEIGHT - config.marginBottom;

  for (const line of lines) {
    const override = overrides[line.index];
    const visualLines = wrapRunsForLine(
      ctx,
      line,
      override,
      config,
      penProfile,
      glyphCtx,
      blockSpacingOverrides
    );

    for (let i = 0; i < visualLines.length; i++) {
      const vl = visualLines[i];
      const prevLine = currentPage.lines[currentPage.lines.length - 1]?.visualLine;
      if (vl.isFirstSubline && vl.paragraph && vl.paragraph.spaceBeforeRows.value > 0) {
        row += vl.paragraph.spaceBeforeRows.value;
        y = firstBaselineY + row * step;
      } else if (
        vl.isFirstSubline &&
        vl.blockType.startsWith('h') &&
        prevLine &&
        prevLine.blockType !== 'blank'
      ) {
        row += 1;
        y = firstBaselineY + row * step;
      }

      const metrics = measureVisualLineVerticalMetrics(ctx, vl, config, penProfile);
      if (vl.blockType !== 'blank' && lastNonBlankRow !== null) {
        const minGap = lastNonBlankDescent + metrics.ascent;
        const minRowsAfterPrev = Math.max(1, Math.ceil(minGap / step));
        const minRow = lastNonBlankRow + minRowsAfterPrev;
        if (row < minRow) {
          row = minRow;
          y = firstBaselineY + row * step;
        }
      }

      if (y > maxY && currentPage.lines.length > 0) {
        pages.push(currentPage);
        currentPage = { lines: [], hasRtl: false, hasLtr: false };
        row = 0;
        y = firstBaselineY;
        lastNonBlankRow = null;
        lastNonBlankDescent = 0;
      }

      if (vl.blockType !== 'blank') {
        if (vl.direction === 'rtl') currentPage.hasRtl = true;
        else currentPage.hasLtr = true;
        lastNonBlankRow = row;
        lastNonBlankDescent = metrics.descent;
      }

      currentPage.lines.push({ visualLine: vl, y });
      row += Math.max(1, Math.round(vl.lineAdvance / step));
      if (vl.isLastSubline && vl.paragraph && vl.paragraph.spaceAfterRows.value > 0) {
        row += vl.paragraph.spaceAfterRows.value;
      }
      y = firstBaselineY + row * step;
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

export function drawPaperGrainSurface(
  ctx: CanvasRenderingContext2D,
  config: HandwritingConfig,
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
}

function drawPhysicalPaperAndRuling(
  ctx: CanvasRenderingContext2D,
  config: HandwritingConfig,
  page: PaginatedPage,
  pageSeed: number
) {
  drawPaperGrainSurface(ctx, config, pageSeed);

  if (config.showRuledLines) {
    ctx.save();
    ctx.strokeStyle = config.ruleLineColor;
    ctx.lineWidth = 1.0;
    ctx.globalAlpha = 0.52;

    const { step, firstBaselineY } = getRuleGrid(config);
    const firstRuleY = firstBaselineY + BASELINE_ABOVE_RULE_PX;

    const headerRuleY = Math.max(48, config.marginTop - 10);
    ctx.beginPath();
    ctx.moveTo(0, headerRuleY);
    ctx.lineTo(LOGICAL_WIDTH, headerRuleY);
    ctx.stroke();

    for (let row = 0; ; row++) {
      const y = firstRuleY + row * step;
      if (y >= LOGICAL_HEIGHT - config.marginBottom * 0.45) break;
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

export function drawLightingAndSpineShadows(
  ctx: CanvasRenderingContext2D,
  config: HandwritingConfig,
  page: Pick<PaginatedPage, 'hasLtr' | 'hasRtl'>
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
 * - inkStyle / fillStyle (coherent per-glyph or cluster-gradient opacity + Beer-Lambert pigment)
 * - tool (ballpoint / pencil / gel / marker ink behavior)
 * - restrained emphasis passes ONLY for explicit **bold** or H1/H2 when native weight step isn't available
 */
function drawPenStrokeWithStyle(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillStyle: string | CanvasGradient,
  inkStyle: ResolvedGlyphInkStyle,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  emphasisMode: 'none' | 'bold' | 'heading',
  needsRestrainedStrokePass: boolean,
  rng: () => number
) {
  const { r, g, b, alpha: primaryAlpha } = inkStyle;
  ctx.shadowBlur = 0;

  if (tool === 'marker') {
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
  ctx.fillStyle = fillStyle;
  ctx.fillText(text, x, y);

  // Pass 2: Pen-profile width calibration ONLY for 0.5mm standard ballpoint / 0.7mm gel
  if (penProfile.strokeReinforcementPx > 0.01) {
    if (typeof fillStyle === 'string') {
      const rAlpha = Math.min(0.85, primaryAlpha * penProfile.reinforcementAlpha);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${rAlpha.toFixed(3)})`;
      ctx.fillText(
        text,
        x + penProfile.strokeReinforcementPx,
        y + penProfile.strokeReinforcementPx * 0.45
      );
    } else {
      ctx.save();
      ctx.globalAlpha = penProfile.reinforcementAlpha;
      ctx.fillStyle = fillStyle;
      ctx.fillText(
        text,
        x + penProfile.strokeReinforcementPx,
        y + penProfile.strokeReinforcementPx * 0.45
      );
      ctx.restore();
    }
  }

  // Pencil dry-graphite micro-tooth without thickening strokes
  if (tool === 'pencil') {
    const toothAlpha = primaryAlpha * 0.2 * (0.68 + rng() * 0.32);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${toothAlpha.toFixed(3)})`;
    ctx.fillText(text, x + 0.14, y - 0.12);
  }

  // Pass 3: Restrained emphasis ONLY for explicit **bold** or H1/H2 when native weight step wasn't used
  if (needsRestrainedStrokePass && emphasisMode !== 'none') {
    const offset =
      emphasisMode === 'bold'
        ? penProfile.boldOffsetPx
        : penProfile.headingOffsetPx;
    const passAlpha =
      emphasisMode === 'bold'
        ? penProfile.boldPassAlpha
        : penProfile.headingPassAlpha;

    if (typeof fillStyle === 'string') {
      const eAlpha = Math.min(0.85, primaryAlpha * passAlpha);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${eAlpha.toFixed(3)})`;
      ctx.fillText(text, x + offset, y + offset * 0.25);
    } else {
      ctx.save();
      ctx.globalAlpha = passAlpha;
      ctx.fillStyle = fillStyle;
      ctx.fillText(text, x + offset, y + offset * 0.25);
      ctx.restore();
    }
  }
}

// Reusable offscreen scratch buffers for the Option 2 Latin per-glyph warp prototype.
// Kept separate from the main ink canvas and reused across every glyph to avoid GC churn.
let warpStampCanvas: HTMLCanvasElement | null = null;
let warpStampCtx: CanvasRenderingContext2D | null = null;
let warpOutCanvas: HTMLCanvasElement | null = null;
let warpOutCtx: CanvasRenderingContext2D | null = null;

function ensureWarpScratchCanvases(
  stampW: number,
  stampH: number,
  outW: number,
  outH: number
): {
  sCanvas: HTMLCanvasElement;
  sCtx: CanvasRenderingContext2D;
  oCanvas: HTMLCanvasElement;
  oCtx: CanvasRenderingContext2D;
} | null {
  if (!warpStampCanvas) {
    warpStampCanvas = document.createElement('canvas');
    warpStampCtx = warpStampCanvas.getContext('2d');
  }
  if (!warpOutCanvas) {
    warpOutCanvas = document.createElement('canvas');
    warpOutCtx = warpOutCanvas.getContext('2d');
  }
  if (!warpStampCtx || !warpOutCtx) return null;

  if (warpStampCanvas.width < stampW) warpStampCanvas.width = stampW;
  if (warpStampCanvas.height < stampH) warpStampCanvas.height = stampH;
  if (warpOutCanvas.width < outW) warpOutCanvas.width = outW;
  if (warpOutCanvas.height < outH) warpOutCanvas.height = outH;

  return {
    sCanvas: warpStampCanvas,
    sCtx: warpStampCtx,
    oCanvas: warpOutCanvas,
    oCtx: warpOutCtx,
  };
}

/**
 * Option 2 prototype: renders a single non-cursive Latin glyph into a reusable offscreen
 * stamp at full target DPI, applies a smooth baseline-anchored non-affine warp (slant shear,
 * top-to-bottom loop taper, and gentle stem bow) via axis-aligned integer Y strips (zero
 * hairline seams), then blits the warped glyph once onto the transformed line context.
 *
 * Uses a dedicated warpRng derived from warpSeed so the primary rng sequence stays identical
 * whether latinGlyphWarp is enabled or disabled.
 */
function drawWarpedLatinGlyph(
  ctx: CanvasRenderingContext2D,
  ch: string,
  drawX: number,
  drawY: number,
  activeFont: string,
  fontSize: number,
  naturalAdvance: number,
  fillStr: string,
  inkStyle: ResolvedGlyphInkStyle,
  tool: WritingTool,
  penProfile: PenProfileSpec,
  emphasisMode: 'none' | 'bold' | 'heading',
  needsRestrainedStrokePass: boolean,
  messiness: number,
  renderScale: number,
  warpSeed: number,
  rng: () => number
) {
  ctx.font = activeFont;
  const metrics = ctx.measureText(ch);
  const pad = Math.ceil(
    4 +
      Math.max(
        penProfile.boldOffsetPx,
        penProfile.headingOffsetPx,
        penProfile.strokeReinforcementPx
      ) +
      (tool === 'marker' ? 2 : 0)
  );
  const inkLeft = Math.ceil(metrics.actualBoundingBoxLeft ?? fontSize * 0.25) + pad;
  const inkRight = Math.ceil(metrics.actualBoundingBoxRight ?? naturalAdvance * 1.1) + pad;
  const inkAscent = Math.ceil(metrics.actualBoundingBoxAscent ?? fontSize * 0.95) + pad;
  const inkDescent = Math.ceil(metrics.actualBoundingBoxDescent ?? fontSize * 0.35) + pad;
  const rawW = Math.max(2, inkLeft + inkRight);
  const rawH = Math.max(2, inkAscent + inkDescent);

  const warpRng = createSeededRng(warpSeed);
  const skewX = (warpRng() * 2 - 1) * (0.055 + messiness * 0.065);
  const taper = (warpRng() * 2 - 1) * (0.065 + messiness * 0.08);
  const bowAmp = (warpRng() * 2 - 1) * (0.022 + messiness * 0.032) * fontSize;
  const bowFreq = 0.8 + warpRng() * 0.55;
  const vertScaleBias = 1 + (warpRng() * 2 - 1) * (0.025 + messiness * 0.03);

  const maxShift =
    Math.ceil(Math.abs(skewX) * rawH + Math.abs(bowAmp) + Math.abs(taper) * rawW * 0.65) + 4;
  const outW = rawW + maxShift * 2;

  const physStampW = Math.ceil(rawW * renderScale);
  const physStampH = Math.ceil(rawH * renderScale);
  const physOutW = Math.ceil(outW * renderScale);
  const physOutH = physStampH;

  const scratch = ensureWarpScratchCanvases(physStampW, physStampH, physOutW, physOutH);
  if (!scratch) {
    drawPenStrokeWithStyle(
      ctx,
      ch,
      drawX,
      drawY,
      fillStr,
      inkStyle,
      tool,
      penProfile,
      emphasisMode,
      needsRestrainedStrokePass,
      rng
    );
    return;
  }

  const { sCanvas, sCtx, oCanvas, oCtx } = scratch;

  sCtx.setTransform(1, 0, 0, 1, 0, 0);
  sCtx.clearRect(0, 0, physStampW, physStampH);
  sCtx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
  sCtx.font = activeFont;
  sCtx.direction = 'ltr';
  sCtx.textAlign = 'left';
  sCtx.textBaseline = 'alphabetic';
  sCtx.shadowBlur = 0;

  drawPenStrokeWithStyle(
    sCtx,
    ch,
    inkLeft,
    inkAscent,
    fillStr,
    inkStyle,
    tool,
    penProfile,
    emphasisMode,
    needsRestrainedStrokePass,
    rng
  );

  oCtx.setTransform(1, 0, 0, 1, 0, 0);
  oCtx.clearRect(0, 0, physOutW, physOutH);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';

  const stripPx = Math.max(1, Math.round(renderScale));
  const baseRef = Math.max(8, fontSize * 0.55);
  const padOffsetPx = maxShift * renderScale;
  const centerX = physStampW * 0.5;

  for (let sy = 0; sy < physStampH; sy += stripPx) {
    const sh = Math.min(stripPx, physStampH - sy);
    const rowMidLogical = (sy + sh * 0.5) / renderScale;
    const t = Math.max(-0.8, Math.min(2.0, (inkAscent - rowMidLogical) / baseRef));
    const shiftLogical =
      skewX * t * baseRef + bowAmp * Math.sin(t * Math.PI * bowFreq);
    const rowScaleX = 1 + taper * (t - 0.3);
    const dw = physStampW * rowScaleX;
    const dx = padOffsetPx + centerX - dw * 0.5 + shiftLogical * renderScale;
    oCtx.drawImage(sCanvas, 0, sy, physStampW, sh, dx, sy, dw, sh);
  }

  const logicalOutW = physOutW / renderScale;
  const logicalOutH = physOutH / renderScale;
  const destX = drawX - inkLeft - maxShift;
  const destY = drawY - inkAscent * vertScaleBias;
  const destH = logicalOutH * vertScaleBias;

  ctx.drawImage(oCanvas, 0, 0, physOutW, physOutH, destX, destY, logicalOutW, destH);
}

interface UnderlineOptions {
  wobble: number; // 0 - 1
  offsetRatio: number; // fraction of fontSize below baseline
  ruler: boolean;
  strokeWidthPx: number;
  seed: number;
  isRtl?: boolean;
  alphaOverride?: number;
  /** Optional per-line baseline curve offset in logical px so underlines follow slope/wave. */
  baselineOffsetAt?: (x: number) => number;
}

/**
 * Draws either a crisp ruler-drawn line or a single continuous hand-drawn underline
 * ribbon using the exact same ink color and opacity layer as the text so Edge Wear
 * and scan effects apply identically to both.
 */
function drawOrganicUnderline(
  ctx: CanvasRenderingContext2D,
  startX: number,
  endX: number,
  baselineY: number,
  fontSize: number,
  rgb: RgbColor,
  _tool: WritingTool,
  _penProfile: PenProfileSpec,
  inkDensity: number,
  _messiness: number,
  pressureVariation: number,
  localPressure: number,
  opts: UnderlineOptions
) {
  const spanLen = Math.abs(endX - startX);
  if (spanLen < 3) return;

  const isRtl = Boolean(opts.isRtl);
  const dir = isRtl ? -1 : 1;
  const textStartX = isRtl ? Math.max(startX, endX) : Math.min(startX, endX);
  const textEndX = isRtl ? Math.min(startX, endX) : Math.max(startX, endX);

  const yOffset = Math.max(4, fontSize * opts.offsetRatio);
  const baseLineY = baselineY + yOffset;
  const baseWidth = Math.max(0.95, opts.strokeWidthPx);
  const alpha =
    opts.alphaOverride !== undefined
      ? opts.alphaOverride
      : Math.max(
          0.62,
          Math.min(0.95, inkDensity * 0.88 * (1 + localPressure * pressureVariation * 0.08))
        );

  ctx.save();
  ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;
  ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`;

  // Ruler-drawn crisp straight line (still follows any per-line baseline slope/wave)
  if (opts.ruler) {
    ctx.lineWidth = baseWidth;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    if (opts.baselineOffsetAt) {
      const rSteps = Math.max(8, Math.min(96, Math.ceil(spanLen / 6)));
      for (let i = 0; i <= rSteps; i++) {
        const t = i / rSteps;
        const rx = textStartX + (textEndX - textStartX) * t;
        const ry = baseLineY + opts.baselineOffsetAt(rx);
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
    } else {
      ctx.moveTo(textStartX, baseLineY);
      ctx.lineTo(textEndX, baseLineY);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  const rng = createSeededRng(opts.seed);
  const wobble = Math.max(0, Math.min(1, opts.wobble));

  // Seeded start/end overshoot or undershoot (varies each occurrence)
  const startShift = (rng() - 0.44) * fontSize * 0.24; // >0 starts slightly before text
  const endShift = (rng() - 0.28) * fontSize * 0.34; // >0 ends slightly past text
  const minDrawLen = Math.max(4, spanLen * 0.65);

  let sX = textStartX - dir * startShift;
  let eX = textEndX + dir * endShift;
  if (dir * (eX - sX) < minDrawLen) {
    eX = sX + dir * minDrawLen;
  }
  const totalLen = Math.abs(eX - sX);

  // Small natural wrist tilt (not flat, never steep)
  const tiltAmp = (0.35 + wobble * 1.45) * Math.min(1.6, totalLen / 160);
  const maxTilt = Math.max(1.4, fontSize * 0.12);
  const tiltPx = Math.max(-maxTilt, Math.min(maxTilt, (rng() - 0.5) * 2 * tiltAmp));

  // Smooth low-frequency wobble (single arc + gentle wave; strictly NOT a zigzag)
  const centerBow = (rng() - 0.5) * fontSize * 0.065 * (0.25 + wobble * 0.9);
  const amp1 = fontSize * 0.036 * wobble * (0.6 + rng() * 0.55);
  const freq1 = 0.65 + rng() * 0.75;
  const phase1 = rng() * Math.PI * 2;
  const amp2 = amp1 * 0.28;
  const freq2 = freq1 * 1.85 + 0.35;
  const phase2 = rng() * Math.PI * 2;

  const steps = Math.max(12, Math.min(180, Math.ceil(totalLen / 2.5)));
  const ptsX = new Float32Array(steps + 1);
  const ptsY = new Float32Array(steps + 1);
  const halfW = new Float32Array(steps + 1);

  const taperStartT = 0.77 + rng() * 0.06; // light taper over final ~17-23%
  const pressurePhase = rng() * Math.PI * 2;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = sX + (eX - sX) * t;
    const curveY = opts.baselineOffsetAt ? opts.baselineOffsetAt(x) : 0;
    const y =
      baseLineY +
      curveY +
      (t - 0.5) * tiltPx +
      Math.sin(t * Math.PI) * centerBow +
      Math.sin(t * Math.PI * 2 * freq1 + phase1) * amp1 +
      Math.sin(t * Math.PI * 2 * freq2 + phase2) * amp2;

    ptsX[i] = x;
    ptsY[i] = y;

    // Gentle start settle, subtle natural width breathing, light taper at exit end
    let wFactor = 1.0 + Math.sin(t * Math.PI * 2 + pressurePhase) * (0.04 * wobble);
    if (t < 0.06) {
      const u = t / 0.06;
      wFactor *= 0.88 + 0.12 * u;
    }
    if (t > taperStartT) {
      const u = (t - taperStartT) / (1 - taperStartT);
      const ease = u * u * (3 - 2 * u); // smoothstep
      wFactor *= 1.0 - 0.52 * ease; // light taper down to ~48% width at tip
    }
    halfW[i] = Math.max(0.35, baseWidth * 0.5 * wFactor);
  }

  // Compute unit normals along the polyline
  const nx = new Float32Array(steps + 1);
  const ny = new Float32Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(steps, i + 1);
    const dx = ptsX[i1] - ptsX[i0];
    const dy = ptsY[i1] - ptsY[i0];
    const len = Math.hypot(dx, dy) || 1;
    nx[i] = -dy / len;
    ny[i] = dx / len;
  }

  // Build single continuous closed ribbon polygon with rounded start & exit caps
  ctx.beginPath();
  ctx.moveTo(ptsX[0] + nx[0] * halfW[0], ptsY[0] + ny[0] * halfW[0]);
  for (let i = 1; i <= steps; i++) {
    ctx.lineTo(ptsX[i] + nx[i] * halfW[i], ptsY[i] + ny[i] * halfW[i]);
  }

  // Rounded exit endcap
  const endAngle = Math.atan2(ny[steps], nx[steps]);
  ctx.arc(ptsX[steps], ptsY[steps], halfW[steps], endAngle, endAngle + Math.PI, dir < 0);

  for (let i = steps - 1; i >= 0; i--) {
    ctx.lineTo(ptsX[i] - nx[i] * halfW[i], ptsY[i] - ny[i] * halfW[i]);
  }

  // Rounded start endcap
  const startAngle = Math.atan2(-ny[0], -nx[0]);
  ctx.arc(ptsX[0], ptsY[0], halfW[0], startAngle, startAngle + Math.PI, dir < 0);

  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Fast deterministic value noise in [0, 1] anchored in logical coordinates. */
function edgeWearHash(ix: number, iy: number, salt: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(salt, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function edgeWearNoise2D(x: number, y: number, salt: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = edgeWearHash(ix, iy, salt);
  const b = edgeWearHash(ix + 1, iy, salt);
  const c = edgeWearHash(ix, iy + 1, salt);
  const d = edgeWearHash(ix + 1, iy + 1, salt);

  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

/**
 * Applies a subtle, uneven, topology-preserving edge erosion to a transparent ink canvas
 * rendered at 3x logical resolution (before downscaling).
 *
 * - Strictly no-op when edgeWear <= 0.001.
 * - Erodes only boundary pixels that have solid interior support.
 * - Protects thin 1-2px necks, punctuation dots, and tiny strokes so nothing breaks
 *   or disappears.
 */
export function applyEdgeWear(
  canvas: HTMLCanvasElement,
  edgeWear: number,
  renderScale: number,
  pageSeed: number
) {
  if (edgeWear <= 0.001) return;
  const w = canvas.width;
  const h = canvas.height;
  if (w < 6 || h < 6) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const invScale = 1 / renderScale;
  const salt1 = (pageSeed * 313 + 71) | 0;
  const salt2 = (pageSeed * 977 + 193) | 0;
  const wear = Math.max(0, Math.min(1, edgeWear));
  const threshold = 0.56 - wear * 0.34;
  const secondRimActive = wear > 0.32;
  const secondRimStrength = secondRimActive ? (wear - 0.32) / 0.68 : 0;

  // Process in horizontal strips with 2px vertical halo so the 5x5 neighborhood
  // stays mathematically identical while peak ImageData memory drops >10x.
  const STRIP_H = 512;
  const HALO = 2;
  const xStart = 2;
  const xEnd = w - 3;

  for (let stripTop = 0; stripTop < h; stripTop += STRIP_H) {
    const innerH = Math.min(STRIP_H, h - stripTop);
    const readTop = Math.max(0, stripTop - HALO);
    const readBot = Math.min(h, stripTop + innerH + HALO);
    const readH = readBot - readTop;

    const imgData = ctx.getImageData(0, readTop, w, readH);
    const data = imgData.data;

    let minYLocal = readH;
    let maxYLocal = -1;
    const srcA = new Uint8Array(w * readH);
    for (let yRow = 0; yRow < readH; yRow++) {
      const rowPix = yRow * w;
      let rowIdx = rowPix * 4 + 3;
      let rowHasInk = false;
      for (let x = 0; x < w; x++) {
        const a = data[rowIdx];
        srcA[rowPix + x] = a;
        if (a !== 0) rowHasInk = true;
        rowIdx += 4;
      }
      if (rowHasInk) {
        if (yRow < minYLocal) minYLocal = yRow;
        if (yRow > maxYLocal) maxYLocal = yRow;
      }
    }

    if (maxYLocal < minYLocal) continue;

    const innerStartLocal = stripTop - readTop;
    const innerEndLocal = innerStartLocal + innerH - 1;
    const y0 = Math.max(HALO, innerStartLocal, minYLocal - HALO);
    const y1 = Math.min(readH - 1 - HALO, innerEndLocal, maxYLocal + HALO);
    if (y1 < y0) continue;

    let modified = false;
    for (let yLocal = y0; yLocal <= y1; yLocal++) {
      const absY = readTop + yLocal;
      const row = yLocal * w;
      const ly = absY * invScale;
      const rowUp = row - w;
      const rowDn = row + w;

      for (let x = xStart; x <= xEnd; x++) {
        const p = row + x;
        const a = srcA[p];
        if (a === 0) continue;

        const aL = srcA[p - 1];
        const aR = srcA[p + 1];
        const aU = srcA[rowUp + x];
        const aD = srcA[rowDn + x];
        const aUL = srcA[rowUp + x - 1];
        const aUR = srcA[rowUp + x + 1];
        const aDL = srcA[rowDn + x - 1];
        const aDR = srcA[rowDn + x + 1];

        let min8 = aL;
        if (aR < min8) min8 = aR;
        if (aU < min8) min8 = aU;
        if (aD < min8) min8 = aD;
        if (aUL < min8) min8 = aUL;
        if (aUR < min8) min8 = aUR;
        if (aDL < min8) min8 = aDL;
        if (aDR < min8) min8 = aDR;

        const isOuterEdge = min8 < a;
        let isNearEdge = false;
        if (!isOuterEdge && secondRimActive) {
          if (
            srcA[p - 2] < 160 ||
            srcA[p + 2] < 160 ||
            srcA[row - 2 * w + x] < 160 ||
            srcA[row + 2 * w + x] < 160
          ) {
            isNearEdge = true;
          }
        }
        if (!isOuterEdge && !isNearEdge) continue;

        let solid3 = 0;
        if (aL >= 72) solid3++;
        if (aR >= 72) solid3++;
        if (aU >= 72) solid3++;
        if (aD >= 72) solid3++;
        if (aUL >= 72) solid3++;
        if (aUR >= 72) solid3++;
        if (aDL >= 72) solid3++;
        if (aDR >= 72) solid3++;

        if (solid3 < 3) continue;
        if ((aL < 48 && aR < 48) || (aU < 48 && aD < 48)) continue;
        if (solid3 < 4 && ((aUL < 48 && aDR < 48) || (aUR < 48 && aDL < 48))) continue;

        let solid5 = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const rOff = (yLocal + dy) * w + x;
          if (srcA[rOff - 2] >= 72) solid5++;
          if (srcA[rOff - 1] >= 72) solid5++;
          if (srcA[rOff] >= 72) solid5++;
          if (srcA[rOff + 1] >= 72) solid5++;
          if (srcA[rOff + 2] >= 72) solid5++;
        }
        if (isOuterEdge && solid5 <= 8) continue;
        if (!isOuterEdge && (solid3 < 5 || solid5 <= 12)) continue;

        const lx = x * invScale;
        const nCoarse = edgeWearNoise2D(lx * 0.52, ly * 0.52, salt1);
        const nFine = edgeWearNoise2D(lx * 1.45, ly * 1.45, salt2);
        const n = nCoarse * 0.68 + nFine * 0.32;

        const rawMask = (n - threshold) * 2.55;
        if (rawMask <= 0) continue;
        const mask = rawMask > 1 ? 1 : rawMask;

        const supportScale = solid5 < 11 ? 0.52 : solid5 < 15 ? 0.78 : 1.0;

        if (isOuterEdge) {
          const erodeStrength = Math.min(0.92, mask * (0.34 + wear * 0.58) * supportScale);
          const targetA = min8 * 0.35;
          const newA = Math.round(a - (a - targetA) * erodeStrength);
          data[p * 4 + 3] = newA < 0 ? 0 : newA;
          modified = true;
        } else if (isNearEdge) {
          const innerMask = Math.max(0, (n - (threshold + 0.14)) * 2.7);
          if (innerMask <= 0) continue;
          const erodeStrength = Math.min(0.55, innerMask * secondRimStrength * 0.46);
          const newA = Math.round(a * (1 - erodeStrength));
          data[p * 4 + 3] = newA < 0 ? 0 : newA;
          modified = true;
        }
      }
    }

    if (modified) {
      ctx.putImageData(imgData, 0, readTop, 0, innerStartLocal, w, innerH);
    }
  }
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

/**
 * Splits a Latin token into grapheme-safe base + combining-mark units so diacritics
 * never detach from their base letters during print-font per-glyph rendering.
 */
function splitLatinGraphemes(word: string): string[] {
  const units: string[] = [];
  for (const ch of word) {
    if (/[\u0300-\u036F]/.test(ch) && units.length > 0) {
      units[units.length - 1] += ch;
    } else {
      units.push(ch);
    }
  }
  return units;
}

/**
 * Splits a connected cursive token strictly at non-joining punctuation boundaries
 * (e.g. "Snell's" -> ["Snell", "'", "s"], "0.4%" -> ["0", ".", "4", "%"]) so every
 * connected letter run stays 100% intact for OpenType shaping and cursive joins.
 */
function splitCursiveSegments(word: string): string[] {
  const parts = word.match(/[A-Za-zÀ-ÖØ-öø-ÿ]+|[^A-Za-zÀ-ÖØ-öø-ÿ]+/g);
  return parts && parts.length > 0 ? parts : [word];
}

function renderLtrVisualLine(
  ctx: CanvasRenderingContext2D,
  vl: WrappedVisualLine,
  baseY: number,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  lineSeed: number,
  rng: () => number,
  renderScale = 1
) {
  const rgb = hexToRgb(vl.inkColor);
  const isMajorHeading = vl.blockType === 'h1' || vl.blockType === 'h2';
  const bulletIndent = vl.blockType === 'bullet' ? Math.max(34, vl.fontSize * 1.02) : 0;

  // Natural per-line margin indent variance (±2.5px to ±7px) — untouched when no paragraph overrides set
  let ltrSpaceCount = 0;
  let ltrSpaceWidthSum = 0;
  if (vl.paragraph) {
    ctx.font = buildCanvasFont(vl.fontFamily, vl.fontSize, 400, false);
    for (const run of vl.runs) {
      for (const tok of run.text.split(/(\s+)/)) {
        if (tok && /^\s+$/.test(tok)) {
          ltrSpaceCount++;
          ltrSpaceWidthSum += ctx.measureText(tok).width;
        }
      }
    }
  }
  const avgLtrSpacePx = ltrSpaceCount > 0 ? ltrSpaceWidthSum / ltrSpaceCount : vl.fontSize * 0.28;
  const ltrPlacement = vl.paragraph
    ? computeParagraphPlacement(vl, config, bulletIndent, false, ltrSpaceCount, avgLtrSpacePx)
    : null;
  const ltrJustifyExtra = ltrPlacement?.justifyExtraPerSpace ?? 0;

  const marginJitter = (rng() * 2 - 1) * (2.5 + vl.messiness * 4.5);
  const startX = ltrPlacement
    ? ltrPlacement.startOffsetX
    : config.marginX + bulletIndent + marginJitter;
  let cursorX = startX;

  const baselineDrift = createBaselineDriftFn(vl.messiness, rng);
  const pressureAt = createContinuousPressureModel(lineSeed);
  const isCursiveConnected = CURSIVE_CONNECTED_FONTS.has(vl.fontFamily);
  const inkSession = createGlyphInkSessionModel(lineSeed, {
    isCursiveConnected,
    pressureVariation: vl.pressureVariation,
  });

  const fillRatio = vl.availableWidth > 0 ? vl.measuredWidth / vl.availableWidth : 0;
  const needsEdgeSqueeze = fillRatio > 0.74;

  if (vl.blockType === 'bullet' && vl.isFirstSubline) {
    drawBulletDot(
      ctx,
      ltrPlacement ? ltrPlacement.bulletX : config.marginX + bulletIndent * 0.42 + marginJitter * 0.5,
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
  const maxCharRotRad = ((1.0 + vl.messiness * 1.6) * Math.PI) / 180;
  const maxCharScale = 0.018 + vl.messiness * 0.022;
  const maxCharY = 0.7 + vl.messiness * 1.15;
  const maxKernJitter = 0.16 + vl.messiness * 0.42;

  const maxWordRotRad = ((0.85 + vl.messiness * 1.35) * Math.PI) / 180;
  const maxWordScale = 0.016 + vl.messiness * 0.02;
  const maxWordY = 0.75 + vl.messiness * 1.25;

  let wordIdCounter = 0;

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
      !isCursiveConnected && vl.companionFamily && vl.companionScale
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

    const tokens = run.text.split(/(\s+)/);

    for (const token of tokens) {
      if (!token) continue;

      const progress = Math.max(0, Math.min(1, (cursorX - startX) / vl.availableWidth));
      const edgeFactor =
        needsEdgeSqueeze && progress > 0.7
          ? 1 - ((progress - 0.7) / 0.3) * (0.06 + vl.messiness * 0.05)
          : 1;

      if (/^\s+$/.test(token)) {
        ctx.font = primaryFont;
        const spaceWidth = ctx.measureText(token).width;
        if (vl.spacing) {
          const globalSp = resolveGlobalSpacing(config);
          const oWidthPx = vl.fontSize * 0.45;
          const gapDelta = (vl.spacing.wordGapRatio.value - globalSp.wordGapRatio) * oWidthPx;
          const jitter =
            deterministicSignedUnit(config.randomSeed, vl.sourceIndex, Math.max(0, wordIdCounter - 1), 0, 2311) *
            vl.spacing.wordGapVariation.value;
          const baseRef = Math.max(4, oWidthPx * vl.spacing.wordGapRatio.value);
          cursorX +=
            Math.max(spaceWidth * 0.45, spaceWidth + gapDelta + jitter * baseRef * 0.45) +
            ltrJustifyExtra;
        } else {
          const spaceJitter = (rng() * 2 - 1) * (0.65 + vl.messiness * 1.75);
          const squeezedSpace = spaceWidth * (edgeFactor < 1 ? edgeFactor * 0.93 : 1);
          cursorX += Math.max(spaceWidth * 0.68, squeezedSpace + spaceJitter) + ltrJustifyExtra;
        }
        continue;
      }

      wordIdCounter++;
      ctx.font = primaryFont;

      if (isCursiveConnected) {
        // Shaping-safe path for connected cursive fonts:
        // Keep complete cursive words intact so cursive joins, contextual alternates,
        // ligatures, and natural font kerning are never broken.
        const segments = splitCursiveSegments(token);
        const tokenWidth = ctx.measureText(token).width;
        const wordMidProg = Math.max(
          0,
          Math.min(1, (cursorX + tokenWidth * 0.5 - startX) / vl.availableWidth)
        );
        const sharedWordY = baseY + baselineDrift(wordMidProg) + (rng() * 2 - 1) * maxWordY;
        const sharedWordAngle = (rng() * 2 - 1) * maxWordRotRad;
        const sharedScaleJitterX = 1 + (rng() * 2 - 1) * maxWordScale;
        const sharedScaleJitterY = 1 + (rng() * 2 - 1) * maxWordScale;

        let prevPrefixWidth = 0;
        let prefixLen = 0;

        for (let si = 0; si < segments.length; si++) {
          const seg = segments[si];
          prefixLen += seg.length;
          const nextPrefixWidth =
            si === segments.length - 1
              ? tokenWidth
              : ctx.measureText(token.slice(0, prefixLen)).width;
          const segAdvance = Math.max(0, nextPrefixWidth - prevPrefixWidth);
          prevPrefixWidth = nextPrefixWidth;

          const segProg = Math.max(
            0,
            Math.min(1, (cursorX + segAdvance * 0.5 - startX) / vl.availableWidth)
          );
          const segWordProg =
            segments.length <= 1 ? 0.45 : si / (segments.length - 1);

          const sample = inkSession.nextGlyph({
            token: seg,
            lineProgress: segProg,
            wordProgress: segWordProg,
            wordId: wordIdCounter,
            isWordStart: si === 0,
            isWordEnd: si === segments.length - 1,
          });

          const inkStyle = resolveGlyphInkStyle(
            rgb,
            config.tool,
            penProfile,
            config.inkDensity,
            config.letterInkVariation,
            sample.densityLevel
          );
          const fillStr = `rgba(${inkStyle.r}, ${inkStyle.g}, ${inkStyle.b}, ${inkStyle.alpha.toFixed(3)})`;

          const pressureGeoScale =
            1 + sample.pressureSignal * vl.pressureVariation * 0.015;
          const scaleX = sharedScaleJitterX * edgeFactor * pressureGeoScale;
          const scaleY = sharedScaleJitterY * pressureGeoScale;

          ctx.save();
          ctx.translate(cursorX, sharedWordY);
          ctx.rotate(sharedWordAngle);
          ctx.scale(scaleX, scaleY);

          drawPenStrokeWithStyle(
            ctx,
            seg,
            0,
            0,
            fillStr,
            inkStyle,
            config.tool,
            penProfile,
            emphasisMode,
            needsRestrainedStrokePass,
            rng
          );

          ctx.restore();

          cursorX += segAdvance * scaleX;
        }
        continue;
      }

      // Shaping-aware print / semi-connected Latin path:
      // Measure cumulative prefix widths on the intact word so natural font kerning
      // pairs (Wa, To, Av, fi, etc.) and total word width match layout wrap metrics.
      const graphemes = splitLatinGraphemes(token);
      const wordFullWidth = ctx.measureText(token).width;
      const advances = new Float32Array(graphemes.length);
      let accumPrefix = '';
      let prevW = 0;

      for (let gi = 0; gi < graphemes.length; gi++) {
        accumPrefix += graphemes[gi];
        const nextW =
          gi === graphemes.length - 1
            ? wordFullWidth
            : ctx.measureText(accumPrefix).width;
        advances[gi] = Math.max(0.5, nextW - prevW);
        prevW = nextW;
      }

      for (let gi = 0; gi < graphemes.length; gi++) {
        const ch = graphemes[gi];
        const naturalAdvance = advances[gi];
        const charProgress = Math.max(
          0,
          Math.min(1, (cursorX - startX) / vl.availableWidth)
        );
        const wordProg = graphemes.length <= 1 ? 0.35 : gi / (graphemes.length - 1);

        const useVariant =
          variantFont !== null &&
          ch.length === 1 &&
          VARIANT_CANDIDATE_CHARS.has(ch) &&
          rng() < 0.14 + vl.messiness * 0.09;

        let activeFont = useVariant && variantFont ? variantFont : primaryFont;
        ctx.font = activeFont;

        // If a companion variant glyph is used, ensure its ink width fits safely inside
        // the primary glyph's slot (preventing wide crossbars/overhangs from colliding with
        // neighboring letters), then center it cleanly within the natural kerning slot.
        let variantOffsetX = 0;
        if (useVariant && variantFont) {
          const vMetrics = ctx.measureText(ch);
          const vInkW =
            typeof vMetrics.actualBoundingBoxLeft === 'number' &&
            typeof vMetrics.actualBoundingBoxRight === 'number'
              ? vMetrics.actualBoundingBoxLeft + vMetrics.actualBoundingBoxRight
              : vMetrics.width;
          if (vInkW > naturalAdvance * 1.45) {
            activeFont = primaryFont;
            ctx.font = primaryFont;
          } else {
            const variantW = vMetrics.width;
            variantOffsetX = Math.max(
              -naturalAdvance * 0.15,
              Math.min(naturalAdvance * 0.15, (naturalAdvance - variantW) * 0.5)
            );
          }
        }

        const glyphSample = inkSession.nextGlyph({
          token: ch,
          lineProgress: charProgress,
          wordProgress: wordProg,
          wordId: wordIdCounter,
          isWordStart: gi === 0,
          isWordEnd: gi === graphemes.length - 1 && graphemes.length > 1,
        });

        const inkStyle = resolveGlyphInkStyle(
          rgb,
          config.tool,
          penProfile,
          config.inkDensity,
          config.letterInkVariation,
          glyphSample.densityLevel
        );
        const fillStr = `rgba(${inkStyle.r}, ${inkStyle.g}, ${inkStyle.b}, ${inkStyle.alpha.toFixed(3)})`;

        // Micro-restrained pressure coupling (±0.6% max — preserves physical stroke width)
        const pressureGeoScale =
          1 + glyphSample.pressureSignal * vl.pressureVariation * 0.015;

        const charJitterX = (rng() * 2 - 1) * (0.18 + vl.messiness * 0.55);
        const charJitterY = (rng() * 2 - 1) * maxCharY;
        const charAngle = (rng() * 2 - 1) * maxCharRotRad;
        const scaleX = (1 + (rng() * 2 - 1) * maxCharScale) * edgeFactor * pressureGeoScale;
        const scaleY = (1 + (rng() * 2 - 1) * maxCharScale) * pressureGeoScale;
        const yAtCursor = baseY + baselineDrift(charProgress) + charJitterY;

        // Pivot rotation & micro-scaling around the glyph's horizontal midpoint so natural
        // kerning spacing between neighboring letters never drifts or collides.
        const pivotX = naturalAdvance * 0.5;

        ctx.save();
        ctx.translate(cursorX + pivotX + charJitterX, yAtCursor);
        ctx.rotate(charAngle);
        ctx.scale(scaleX, scaleY);

        if (config.latinGlyphWarp) {
          const warpSeed =
            (lineSeed ^
              Math.imul(wordIdCounter, 73856093) ^
              Math.imul(gi + 1, 19349663) ^
              Math.imul(ch.charCodeAt(0), 83492791)) >>>
            0;
          drawWarpedLatinGlyph(
            ctx,
            ch,
            -pivotX + variantOffsetX,
            0,
            activeFont,
            vl.fontSize,
            naturalAdvance,
            fillStr,
            inkStyle,
            config.tool,
            penProfile,
            emphasisMode,
            needsRestrainedStrokePass,
            vl.messiness,
            renderScale,
            warpSeed,
            rng
          );
        } else {
          drawPenStrokeWithStyle(
            ctx,
            ch,
            -pivotX + variantOffsetX,
            0,
            fillStr,
            inkStyle,
            config.tool,
            penProfile,
            emphasisMode,
            needsRestrainedStrokePass,
            rng
          );
        }

        ctx.restore();

        if (vl.spacing && gi < graphemes.length - 1) {
          const globalSp = resolveGlobalSpacing(config);
          const oWidthPx = vl.fontSize * 0.45;
          const baseDelta = (vl.spacing.letterGap.value - globalSp.letterGap) * oWidthPx;
          const jitterAmp =
            vl.spacing.letterGapVariation.value *
            Math.max(1.2, vl.spacing.letterGap.value * oWidthPx * 0.7);
          const jitter =
            deterministicSignedUnit(
              config.randomSeed,
              vl.sourceIndex,
              Math.max(0, wordIdCounter - 1),
              gi + 1,
              911
            ) * jitterAmp;
          cursorX += Math.max(naturalAdvance * 0.45, naturalAdvance + baseDelta + jitter);
        } else {
          const kerningDrift = (rng() * 2 - 1) * maxKernJitter;
          cursorX += naturalAdvance * edgeFactor + kerningDrift;
        }
      }
    }

    if (run.underline && run.text.trim().length > 0) {
      const endProgress = Math.max(0, Math.min(1, (cursorX - startX) / vl.availableWidth));
      const runEndY = baseY + baselineDrift(endProgress);
      const midPressure = pressureAt((startProgress + endProgress) * 0.5, 0.5);
      const fontScale = vl.fontSize / 32;
      const strokeW =
        config.tool === 'marker'
          ? Math.max(1.9, penProfile.underlineWidthPx * fontScale * 1.6)
          : Math.max(1.0, penProfile.underlineWidthPx * fontScale);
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
        {
          wobble: config.underlineWobble ?? 0.35,
          offsetRatio: config.underlineOffset ?? 0.42,
          ruler: Boolean(config.underlineRuler),
          strokeWidthPx: strokeW,
          seed: (lineSeed * 31 + Math.round(runStartX * 7) + Math.round(cursorX * 3)) | 0,
          isRtl: false,
        }
      );
    }
  }
}

/**
 * Arabic / RTL shaping-safe renderer:
 * Always draws complete connected Arabic words intact via a single fillText call so
 * contextual forms, Ruqaa/Naskh ligatures, diacritics, and bidi ordering stay 100% exact.
 *
 * Ink density distribution:
 * - Single connected Arabic cluster -> single coherent flat solid ink color (ZERO gradient fade).
 * - Multi-cluster Arabic word (separated at natural non-joining letters ا د ذ ر ز و ة) ->
 *   piecewise-constant flat color per connected cluster (zero horizontal fading inside any letter)
 *   with restrained intra-word continuity so words stay cohesive.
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

  let rtlSpaceCount = 0;
  let rtlSpaceWidthSum = 0;
  if (vl.paragraph) {
    ctx.font = buildCanvasFont(vl.fontFamily, vl.fontSize, 400, false);
    for (const run of vl.runs) {
      for (const tok of run.text.split(/(\s+)/)) {
        if (tok && /^\s+$/.test(tok)) {
          rtlSpaceCount++;
          rtlSpaceWidthSum += ctx.measureText(tok).width;
        }
      }
    }
  }
  const avgRtlSpacePx = rtlSpaceCount > 0 ? rtlSpaceWidthSum / rtlSpaceCount : vl.fontSize * 0.28;
  const rtlPlacement = vl.paragraph
    ? computeParagraphPlacement(vl, config, bulletIndent, true, rtlSpaceCount, avgRtlSpacePx)
    : null;
  const rtlJustifyExtra = rtlPlacement?.justifyExtraPerSpace ?? 0;

  const marginJitter = (rng() * 2 - 1) * (2.5 + vl.messiness * 4.5);
  const rightEdge = rtlPlacement
    ? rtlPlacement.startOffsetX
    : LOGICAL_WIDTH - config.marginX - bulletIndent + marginJitter;
  const baselineDrift = createBaselineDriftFn(vl.messiness, rng);
  const pressureAt = createContinuousPressureModel(lineSeed);
  const inkSession = createGlyphInkSessionModel(lineSeed, {
    isCursiveConnected: true,
    pressureVariation: vl.pressureVariation,
  });

  const fillRatio = vl.availableWidth > 0 ? vl.measuredWidth / vl.availableWidth : 0;
  const needsEdgeSqueeze = fillRatio > 0.74;

  if (vl.blockType === 'bullet' && vl.isFirstSubline) {
    drawBulletDot(
      ctx,
      rtlPlacement
        ? rtlPlacement.bulletX
        : LOGICAL_WIDTH - config.marginX - bulletIndent * 0.42 + marginJitter * 0.5,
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
  const maxWordRotRad = ((1.0 + vl.messiness * 1.45) * Math.PI) / 180;
  const maxWordScale = 0.018 + vl.messiness * 0.024;
  const maxWordY = 0.9 + vl.messiness * 1.45;

  let wordIdCounter = 0;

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
        if (vl.spacing) {
          const globalSp = resolveGlobalSpacing(config);
          const oWidthPx = vl.fontSize * 0.45;
          const gapDelta = (vl.spacing.wordGapRatio.value - globalSp.wordGapRatio) * oWidthPx;
          const jitter =
            deterministicSignedUnit(config.randomSeed, vl.sourceIndex, Math.max(0, wordIdCounter - 1), 0, 2311) *
            vl.spacing.wordGapVariation.value;
          const baseRef = Math.max(4, oWidthPx * vl.spacing.wordGapRatio.value);
          cursorX -=
            Math.max(w * 0.45, w + gapDelta + jitter * baseRef * 0.45) + rtlJustifyExtra;
        } else {
          const spaceJitter = (rng() * 2 - 1) * (0.75 + vl.messiness * 1.85);
          cursorX -= Math.max(w * 0.68, w * edgeFactor + spaceJitter) + rtlJustifyExtra;
        }
        continue;
      }

      wordIdCounter++;
      const clusters = splitArabicNonJoiningClusters(word);

      // Compute coherent word anchor density first so sub-word clusters stay visually unified
      const wordMidProg = Math.max(
        0,
        Math.min(1, (rightEdge - (cursorX - w * 0.5)) / vl.availableWidth)
      );
      const wordAnchor = inkSession.nextGlyph({
        token: word,
        lineProgress: wordMidProg,
        wordProgress: 0.45,
        wordId: wordIdCounter,
        isWordStart: true,
        isWordEnd: clusters.length <= 1,
      });

      // Compute flat piecewise-constant styles aligned strictly to non-joining rasm spans
      const clusterStyles: Array<{
        startT: number;
        endT: number;
        style: ResolvedGlyphInkStyle;
        pressureSignal: number;
      }> = [];

      let prevEndT = 0;
      for (let ci = 0; ci < clusters.length; ci++) {
        const cluster = clusters[ci];
        const prefixWidth =
          ci === clusters.length - 1
            ? w
            : Math.min(w, ctx.measureText(word.slice(0, cluster.end)).width);
        const endT = w > 1 ? Math.max(prevEndT, Math.min(1, prefixWidth / w)) : 1;
        const midT = (prevEndT + endT) * 0.5;
        const clusterLineProg = Math.max(
          0,
          Math.min(1, (rightEdge - (cursorX - w * midT)) / vl.availableWidth)
        );

        const clusterSample =
          ci === 0 && clusters.length === 1
            ? wordAnchor
            : inkSession.nextGlyph({
                token: cluster.text,
                lineProgress: clusterLineProg,
                wordProgress: midT,
                wordId: wordIdCounter,
                isWordStart: ci === 0,
                isWordEnd: ci === clusters.length - 1 && clusters.length > 1,
              });

        // Blend cluster density gently toward the word anchor so multi-cluster words stay
        // cohesive and any overhanging Ruqaa swash never clashes at a cluster boundary.
        const cohesiveDensity =
          clusters.length <= 1
            ? clusterSample.densityLevel
            : wordAnchor.densityLevel * 0.45 + clusterSample.densityLevel * 0.55;

        const style = resolveGlyphInkStyle(
          rgb,
          config.tool,
          penProfile,
          config.inkDensity,
          config.letterInkVariation,
          cohesiveDensity
        );

        clusterStyles.push({
          startT: prevEndT,
          endT,
          style,
          pressureSignal: clusterSample.pressureSignal,
        });
        prevEndT = endT;
      }

      const primaryStyle =
        clusterStyles[0]?.style ??
        resolveGlyphInkStyle(
          rgb,
          config.tool,
          penProfile,
          config.inkDensity,
          config.letterInkVariation,
          0
        );
      const avgPressure =
        clusterStyles.reduce((acc, c) => acc + c.pressureSignal, 0) /
        Math.max(1, clusterStyles.length);

      // Build shaping-safe flat fillStyle (NO artificial fading gradients inside any letter):
      // - Single connected Arabic cluster -> single flat solid rgba
      // - Multi-cluster Arabic word -> piecewise-constant step stops right at the non-joining
      //   rasm boundaries so every connected cluster receives 100% flat coherent ink density
      //   in a single intact fillText(word, 0, 0) call.
      let wordFill: string | CanvasGradient = `rgba(${primaryStyle.r}, ${primaryStyle.g}, ${primaryStyle.b}, ${primaryStyle.alpha.toFixed(3)})`;

      if (w > 8 && config.letterInkVariation > 0.02 && clusterStyles.length >= 2) {
        const grad = ctx.createLinearGradient(0, 0, -w, 0);
        let lastOffset = 0;
        for (let ci = 0; ci < clusterStyles.length; ci++) {
          const cs = clusterStyles[ci];
          const t0 = ci === 0 ? 0 : Math.max(lastOffset, Math.min(1, cs.startT));
          const t1 =
            ci === clusterStyles.length - 1
              ? 1
              : Math.max(t0, Math.min(1, cs.endT));
          if (t1 <= t0 && ci < clusterStyles.length - 1) continue;
          const rgba = `rgba(${cs.style.r}, ${cs.style.g}, ${cs.style.b}, ${cs.style.alpha.toFixed(3)})`;
          grad.addColorStop(t0, rgba);
          grad.addColorStop(t1, rgba);
          lastOffset = t1;
        }
        wordFill = grad;
      }

      const pressureGeoScale = 1 + avgPressure * vl.pressureVariation * 0.015;
      const wordY = baseY + baselineDrift(progress) + (rng() * 2 - 1) * maxWordY;
      const wordAngle = (rng() * 2 - 1) * maxWordRotRad;
      const scaleX = (1 + (rng() * 2 - 1) * maxWordScale) * edgeFactor * pressureGeoScale;
      const scaleY = (1 + (rng() * 2 - 1) * maxWordScale) * pressureGeoScale;

      ctx.save();
      ctx.translate(cursorX, wordY);
      ctx.rotate(wordAngle);
      ctx.scale(scaleX, scaleY);

      drawPenStrokeWithStyle(
        ctx,
        word,
        0,
        0,
        wordFill,
        primaryStyle,
        config.tool,
        penProfile,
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
      const fontScale = vl.fontSize / 32;
      const strokeW =
        config.tool === 'marker'
          ? Math.max(1.9, penProfile.underlineWidthPx * fontScale * 1.6)
          : Math.max(1.0, penProfile.underlineWidthPx * fontScale);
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
        {
          wobble: config.underlineWobble ?? 0.35,
          offsetRatio: config.underlineOffset ?? 0.42,
          ruler: Boolean(config.underlineRuler),
          strokeWidthPx: strokeW,
          seed: (lineSeed * 37 + Math.round(runStartX * 7) + Math.round(cursorX * 3)) | 0,
          isRtl: true,
        }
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
  releaseCanvas(blurCanvas);
}

export function downscaleCanvas(
  source: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number
): HTMLCanvasElement {
  if (source.width === targetWidth && source.height === targetHeight) {
    return source;
  }
  const out = document.createElement('canvas');
  out.width = targetWidth;
  out.height = targetHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return source;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
  return out;
}

/**
 * Applies physical flatbed/camera scan effects to the FINAL composited page
 * (AFTER all paper, ruling, bleed-through, Arabic, and Latin/"My Handwriting"
 * text layers are drawn together).
 *
 * All effects (blur, noise, uneven lighting, color shift, vignette, contrast,
 * and tilt) are parameterized in logical 1240×1754 coordinates so supersampled
 * preview (150 DPI) and export (300 DPI) match faithfully.
 */
export function applyScannedPostProcess(
  sourceCanvas: HTMLCanvasElement,
  config: HandwritingConfig,
  internalScale: number,
  pageSeed: number
): HTMLCanvasElement {
  const pageWidth = sourceCanvas.width;
  const pageHeight = sourceCanvas.height;
  const rng = createSeededRng(pageSeed + 9973);
  const colorShiftEarly = Math.max(0, Math.min(1, config.scanColorShift ?? 0.26));
  const scanBrightness = Math.max(-0.3, Math.min(0.5, config.scanBrightness ?? -0.06));
  const needsScanPixelRead =
    config.scanNoise > 0.01 ||
    config.scanContrast > 0.01 ||
    colorShiftEarly > 0.01 ||
    Math.abs(scanBrightness) > 0.001;
  const out = document.createElement('canvas');
  out.width = pageWidth;
  out.height = pageHeight;
  const ctx = out.getContext('2d', needsScanPixelRead ? { willReadFrequently: true } : undefined);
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

  // 1. Whole-page tilt + very slight optical lens blur over final composited page (ink + paper)
  const clampedBlurLogical = Math.max(0, Math.min(0.35, config.scanBlur));
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(pageWidth / 2, pageHeight / 2);
  ctx.rotate(angleRad);
  ctx.scale(scale, scale);
  ctx.shadowColor = 'rgba(18, 22, 28, 0.22)';
  ctx.shadowBlur = 16 * internalScale;
  if (clampedBlurLogical > 0.005) {
    ctx.filter = `blur(${(clampedBlurLogical * internalScale).toFixed(2)}px)`;
  }
  ctx.drawImage(sourceCanvas, -pageWidth / 2, -pageHeight / 2);
  ctx.restore();

  // 2. Uneven directional scanner / overhead lighting applied over BOTH text and paper
  const lightingStrength = Math.max(0, Math.min(1, config.scanLighting ?? 0.28));
  if (lightingStrength > 0.01) {
    ctx.save();
    // Diagonal lamp falloff (brighter top-left/top-right, subtly dimmer opposite corner)
    const lampAngle = rng() * 0.6 - 0.3;
    const x0 = pageWidth * (0.12 + lampAngle * 0.15);
    const x1 = pageWidth * (0.88 - lampAngle * 0.15);
    const lampGrad = ctx.createLinearGradient(x0, 0, x1, pageHeight);
    lampGrad.addColorStop(0, `rgba(255, 253, 246, ${(lightingStrength * 0.09).toFixed(3)})`);
    lampGrad.addColorStop(0.45, 'rgba(0, 0, 0, 0)');
    lampGrad.addColorStop(1, `rgba(34, 30, 26, ${(lightingStrength * 0.16).toFixed(3)})`);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = lampGrad;
    ctx.fillRect(0, 0, pageWidth, pageHeight);

    // Subtle soft secondary illumination falloff from one side edge
    const sideGrad = ctx.createRadialGradient(
      pageWidth * (0.28 + rng() * 0.44),
      pageHeight * (0.2 + rng() * 0.25),
      pageWidth * 0.08,
      pageWidth * 0.5,
      pageHeight * 0.5,
      pageHeight * 0.72
    );
    sideGrad.addColorStop(0, `rgba(255, 254, 249, ${(lightingStrength * 0.06).toFixed(3)})`);
    sideGrad.addColorStop(1, `rgba(28, 25, 22, ${(lightingStrength * 0.12).toFixed(3)})`);
    ctx.fillStyle = sideGrad;
    ctx.fillRect(0, 0, pageWidth, pageHeight);
    ctx.restore();
  }

  // 3. Paper-pivoted contrast (soft toe/shoulder so paper never blows out to white,
  //    ruled lines stay crisp, and ink keeps tonal variation without crushing to black),
  //    range-preserving whole-page Scan Brightness, deterministic noise, and sensor cast.
  const colorShift = Math.max(0, Math.min(1, config.scanColorShift ?? 0.26));
  const hasContrast = config.scanContrast > 0.01;
  const hasBrightness = Math.abs(scanBrightness) > 0.001;
  if (config.scanNoise > 0.01 || hasContrast || hasBrightness || colorShift > 0.01) {
    const noiseAmp = config.scanNoise * 22;
    const contrastStrength = Math.max(0, Math.min(1, config.scanContrast));
    const contrastK = 1 + contrastStrength * 0.52;
    const contrastKm1 = contrastK - 1;
    const highlightBoost = contrastStrength * 0.22;

    const paperRgb = hexToRgb(config.paperColor);
    const paperPivot = Math.max(
      32,
      Math.min(252, 0.299 * paperRgb.r + 0.587 * paperRgb.g + 0.114 * paperRgb.b)
    );
    const invPaperPivot = 1 / paperPivot;
    const highlightHeadroom = Math.max(1, 255 - paperPivot);
    const invHighlightHeadroom = 1 / highlightHeadroom;

    // Precompute exact 256-entry LUT for contrast + brightness so both preview & export
    // stay mathematically identical and run fast in horizontal strips.
    const toneLut = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      let c = v;
      if (hasContrast) {
        if (c <= paperPivot) {
          const t = (paperPivot - c) * invPaperPivot;
          const curved = (contrastK * t) / (1 + contrastKm1 * t);
          c = paperPivot * (1 - curved);
        } else {
          const s = (c - paperPivot) * invHighlightHeadroom;
          const shoulder = (s * (1 + highlightBoost)) / (1 + highlightBoost * s);
          c = paperPivot + highlightHeadroom * (shoulder > 1 ? 1 : shoulder);
        }
      }
      if (scanBrightness < 0) {
        // Darken proportionally toward 0 — zero highlight or shadow clipping
        c = c * (1 + scanBrightness);
      } else if (scanBrightness > 0) {
        // Brighten proportionally into remaining headroom toward 255 — zero white clipping
        c = c + (255 - c) * scanBrightness;
      }
      toneLut[v] = c;
    }

    // Gentle flatbed RGB sensor cast (deterministic per page seed)
    const castBias = (rng() - 0.5) * 2; // -1 (cool) to +1 (warm), slight warm skew
    const shiftBaseR = (castBias * 0.45 + 0.55) * colorShift * 8.5;
    const shiftBaseG = (castBias * 0.12 - 0.05) * colorShift * 4.5;
    const shiftBaseB = (-castBias * 0.48 - 0.52) * colorShift * 9.5;
    // Slight top-to-bottom tint drift across scanner bar
    const driftR = -colorShift * 3.0;
    const driftB = colorShift * 4.0;

    const invScale = 1 / internalScale;
    const invH = 1 / Math.max(1, pageHeight);
    const seedSalt = (pageSeed * 747796405 + 2891336453) | 0;

    // Process in horizontal strips so peak ImageData buffer stays ~6 MiB instead of 50-75 MiB
    const STRIP_H = 512;
    for (let stripY = 0; stripY < pageHeight; stripY += STRIP_H) {
      const stripH = Math.min(STRIP_H, pageHeight - stripY);
      const imgData = ctx.getImageData(0, stripY, pageWidth, stripH);
      const data = imgData.data;

      for (let localY = 0; localY < stripH; localY++) {
        const y = stripY + localY;
        const ly = (y * invScale) | 0;
        const yf = y * invH;
        const rowShiftR = shiftBaseR + driftR * yf;
        const rowShiftG = shiftBaseG;
        const rowShiftB = shiftBaseB + driftB * yf;
        const rowSeed = (Math.imul(ly + 17, 374761393) ^ seedSalt) | 0;
        const rowOffset = localY * pageWidth * 4;

        for (let x = 0; x < pageWidth; x++) {
          const px = rowOffset + x * 4;
          let grain = 0;
          if (noiseAmp > 0.1) {
            const lx = (x * invScale) | 0;
            let h = (Math.imul(lx + 11, 668265263) ^ rowSeed) | 0;
            h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
            h = h ^ (h >>> 16);
            grain = ((h >>> 0) / 4294967295 - 0.5) * noiseAmp;
          }

          const r = toneLut[data[px]] + grain + rowShiftR;
          const g = toneLut[data[px + 1]] + grain + rowShiftG;
          const b = toneLut[data[px + 2]] + grain + rowShiftB;

          data[px] = r < 0 ? 0 : r > 255 ? 255 : r;
          data[px + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          data[px + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
      }

      ctx.putImageData(imgData, 0, stripY);
    }
  }

  // 4. Radial edge vignette over final composited page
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

/**
 * Draws a "My Handwriting" visual line from normalized, optionally eroded source-res
 * alpha masks filled with a single dark ink color + subtle smooth intra-stroke variation.
 * Strictly zero warp, zero per-letter rotation, and slight seeded baseline offset per word.
 */
function renderMyHandwritingVisualLine(
  ctx: CanvasRenderingContext2D,
  vl: WrappedVisualLine,
  baseY: number,
  config: HandwritingConfig,
  penProfile: PenProfileSpec,
  glyphData: LoadedGlyphData,
  lineSeed: number
) {
  const gl = vl.glyphLine;
  if (!gl) return;

  const mhSpaces = gl.items.filter((it) => it.kind === 'space');
  const mhSpaceCount = mhSpaces.length;
  const mhAvgSpacePx =
    mhSpaceCount > 0
      ? mhSpaces.reduce((acc, it) => acc + it.advance, 0) / mhSpaceCount
      : vl.fontSize * 0.34;
  const mhPlacement = vl.paragraph
    ? computeParagraphPlacement(vl, config, gl.bulletIndent, false, mhSpaceCount, mhAvgSpacePx)
    : null;
  const mhJustifyExtra = mhPlacement?.justifyExtraPerSpace ?? 0;

  const startX = mhPlacement ? mhPlacement.startOffsetX : config.marginX + gl.bulletIndent;
  const inkColor = vl.inkColor || config.inkColor;
  const inkRgb = hexToRgb(inkColor);
  const baseStrokeWidth = Math.max(
    2.5,
    Math.min(14.0, config.myHandwritingStrokeWidth ?? DEFAULT_CENTERLINE_WIDTH_PX)
  );
  const smoothing = Math.max(
    0,
    Math.min(1, config.myHandwritingSmoothing ?? DEFAULT_CENTERLINE_SMOOTHING)
  );
  const pressureStrength = Math.max(
    0,
    Math.min(3, config.myHandwritingPressureStrength ?? DEFAULT_CENTERLINE_PRESSURE)
  );
  const pressureVariance = Math.max(0, Math.min(3, vl.pressureVariation ?? 0));
  const taperStrength = Math.max(
    0,
    Math.min(1, config.myHandwritingTaperStrength ?? DEFAULT_TAPER_STRENGTH)
  );
  const taperLengthPct = Math.max(
    0.03,
    Math.min(0.4, config.myHandwritingTaperLengthPct ?? DEFAULT_TAPER_LENGTH_PCT)
  );
  const fallbackIds = glyphData.fallbackIds;
  const reversedStrokes = glyphData.reversedStrokes;
  const strokeEdits = glyphData.strokeEdits;
  const messiness = Math.max(0, Math.min(1, vl.messiness ?? 0));
  const inkDensity = Math.max(0.45, Math.min(1, config.inkDensity ?? 0.9));
  const letterInkVariation = Math.max(0, Math.min(1, config.letterInkVariation ?? 0));

  // Per-line baseline drift: subtle seeded slope + gentle slow wave, clamped so lines never collide
  const slopeAmt = Math.max(0, Math.min(1, config.myHandwritingLineSlope ?? 0));
  const waveAmt = Math.max(0, Math.min(1, config.myHandwritingLineWave ?? 0));
  const maxSafeDrift = Math.max(2, Math.min(14, (vl.lineAdvance - vl.fontSize * 0.72) * 0.42));
  const lineDriftRng = createSeededRng((lineSeed * 2713 + 89) | 0);
  const slopeDir = lineDriftRng() * 2 - 1;
  const slopePx = slopeDir * slopeAmt * Math.min(11, maxSafeDrift * 0.85);
  const wavePhase = lineDriftRng() * Math.PI * 2;
  const waveCycles = 0.72 + lineDriftRng() * 0.65;
  const waveAmpPx = waveAmt * Math.min(6.5, maxSafeDrift * 0.55);
  const lineCurveY = (progress: number): number => {
    if (slopeAmt <= 0.001 && waveAmt <= 0.001) return 0;
    const p = Math.max(0, Math.min(1, progress));
    const raw =
      slopePx * (p - 0.5) +
      waveAmpPx * Math.sin(p * Math.PI * 2 * waveCycles + wavePhase);
    return Math.max(-maxSafeDrift, Math.min(maxSafeDrift, raw));
  };

  if (vl.blockType === 'bullet' && vl.isFirstSubline) {
    ctx.save();
    ctx.globalAlpha = inkDensity;
    ctx.fillStyle = inkColor;
    ctx.beginPath();
    ctx.arc(
      mhPlacement ? mhPlacement.bulletX : config.marginX + gl.bulletIndent * 0.42,
      baseY + lineCurveY(0) - vl.fontSize * 0.24,
      Math.max(2.1, vl.fontSize * 0.08),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
  }

  let underlineStart: number | null = null;
  let underlineEnd = 0;
  let underlineIdx = 0;
  // Exact rendered letter stroke width in logical px for My Handwriting
  const letterStrokeWidthPx = baseStrokeWidth * gl.glyphScale;
  const flushUnderline = () => {
    if (underlineStart === null) return;
    const uStart = underlineStart;
    const uEnd = underlineEnd;
    underlineStart = null;
    drawOrganicUnderline(
      ctx,
      uStart,
      uEnd,
      baseY,
      vl.fontSize,
      inkRgb,
      config.tool,
      penProfile,
      config.inkDensity,
      vl.messiness,
      vl.pressureVariation,
      0,
      {
        wobble: config.underlineWobble ?? 0.35,
        offsetRatio: config.underlineOffset ?? 0.42,
        ruler: Boolean(config.underlineRuler),
        strokeWidthPx: Math.max(1.0, letterStrokeWidthPx * 0.9),
        seed: (lineSeed * 43 + underlineIdx * 997 + Math.round(uStart * 5)) | 0,
        isRtl: false,
        alphaOverride: 0.96,
        baselineOffsetAt:
          slopeAmt > 0.001 || waveAmt > 0.001
            ? (x) => lineCurveY((x - startX) / Math.max(1, vl.availableWidth))
            : undefined,
      }
    );
    underlineIdx++;
  };

  // Smooth correlated per-word + per-glyph pressure variance, ink density rhythm,
  // and seeded messiness (small baseline drift & subtle slant) for My Handwriting
  const pressureRng = createSeededRng((lineSeed * 9176 + 523) | 0);
  const linePressureWave = createContinuousPressureModel(lineSeed + 1777);
  const mhMessRng = createSeededRng((lineSeed * 4999 + 131) | 0);
  const lineDriftFn = messiness > 0.001 ? createBaselineDriftFn(messiness, mhMessRng) : null;
  const lineDriftScale = Math.min(1, messiness * 1.15);
  const mhInkSession = createGlyphInkSessionModel(lineSeed + 331, {
    isCursiveConnected: false,
    pressureVariation: 0,
  });

  let wordPressureShift = (pressureRng() * 2 - 1) * 0.6;
  let glyphPressureState = (pressureRng() * 2 - 1) * 0.4;
  let glyphIdxInLine = 0;
  let mhWordId = 0;
  let mhWordCharIdx = 0;
  let justifyAccum = 0;

  for (const item of gl.items) {
    if (item.kind === 'space') {
      wordPressureShift = wordPressureShift * 0.4 + (pressureRng() * 2 - 1) * 0.72;
      wordPressureShift = Math.max(-1, Math.min(1, wordPressureShift));
      mhWordId++;
      mhWordCharIdx = 0;
      justifyAccum += mhJustifyExtra;
    }
    const penX = startX + item.x + justifyAccum;
    const itemLeft = (item.inkLeftX !== undefined ? startX + item.inkLeftX : startX + item.x) + justifyAccum;
    const itemRight =
      (item.inkRightX !== undefined ? startX + item.inkRightX : startX + item.x + item.advance) +
      justifyAccum;

    if (item.underline && item.kind !== 'space') {
      if (underlineStart === null) underlineStart = itemLeft;
      underlineEnd = itemRight;
    } else if (!item.underline) {
      flushUnderline();
    } else if (item.underline && underlineStart !== null) {
      underlineEnd = itemRight;
    }

    const lineProgress = Math.max(
      0,
      Math.min(1, (item.x + justifyAccum) / Math.max(1, vl.availableWidth))
    );
    const curveOffsetY = lineCurveY(lineProgress);

    if (item.kind === 'missing') {
      ctx.save();
      const boxH = vl.fontSize * 0.68;
      const boxY = baseY + item.wordOffsetY + curveOffsetY - boxH;
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      ctx.strokeRect(penX + 1, boxY, Math.max(6, item.advance - 2), boxH);
      ctx.setLineDash([]);
      ctx.fillStyle = '#b45309';
      ctx.font = `${Math.max(10, vl.fontSize * 0.42).toFixed(1)}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.char, penX + item.advance * 0.5, boxY + boxH * 0.5);
      ctx.restore();
      continue;
    }

    if (item.kind !== 'glyph' || !item.glyph || !item.metrics || !item.sheet) {
      continue;
    }

    const img = glyphData.images.get(item.glyph.id);
    if (!img || !img.complete || img.naturalWidth === 0) continue;

    const sheetScaleFactor = item.sheet.commonScaleFactor || 1;
    const targetWidthOnSheet = baseStrokeWidth / sheetScaleFactor;
    const useOriginal = fallbackIds?.has(item.glyph.id) ?? false;

    // Apply correlated per-glyph / per-word pressure variance quantized to 0.05 steps for caching
    let effectivePressure = pressureStrength;
    if (pressureVariance > 0.005 && pressureStrength > 0.001) {
      const slowWave = linePressureWave(lineProgress, (glyphIdxInLine % 7) / 6);
      glyphPressureState = glyphPressureState * 0.42 + (pressureRng() * 2 - 1) * 0.78;
      const combinedWave = Math.max(
        -1.35,
        Math.min(1.35, slowWave * 0.4 + wordPressureShift * 0.38 + glyphPressureState * 0.52)
      );
      const amp = pressureVariance * 0.42;
      const rawP = pressureStrength * (1 + combinedWave * amp) + combinedWave * pressureVariance * 0.14;
      effectivePressure = Math.max(0, Math.min(3, Math.round(rawP * 20) / 20));
    }

    // Correlated letter-to-letter ink density variation scaled by inkDensity & letterInkVariation
    const inkSample = mhInkSession.nextGlyph({
      token: item.char,
      lineProgress,
      wordProgress: Math.min(1, (mhWordCharIdx % 6) / 5),
      wordId: mhWordId,
      isWordStart: mhWordCharIdx === 0,
      isWordEnd: false,
    });
    const varRange = letterInkVariation * 0.44;
    const headroom = varRange * 0.24;
    const rawAlpha =
      inkDensity -
      headroom +
      (inkSample.densityLevel >= 0
        ? inkSample.densityLevel * varRange * 0.68
        : inkSample.densityLevel * varRange * 0.92);
    const glyphAlpha = Math.max(0.32, Math.min(1, rawAlpha));

    // Seeded messiness: subtle baseline drift + small slant (exact 0 at 0% messiness)
    const charDriftY = lineDriftFn
      ? lineDriftFn(lineProgress) * lineDriftScale * 0.72 + (mhMessRng() * 2 - 1) * messiness * 1.65
      : 0;
    const charSlant = messiness > 0.001 ? (mhMessRng() * 2 - 1) * messiness * 0.085 : 0;

    glyphIdxInLine++;
    mhWordCharIdx++;

    const processedCanvas = getCenterlineGlyphCanvas(
      item.glyph,
      img,
      targetWidthOnSheet,
      smoothing,
      effectivePressure,
      inkColor,
      glyphData.centerlines,
      useOriginal,
      reversedStrokes,
      taperStrength,
      taperLengthPct,
      false,
      strokeEdits
    );

    const sheetScale = item.sheet.commonScaleFactor * gl.glyphScale;
    const drawX = item.usesInkDrawX ? penX : penX + item.metrics.leftOffset * sheetScale;
    const totalBaselineY = baseY + item.wordOffsetY + curveOffsetY + charDriftY;
    const drawY = totalBaselineY - item.metrics.baselineY * sheetScale;
    const drawW = item.glyph.width * sheetScale;
    const drawH = item.glyph.height * sheetScale;

    if (charSlant !== 0 || glyphAlpha < 0.999) {
      ctx.save();
      ctx.globalAlpha = glyphAlpha;
      if (charSlant !== 0) {
        const pivotX = drawX + drawW * 0.5;
        const pivotY = totalBaselineY;
        ctx.translate(pivotX, pivotY);
        ctx.transform(1, 0, charSlant, 1, 0, 0);
        ctx.drawImage(processedCanvas, drawX - pivotX, drawY - pivotY, drawW, drawH);
      } else {
        ctx.drawImage(processedCanvas, drawX, drawY, drawW, drawH);
      }
      ctx.restore();
    } else {
      ctx.drawImage(processedCanvas, drawX, drawY, drawW, drawH);
    }
  }

  flushUnderline();
}

export interface RenderOptions {
  /** 150 DPI for fast interactive preview, 300 DPI for print-grade A4 PDF/PNG export */
  targetDpi?: 150 | 300;
  /** Optional loaded scanned PNG glyphs & saved metrics for "My Handwriting" */
  glyphData?: LoadedGlyphData | null;
  /** Optional block-type spacing overrides from the Lines tab */
  blockSpacingOverrides?: BlockSpacingOverrides;
}

export interface RenderResult {
  canvases: HTMLCanvasElement[];
  pagesMeta: RenderedPageMeta[];
  missingGlyphChars: string[];
}

export function resolveRenderScale(
  config: HandwritingConfig,
  targetDpi: 150 | 300
): number {
  const outputScale = targetDpi / PREVIEW_DPI;
  // Internal canvas scaling:
  // - Preview (150 DPI): 2.0× (2480×3508 = 8.70 MP) both with and without Edge Wear —
  //   halves memory vs 3.0× while preserving fine Edge Wear erosion detail.
  // - Export (300 DPI): 2.5× (3100×4385 = 13.59 MP) — strictly under the 16 MP browser
  //   canvas ceiling while retaining crisp supersampled anti-aliasing & Edge Wear.
  const useEdgeWear = (config.edgeWear ?? 0) > 0.001;
  const MAX_INTERNAL_EXPORT_SCALE = 2.5;
  return targetDpi === PREVIEW_DPI
    ? 2.0
    : Math.min(MAX_INTERNAL_EXPORT_SCALE, useEdgeWear ? 2.5 : outputScale * 1.5);
}

export function renderDocumentToCanvases(
  lines: DocumentLine[],
  overrides: Record<number, LineOverride>,
  config: HandwritingConfig,
  options: RenderOptions = {}
): RenderResult {
  const targetDpi = options.targetDpi ?? PREVIEW_DPI;
  const outputScale = targetDpi / PREVIEW_DPI;
  const outputWidth = Math.round(LOGICAL_WIDTH * outputScale);
  const outputHeight = Math.round(LOGICAL_HEIGHT * outputScale);

  const useEdgeWear = (config.edgeWear ?? 0) > 0.001;
  const renderScale = resolveRenderScale(config, targetDpi);
  const pageWidth = Math.round(LOGICAL_WIDTH * renderScale);
  const pageHeight = Math.round(LOGICAL_HEIGHT * renderScale);

  const penProfile = getPenProfile(config.penProfile);

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 10;
  measureCanvas.height = 10;
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    return { canvases: [], pagesMeta: [], missingGlyphChars: [] };
  }

  const glyphData = options.glyphData ?? null;
  const glyphCtx: GlyphLayoutContext | undefined =
    glyphData?.manifest &&
    !config.customEnglishFont &&
    config.englishFont === MY_HANDWRITING_FONT
      ? {
          data: glyphData,
          variantMap: buildVariantMap(glyphData.manifest),
          lastVariantByChar: new Map<string, number>(),
          rng: createGlyphRng(config.randomSeed * 7919 + 13),
          missingChars: new Set<string>(),
        }
      : undefined;

  const paginated = paginateLines(
    measureCtx,
    lines,
    overrides,
    config,
    penProfile,
    glyphCtx,
    options.blockSpacingOverrides
  );

  // Pass 1: Transparent offscreen ink layer with fine-tip stroke geometry & restrained micro-physics
  const inkLayers: Array<HTMLCanvasElement | null> = [];
  const glyphInkLayers: Array<HTMLCanvasElement | null> = [];
  const lineIndexSets: number[][] = [];
  const needsInkDeposition =
    config.edgeRoughness > 0.01 ||
    config.pressureVariation > 0.01 ||
    config.inkFlowVariation > 0.01 ||
    config.inkAccumulation > 0.01 ||
    config.terminalVariation > 0.01 ||
    config.paperGrain > 0.01;

  paginated.forEach((page, pageIdx) => {
    const lineSet = new Set<number>();
    const hasGlyphLines = page.lines.some((pl) => Boolean(pl.visualLine.glyphLine));
    const hasNonGlyphLtr = page.lines.some(
      (pl) =>
        pl.visualLine.blockType !== 'blank' &&
        pl.visualLine.direction !== 'rtl' &&
        !pl.visualLine.glyphLine
    );
    const hasRtlLines = page.lines.some(
      (pl) => pl.visualLine.blockType !== 'blank' && pl.visualLine.direction === 'rtl'
    );
    const needsInkCanvas = hasRtlLines || hasNonGlyphLtr;
    const useLatinTexture = config.latinInkTexture && hasNonGlyphLtr;

    let inkCanvas: HTMLCanvasElement | null = null;
    let inkCtx: CanvasRenderingContext2D | null = null;
    if (needsInkCanvas) {
      inkCanvas = document.createElement('canvas');
      inkCanvas.width = pageWidth;
      inkCanvas.height = pageHeight;
      inkCtx = inkCanvas.getContext(
        '2d',
        needsInkDeposition || useEdgeWear ? { willReadFrequently: true } : undefined
      );
      if (inkCtx) {
        inkCtx.scale(renderScale, renderScale);
      }
    }

    let latinCanvas: HTMLCanvasElement | null = null;
    let latinCtx: CanvasRenderingContext2D | null = null;
    let glyphCanvas: HTMLCanvasElement | null = null;
    let glyphLayerCtx: CanvasRenderingContext2D | null = null;

    if (useLatinTexture) {
      latinCanvas = document.createElement('canvas');
      latinCanvas.width = pageWidth;
      latinCanvas.height = pageHeight;
      latinCtx = latinCanvas.getContext('2d', { willReadFrequently: true });
      if (latinCtx) {
        latinCtx.scale(renderScale, renderScale);
      }
    }

    if (hasGlyphLines && glyphData) {
      glyphCanvas = document.createElement('canvas');
      glyphCanvas.width = pageWidth;
      glyphCanvas.height = pageHeight;
      glyphLayerCtx = glyphCanvas.getContext(
        '2d',
        useEdgeWear ? { willReadFrequently: true } : undefined
      );
      if (glyphLayerCtx) {
        glyphLayerCtx.scale(renderScale, renderScale);
      }
    }

    const pageSeed = config.randomSeed * 1009 + (pageIdx + 1) * 7919;

    for (let i = 0; i < page.lines.length; i++) {
      const { visualLine, y } = page.lines[i];
      lineSet.add(visualLine.sourceIndex);
      if (visualLine.blockType === 'blank' || visualLine.runs.length === 0) {
        continue;
      }

      // Seed strictly per source line and subline index so editing one line never reshuffles other lines
      const lineSeed =
        config.randomSeed * 31337 +
        visualLine.sourceIndex * 997 +
        (visualLine.sublineIndex ?? 0) * 53;
      const lineRng = createSeededRng(lineSeed);

      if (visualLine.direction === 'rtl' && inkCtx) {
        renderRtlVisualLine(inkCtx, visualLine, y, config, penProfile, lineSeed, lineRng);
      } else if (visualLine.glyphLine && glyphLayerCtx && glyphData) {
        renderMyHandwritingVisualLine(
          glyphLayerCtx,
          visualLine,
          y,
          config,
          penProfile,
          glyphData,
          lineSeed
        );
      } else if (latinCtx ?? inkCtx) {
        renderLtrVisualLine(
          (latinCtx ?? inkCtx)!,
          visualLine,
          y,
          config,
          penProfile,
          lineSeed,
          lineRng,
          renderScale
        );
      }
    }

    if (latinCanvas && latinCtx) {
      applyBallpointInkTexture(latinCanvas, {
        tool: config.tool,
        renderScale,
        pageSeed,
      });
      if (inkCtx) {
        inkCtx.save();
        inkCtx.setTransform(1, 0, 0, 1, 0, 0);
        inkCtx.drawImage(latinCanvas, 0, 0);
        inkCtx.restore();
      }
      releaseCanvas(latinCanvas);
    }
    if (inkCanvas && needsInkCanvas && needsInkDeposition) {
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

    if (useEdgeWear) {
      if (inkCanvas) {
        applyEdgeWear(inkCanvas, config.edgeWear, renderScale, pageSeed);
      }
      if (glyphCanvas) {
        applyEdgeWear(glyphCanvas, config.edgeWear, renderScale, pageSeed + 17);
      }
    }

    inkLayers.push(inkCanvas);
    glyphInkLayers.push(glyphCanvas);
    lineIndexSets.push(Array.from(lineSet));
  });

  releaseCanvas(measureCanvas);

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

    const glyphCanvas = glyphInkLayers[pageIdx];
    if (glyphCanvas) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(glyphCanvas, 0, 0);
      ctx.restore();
      releaseCanvas(glyphCanvas);
      glyphInkLayers[pageIdx] = null;
    }

    ctx.save();
    ctx.scale(renderScale, renderScale);
    drawLightingAndSpineShadows(ctx, config, page);
    ctx.restore();

    const postProcessed = config.scanEnabled
      ? applyScannedPostProcess(sheetCanvas, config, renderScale, pageSeed)
      : sheetCanvas;
    if (postProcessed !== sheetCanvas) {
      releaseCanvas(sheetCanvas);
    }

    // Downscale from supersampled internal canvas to target output resolution for crisp AA edges
    const finalCanvas = downscaleCanvas(postProcessed, outputWidth, outputHeight);
    if (finalCanvas !== postProcessed) {
      releaseCanvas(postProcessed);
    }

    canvases.push(finalCanvas);
    pagesMeta.push({
      pageNumber: pageIdx + 1,
      lineIndices: lineIndexSets[pageIdx] ?? [],
      hasRtl: page.hasRtl,
      hasLtr: page.hasLtr,
    });
  });

  // Release all temporary ink canvases after bleed-through compositing completes
  for (let i = 0; i < inkLayers.length; i++) {
    releaseCanvas(inkLayers[i]);
    inkLayers[i] = null;
  }

  const missingGlyphChars = glyphCtx
    ? Array.from(glyphCtx.missingChars).sort()
    : [];

  return { canvases, pagesMeta, missingGlyphChars };
}

export interface FacingSheetFieldInput {
  id: string;
  label: string;
  value: string;
  xPct: number;
  yPct: number;
  fontSize?: number;
}

export interface FacingSheetFieldBoxResult {
  id: string;
  label: string;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  overflows: boolean;
}

export interface FacingSheetCompositeResult {
  canvas: HTMLCanvasElement;
  missingGlyphChars: string[];
  overflowingFields: string[];
  fieldBoxes: FacingSheetFieldBoxResult[];
  signatureBox: {
    xPct: number;
    yPct: number;
    widthPct: number;
    heightPct: number;
    overflows: boolean;
  } | null;
  layerErrors: string[];
}

/**
 * Renders a complete A4 Facing Sheet using the EXACT same fonts, tuned Style/Page
 * handwriting controls, ink deposition, Edge Wear, paper grain, lighting shadows,
 * and scan post-processing as content pages — without notebook ruled/margin lines.
 * The uploaded signature stays clean (no ink wear or distortion).
 */
export function renderFacingSheetComposite(
  fields: FacingSheetFieldInput[],
  documentConfig: HandwritingConfig,
  facingSeed: number,
  sheetImg: HTMLImageElement | null,
  signatureCanvas: HTMLCanvasElement | null,
  signaturePlacement: { xPct: number; yPct: number; widthPct: number } | null,
  signatureAspect: number,
  glyphData: LoadedGlyphData | null,
  targetDpi: 150 | 300 = PREVIEW_DPI
): FacingSheetCompositeResult {
  const outputScale = targetDpi / PREVIEW_DPI;
  const outputWidth = Math.round(LOGICAL_WIDTH * outputScale);
  const outputHeight = Math.round(LOGICAL_HEIGHT * outputScale);

  const renderScale = resolveRenderScale(documentConfig, targetDpi);
  const pageWidth = Math.round(LOGICAL_WIDTH * renderScale);
  const pageHeight = Math.round(LOGICAL_HEIGHT * renderScale);
  const penProfile = getPenProfile(documentConfig.penProfile);
  const seed = facingSeed | 0;
  const pageSeed = seed * 1009 + 7919;

  const layerErrors: string[] = [];
  const overflowingFields: string[] = [];
  const fieldBoxes: FacingSheetFieldBoxResult[] = [];

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 10;
  measureCanvas.height = 10;
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    const empty = document.createElement('canvas');
    empty.width = outputWidth;
    empty.height = outputHeight;
    return {
      canvas: empty,
      missingGlyphChars: [],
      overflowingFields: [],
      fieldBoxes: [],
      signatureBox: null,
      layerErrors: ['Canvas 2D context is unavailable.'],
    };
  }

  const useEdgeWear = (documentConfig.edgeWear ?? 0) > 0.001;
  const needsInkDeposition =
    documentConfig.edgeRoughness > 0.01 ||
    documentConfig.pressureVariation > 0.01 ||
    documentConfig.inkFlowVariation > 0.01 ||
    documentConfig.inkAccumulation > 0.01 ||
    documentConfig.terminalVariation > 0.01 ||
    documentConfig.paperGrain > 0.01;

  const glyphCtx: GlyphLayoutContext | undefined =
    glyphData?.manifest &&
    !documentConfig.customEnglishFont &&
    documentConfig.englishFont === MY_HANDWRITING_FONT
      ? {
          data: glyphData,
          variantMap: buildVariantMap(glyphData.manifest),
          lastVariantByChar: new Map<string, number>(),
          rng: createGlyphRng(seed * 7919 + 13),
          missingChars: new Set<string>(),
        }
      : undefined;

  // Plan visual lines for all fields first so we only allocate needed offscreen layers
  interface PlannedFieldLine {
    field: FacingSheetFieldInput;
    fieldIndex: number;
    direction: TextDirection;
    fontSize: number;
    startX: number;
    baseY: number;
    fieldConfig: HandwritingConfig;
    visualLines: WrappedVisualLine[];
  }
  const plannedFields: PlannedFieldLine[] = [];
  let hasGlyphLines = false;
  let hasNonGlyphLtr = false;
  let hasRtlLines = false;

  fields.forEach((field, fieldIndex) => {
    const text = field.value ?? '';
    const fieldFontSize = Math.max(
      14,
      Math.min(64, field.fontSize ?? documentConfig.baseFontSize)
    );
    const startX = field.xPct * LOGICAL_WIDTH;
    const baseY = field.yPct * LOGICAL_HEIGHT;

    if (!text.trim()) {
      fieldBoxes.push({
        id: field.id,
        label: field.label,
        xPct: field.xPct,
        yPct: field.yPct,
        widthPct: Math.max(0.12, (field.label.length * fieldFontSize * 0.45) / LOGICAL_WIDTH),
        heightPct: (fieldFontSize * 0.95) / LOGICAL_HEIGHT,
        overflows: false,
      });
      return;
    }

    const direction = detectTextDirection(text);
    const fieldConfig: HandwritingConfig = {
      ...documentConfig,
      randomSeed: seed,
      baseFontSize: fieldFontSize,
      marginX: 0,
      baseLineSpacing: fieldFontSize * 1.45,
      headingLineSpacing: 1,
      normalLineSpacing: 1,
      blankLineSpacing: 1,
    };

    const docLine: DocumentLine = {
      index: fieldIndex,
      blockType: 'paragraph',
      direction,
      runs: [{ text, bold: false, italic: false, underline: false }],
      plainText: text,
      rawLine: text,
    };

    try {
      const wrapped = wrapRunsForLine(
        measureCtx,
        docLine,
        undefined,
        fieldConfig,
        penProfile,
        glyphCtx
      );
      const nonBlank = wrapped.filter((vl) => vl.blockType !== 'blank' && vl.runs.length > 0);
      if (nonBlank.length === 0) return;

      for (const vl of nonBlank) {
        if (vl.direction === 'rtl') hasRtlLines = true;
        else if (vl.glyphLine && glyphData) hasGlyphLines = true;
        else hasNonGlyphLtr = true;
      }

      plannedFields.push({
        field,
        fieldIndex,
        direction,
        fontSize: fieldFontSize,
        startX,
        baseY,
        fieldConfig,
        visualLines: nonBlank,
      });
    } catch (err) {
      layerErrors.push(
        `Field "${field.label}" failed to wrap: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  });

  releaseCanvas(measureCanvas);

  const needsInkCanvas = hasRtlLines || hasNonGlyphLtr;
  const useLatinTexture = documentConfig.latinInkTexture && hasNonGlyphLtr;

  let inkCanvas: HTMLCanvasElement | null = null;
  let inkCtx: CanvasRenderingContext2D | null = null;
  if (needsInkCanvas) {
    inkCanvas = document.createElement('canvas');
    inkCanvas.width = pageWidth;
    inkCanvas.height = pageHeight;
    inkCtx = inkCanvas.getContext(
      '2d',
      needsInkDeposition || useEdgeWear ? { willReadFrequently: true } : undefined
    );
    if (inkCtx) inkCtx.scale(renderScale, renderScale);
  }

  let latinCanvas: HTMLCanvasElement | null = null;
  let latinCtx: CanvasRenderingContext2D | null = null;
  if (useLatinTexture) {
    latinCanvas = document.createElement('canvas');
    latinCanvas.width = pageWidth;
    latinCanvas.height = pageHeight;
    latinCtx = latinCanvas.getContext('2d', { willReadFrequently: true });
    if (latinCtx) latinCtx.scale(renderScale, renderScale);
  }

  let glyphCanvas: HTMLCanvasElement | null = null;
  let glyphLayerCtx: CanvasRenderingContext2D | null = null;
  if (hasGlyphLines && glyphData) {
    glyphCanvas = document.createElement('canvas');
    glyphCanvas.width = pageWidth;
    glyphCanvas.height = pageHeight;
    glyphLayerCtx = glyphCanvas.getContext(
      '2d',
      useEdgeWear ? { willReadFrequently: true } : undefined
    );
    if (glyphLayerCtx) glyphLayerCtx.scale(renderScale, renderScale);
  }

  // Render each field onto its exact matching content-page ink layer
  for (const pf of plannedFields) {
    try {
      let curY = pf.baseY;
      let maxWidthPx = 0;
      let minTopPx = pf.baseY - pf.fontSize * 0.72;
      let maxBotPx = pf.baseY + pf.fontSize * 0.16;

      for (const vl of pf.visualLines) {
        const lineSeed =
          seed * 31337 + pf.fieldIndex * 997 + (vl.sublineIndex ?? 0) * 53;
        const lineRng = createSeededRng(lineSeed);

        const vlWidth = Math.max(0, vl.measuredWidth);
        if (vlWidth > maxWidthPx) maxWidthPx = vlWidth;
        minTopPx = Math.min(minTopPx, curY - vl.fontSize * 0.72);
        maxBotPx = Math.max(maxBotPx, curY + vl.fontSize * 0.22);

        if (vl.direction === 'rtl' && inkCtx) {
          // Anchor RTL visual left edge near startX while keeping native RTL shaping & kerning
          inkCtx.save();
          inkCtx.translate(pf.startX + vlWidth - LOGICAL_WIDTH, 0);
          renderRtlVisualLine(inkCtx, vl, curY, pf.fieldConfig, penProfile, lineSeed, lineRng);
          inkCtx.restore();
        } else if (vl.glyphLine && glyphLayerCtx && glyphData) {
          glyphLayerCtx.save();
          glyphLayerCtx.translate(pf.startX, 0);
          renderMyHandwritingVisualLine(
            glyphLayerCtx,
            vl,
            curY,
            pf.fieldConfig,
            penProfile,
            glyphData,
            lineSeed
          );
          glyphLayerCtx.restore();
        } else if (latinCtx ?? inkCtx) {
          const targetCtx = (latinCtx ?? inkCtx)!;
          targetCtx.save();
          targetCtx.translate(pf.startX, 0);
          renderLtrVisualLine(
            targetCtx,
            vl,
            curY,
            pf.fieldConfig,
            penProfile,
            lineSeed,
            lineRng,
            renderScale
          );
          targetCtx.restore();
        }

        curY += vl.lineAdvance;
      }

      const minLeftPx = pf.startX;
      const maxRightPx = pf.startX + maxWidthPx;
      const overflows =
        minLeftPx < 4 ||
        maxRightPx > LOGICAL_WIDTH - 4 ||
        minTopPx < 4 ||
        maxBotPx > LOGICAL_HEIGHT - 4;
      if (overflows) overflowingFields.push(pf.field.label);

      fieldBoxes.push({
        id: pf.field.id,
        label: pf.field.label,
        xPct: pf.field.xPct,
        yPct: pf.field.yPct,
        widthPct: Math.max(0.06, maxWidthPx / LOGICAL_WIDTH),
        heightPct: Math.max(0.02, (maxBotPx - minTopPx) / LOGICAL_HEIGHT),
        overflows,
      });
    } catch (err) {
      layerErrors.push(
        `Field "${pf.field.label}" failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // Exact same ink texture, deposition, and Edge Wear pipeline as content pages
  if (latinCanvas && latinCtx) {
    applyBallpointInkTexture(latinCanvas, {
      tool: documentConfig.tool,
      renderScale,
      pageSeed,
    });
    if (inkCtx) {
      inkCtx.save();
      inkCtx.setTransform(1, 0, 0, 1, 0, 0);
      inkCtx.drawImage(latinCanvas, 0, 0);
      inkCtx.restore();
    }
    releaseCanvas(latinCanvas);
  }
  if (inkCanvas && needsInkCanvas && needsInkDeposition) {
    applyStrokeAwareInkDeposition(inkCanvas, {
      edgeRoughness: documentConfig.edgeRoughness,
      pressureVariation: documentConfig.pressureVariation,
      inkFlowVariation: documentConfig.inkFlowVariation,
      inkAccumulation: documentConfig.inkAccumulation,
      terminalVariation: documentConfig.terminalVariation,
      paperGrain: documentConfig.paperGrain,
      tool: documentConfig.tool,
      penProfile,
      renderScale,
      pageSeed,
    });
  }
  if (useEdgeWear) {
    if (inkCanvas) {
      applyEdgeWear(inkCanvas, documentConfig.edgeWear, renderScale, pageSeed);
    }
    if (glyphCanvas) {
      applyEdgeWear(glyphCanvas, documentConfig.edgeWear, renderScale, pageSeed + 17);
    }
  }

  // Composite onto page canvas: paper grain -> multiplied form -> ink -> glyph -> clean signature -> lighting -> scan
  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = pageWidth;
  sheetCanvas.height = pageHeight;
  const ctx = sheetCanvas.getContext('2d');
  if (!ctx) {
    releaseCanvas(inkCanvas);
    releaseCanvas(glyphCanvas);
    releaseCanvas(sheetCanvas);
    const empty = document.createElement('canvas');
    empty.width = outputWidth;
    empty.height = outputHeight;
    return {
      canvas: empty,
      missingGlyphChars: glyphCtx ? Array.from(glyphCtx.missingChars).sort() : [],
      overflowingFields,
      fieldBoxes,
      signatureBox: null,
      layerErrors: [...layerErrors, 'Canvas 2D context is unavailable.'],
    };
  }

  ctx.save();
  ctx.scale(renderScale, renderScale);
  drawPaperGrainSurface(ctx, documentConfig, pageSeed);

  if (sheetImg && sheetImg.complete && sheetImg.naturalWidth > 0 && sheetImg.naturalHeight > 0) {
    try {
      const srcAspect = sheetImg.naturalWidth / sheetImg.naturalHeight;
      const dstAspect = LOGICAL_WIDTH / LOGICAL_HEIGHT;
      let drawW = LOGICAL_WIDTH;
      let drawH = LOGICAL_HEIGHT;
      let drawX = 0;
      let drawY = 0;
      if (srcAspect > dstAspect) {
        drawH = LOGICAL_WIDTH / srcAspect;
        drawY = (LOGICAL_HEIGHT - drawH) * 0.5;
      } else {
        drawW = LOGICAL_HEIGHT * srcAspect;
        drawX = (LOGICAL_WIDTH - drawW) * 0.5;
      }
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(sheetImg, drawX, drawY, drawW, drawH);
      ctx.restore();
    } catch (err) {
      layerErrors.push(
        `Sheet image failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  ctx.restore();

  if (inkCanvas) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(inkCanvas, 0, 0);
    ctx.restore();
    releaseCanvas(inkCanvas);
    inkCanvas = null;
  }

  if (glyphCanvas) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(glyphCanvas, 0, 0);
    ctx.restore();
    releaseCanvas(glyphCanvas);
    glyphCanvas = null;
  }

  // Clean signature with zero handwriting wear/variation
  let signatureBox: FacingSheetCompositeResult['signatureBox'] = null;
  if (signatureCanvas && signaturePlacement && signatureCanvas.width > 0 && signatureCanvas.height > 0) {
    try {
      const sigW = Math.max(24, signaturePlacement.widthPct * LOGICAL_WIDTH);
      const sigH = sigW * signatureAspect;
      const sigX = signaturePlacement.xPct * LOGICAL_WIDTH - sigW * 0.5;
      const sigY = signaturePlacement.yPct * LOGICAL_HEIGHT - sigH * 0.5;
      ctx.save();
      ctx.scale(renderScale, renderScale);
      ctx.drawImage(signatureCanvas, sigX, sigY, sigW, sigH);
      ctx.restore();

      const overflows =
        sigX < 0 || sigX + sigW > LOGICAL_WIDTH || sigY < 0 || sigY + sigH > LOGICAL_HEIGHT;
      signatureBox = {
        xPct: sigX / LOGICAL_WIDTH,
        yPct: sigY / LOGICAL_HEIGHT,
        widthPct: sigW / LOGICAL_WIDTH,
        heightPct: sigH / LOGICAL_HEIGHT,
        overflows,
      };
    } catch (err) {
      layerErrors.push(
        `Signature failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  ctx.save();
  ctx.scale(renderScale, renderScale);
  drawLightingAndSpineShadows(ctx, documentConfig, {
    hasLtr: hasNonGlyphLtr || hasGlyphLines || !hasRtlLines,
    hasRtl: hasRtlLines,
  });
  ctx.restore();

  const postProcessed = documentConfig.scanEnabled
    ? applyScannedPostProcess(sheetCanvas, documentConfig, renderScale, pageSeed)
    : sheetCanvas;
  if (postProcessed !== sheetCanvas) {
    releaseCanvas(sheetCanvas);
  }

  const finalCanvas = downscaleCanvas(postProcessed, outputWidth, outputHeight);
  if (finalCanvas !== postProcessed) {
    releaseCanvas(postProcessed);
  }

  return {
    canvas: finalCanvas,
    missingGlyphChars: glyphCtx ? Array.from(glyphCtx.missingChars).sort() : [],
    overflowingFields,
    fieldBoxes,
    signatureBox,
    layerErrors,
  };
}
