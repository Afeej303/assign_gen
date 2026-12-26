export type BlockType =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bullet'
  | 'paragraph'
  | 'blank';

export type TextDirection = 'ltr' | 'rtl';

export type WritingTool = 'ballpoint' | 'pencil' | 'gel' | 'marker';

/**
 * Physical pen tip profiles calibrated to real millimeter tip widths at 300 DPI A4.
 */
export type PenProfileId = 'fine-ballpoint' | 'standard-ballpoint' | 'gel-pen';

export type FontWeightPreference = 'auto' | 200 | 300 | 400 | 500 | 600;

export type InputMode = 'markdown' | 'rich-paste' | 'docx';

export type InspectorTab = 'content' | 'style' | 'page' | 'lines' | 'facing-sheet' | 'glyphs';

export interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface DocumentLine {
  index: number;
  blockType: BlockType;
  direction: TextDirection;
  inlineFontScale?: number;
  runs: TextRun[];
  plainText: string;
  rawLine: string;
}

export type SpacingBlockType = 'h1' | 'h2' | 'h3' | 'paragraph' | 'bullet';
export type ParagraphAlignment = 'left' | 'center' | 'right' | 'justify';
export type UnderlineOverride = 'on' | 'off';

export interface SpacingOverrides {
  letterGap?: number; // target horizontal ink gap in "o"-width units (0.04 - 0.40)
  letterGapVariation?: number; // 0 - 0.80 fractional variation per letter gap
  wordGapRatio?: number; // target word gap in "o"-width units (0.30 - 1.50)
  wordGapVariation?: number; // 0 - 0.80 fractional variation per word gap
  // Paragraph controls (Lines tab only; priority: line > block type > default)
  alignment?: ParagraphAlignment;
  indentLeft?: number; // 0 - 200 logical px
  indentRight?: number; // 0 - 200 logical px
  indentFirstLine?: number; // -60 - 160 logical px
  spaceBeforeRows?: number; // whole ruled rows (integer 0 - 6)
  spaceAfterRows?: number; // whole ruled rows (integer 0 - 6)
  fontSizeMultiplier?: number; // 0.5 - 3.0
  inkColor?: string; // hex color override
  underlineOverride?: UnderlineOverride; // 'on' | 'off' (unset = inherit)
  alignmentVariation?: number; // 0 - 12 logical px seeded horizontal offset (0 = off)
}

export type BlockSpacingOverrides = Partial<Record<SpacingBlockType, SpacingOverrides>>;

export interface LineOverride extends SpacingOverrides {
  lineSpacingMultiplier?: number; // 0.5 - 4.0
  messiness?: number; // 0 - 1
  pressureVariation?: number; // 0 - 3.0 (0% - 300%)
  direction?: 'auto' | TextDirection;
}

export interface FontOption {
  name: string;
  family: string;
  script: 'english' | 'arabic';
  sample: string;
  scaleAdjustment?: number;
  companionFamily?: string;
  companionScale?: number;
  /** Available CSS weights for this font family so weight selection never triggers heavy faux-bold */
  supportedWeights?: number[];
  /** Indicates whether the native glyph skeleton is monoline fine-tip vs medium/brush */
  strokeClass: 'monoline-fine' | 'monoline-medium' | 'expressive';
  vibe: string;
}

export interface CustomFontRecord {
  name: string;
  family: string;
  fileName: string;
}

export interface PenProfileSpec {
  id: PenProfileId;
  name: string;
  nominalWidthLabel: string;
  nominalWidthMm: number;
  description: string;
  /** Recommended underlying tool physics */
  defaultTool: WritingTool;
  /** Target font weight for Latin scripts (when font supports multiple weights) */
  latinWeight: number;
  /** Target font weight for Arabic scripts (e.g. 300 Light for Playpen Sans Arabic) */
  arabicWeight: number;
  /** Subtle physical stroke reinforcement in logical px (0 for fine-tip 0.3mm!) */
  strokeReinforcementPx: number;
  /** Alpha of subtle reinforcement pass when strokeReinforcementPx > 0 */
  reinforcementAlpha: number;
  /** Restrained emphasis pass offset for explicit **bold** runs (logical px) */
  boldOffsetPx: number;
  /** Restrained emphasis alpha for explicit **bold** runs */
  boldPassAlpha: number;
  /** Gentle emphasis offset for H1/H2 titles only (keeps same fine pen, no brush jump) */
  headingOffsetPx: number;
  /** Heading emphasis pass alpha */
  headingPassAlpha: number;
  /** Underline stroke width in logical px (calibrated to tip mm at 150/300 DPI) */
  underlineWidthPx: number;
  /** Bullet dot diameter scale relative to fontSize */
  bulletRadiusScale: number;
  /** Maximum displacement radius in logical px when edgeRoughness = 1 */
  maxDisplacementPx: number;
  /** Primary correlated letter-to-letter ink density variation amplitude */
  letterVariationRange: number;
  /** Secondary subtle correlated intra-stroke ink density fluctuation range */
  densityFluctuation: number;
  /** Geometry-aware intersection / slow-turn ink accumulation strength */
  accumulationStrength: number;
  /** Stroke beginning/ending terminal contact & pen-lift variation amplitude */
  terminalVariationRange: number;
  /** Subtle paper-cellulose ink transfer modulation strength */
  paperInteractionStrength: number;
  /** Logical radius (px) for stroke coverage neighborhood analysis (calibrated to tip width) */
  coverageRadiusPx: number;
}

export interface HandwritingConfig {
  // Typography
  englishFont: string;
  arabicFont: string;
  customEnglishFont: CustomFontRecord | null;
  customArabicFont: CustomFontRecord | null;

  // Separated Pen Profile, Font Weight, Tool & Ink Density
  penProfile: PenProfileId;
  fontWeight: FontWeightPreference;
  inkDensity: number; // 0.65 - 1.0 (darkness/saturation independent of stroke width)
  tool: WritingTool;
  inkColor: string;

  // Procedural Perturbation & Ink Density Variation
  messiness: number; // 0 - 1
  letterInkVariation: number; // 0 - 1 (primary correlated glyph-to-glyph ink density variation)
  pressureVariation: number; // 0 - 3.0 (0% - 300% continuous baseline pressure drift & per-glyph variance)
  inkFlowVariation: number; // 0 - 1 (secondary subtle intra-stroke density modulation)
  inkAccumulation: number; // 0 - 1 (subtle intersection & slow-turn darkening)
  terminalVariation: number; // 0 - 1 (natural pen-down / pen-lift endings)
  edgeRoughness: number; // 0 - 1 (restrained micro-irregularity)
  edgeWear: number; // 0 - 1 (subtle uneven 3x-resolution edge erosion before downscaling; 0 = off)
  underlineWobble: number; // 0 - 1 (continuous hand-drawn underline wobble & tilt)
  underlineOffset: number; // 0.12 - 0.50 (distance below baseline as fraction of fontSize)
  underlineRuler: boolean; // true = crisp straight ruler-drawn underline
  glyphVariantMixing: boolean;
  latinGlyphWarp: boolean; // Prototype Option 2: smooth per-glyph warp on non-cursive Latin only
  latinInkTexture: boolean; // Optional ballpoint grain & darkness variation inside Latin strokes
  myHandwritingStrokeWidth: number; // 2.5 - 14.0 px normalized sheet-1 stroke width for My Handwriting centerline redraw
  myHandwritingStrokeToORatio: number; // stroke width divided by mean normalized "o" height (default 0.115 -> ~7.0 px)
  myHandwritingSmoothing: number; // 0 - 1 corner-preserving pixel-kink smoothing
  myHandwritingPressureStrength: number; // 0 - 3.0 (0% - 300% rule-based downstroke / start-pool / turn-pool / taper strength)
  myHandwritingTaperStrength: number; // 0 - 1 free-end taper strength (0% = none; tip never below 40% width)
  myHandwritingTaperLengthPct: number; // 0.04 - 0.35 taper length as % of each stroke (capped in px)
  myHandwritingInkSpacing: boolean; // true = row-by-row ink-distance spacing; false = old metrics spacing
  myHandwritingLetterGap: number; // target horizontal ink gap between neighbouring glyphs, in "o"-width units
  myHandwritingLetterGapVariation: number; // 0 - 0.8 seeded random variation per letter gap
  myHandwritingWordGapRatio: number; // word gap in "o"-width units (clearly larger than letter gap)
  myHandwritingWordGapBase: number; // 16 - 96 normalized glyph px base space width (used by old metrics spacing)
  myHandwritingWordGapVariation: number; // 0 - 0.8 fractional seeded random variation per word gap
  myHandwritingLineSlope: number; // 0 - 1 subtle per-line seeded baseline slope (0 = off)
  myHandwritingLineWave: number; // 0 - 1 gentle slow per-line seeded baseline wave (0 = off)
  randomSeed: number;

  // Global Spacing & Margins
  baseFontSize: number; // px at logical scale (20 - 60)
  baseLineSpacing: number; // px (30 - 96)
  normalLineSpacing: number; // multiplier (0.6 - 2.4)
  headingLineSpacing: number; // multiplier (0.8 - 2.8)
  blankLineSpacing: number; // multiplier (0.3 - 2.5)
  marginTop: number; // px (40 - 200)
  marginBottom: number; // px (40 - 200)
  marginX: number; // px (48 - 200)

  // Physical Paper & Ruling
  paperColor: string;
  paperGrain: number; // 0 - 1
  spineLighting: number; // 0 - 1
  bleedThrough: number; // 0 - 1
  showRuledLines: boolean;
  showMarginLine: boolean;
  ruleLineColor: string;
  marginLineColor: string;

  // Scanned Document Effects & Export
  scanEnabled: boolean;
  scanNoise: number; // 0 - 1
  scanLighting: number; // 0 - 1 uneven directional lighting across final page
  scanColorShift: number; // 0 - 1 subtle warm/cool scanner color cast shift
  scanVignette: number; // 0 - 1
  scanContrast: number; // 0 - 1
  scanBrightness: number; // -0.30 to +0.50 (default -0.06), range-preserving whole-page brightness
  scanRotation: number; // 0 - 2.5 degrees max
  scanBlur: number; // 0 - 0.5 px subtle optical softness (0 = razor crisp)
  pdfJpegQuality: number; // 0.72 - 0.92 (used only when scanEnabled = true)
}

export interface StylePreset {
  id: string;
  name: string;
  subtitle: string;
  patch: Partial<HandwritingConfig>;
}

export interface RenderedPageMeta {
  pageNumber: number;
  lineIndices: number[];
  hasRtl: boolean;
  hasLtr: boolean;
}
