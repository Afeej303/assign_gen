import type {
  BlockSpacingOverrides,
  BlockType,
  HandwritingConfig,
  LineOverride,
  SpacingBlockType,
  SpacingOverrides,
} from '../types/handwriting';

export const SPACING_BLOCK_TYPES: SpacingBlockType[] = [
  'h1',
  'h2',
  'h3',
  'paragraph',
  'bullet',
];

export const SPACING_BLOCK_LABELS: Record<SpacingBlockType, string> = {
  h1: 'Title (H1)',
  h2: 'H2',
  h3: 'H3',
  paragraph: 'Paragraph',
  bullet: 'Bullet',
};

export type SpacingKey = keyof SpacingValues;
export type SpacingSource = 'line' | 'block' | 'global';

export interface SpacingValues {
  letterGap: number;
  letterGapVariation: number;
  wordGapRatio: number;
  wordGapVariation: number;
}

export interface ResolvedSpacingField {
  value: number;
  source: SpacingSource;
  /** Parent level that would apply if this level's override is reset. */
  parentSource: 'block' | 'global';
}

export interface ResolvedSpacing {
  letterGap: ResolvedSpacingField;
  letterGapVariation: ResolvedSpacingField;
  wordGapRatio: ResolvedSpacingField;
  wordGapVariation: ResolvedSpacingField;
  hasAnyOverride: boolean;
}

const STORAGE_KEY = 'block_spacing_overrides_v1';

export function normalizeSpacingBlockType(blockType: BlockType): SpacingBlockType | null {
  if (
    blockType === 'h1' ||
    blockType === 'h2' ||
    blockType === 'h3' ||
    blockType === 'paragraph' ||
    blockType === 'bullet'
  ) {
    return blockType;
  }
  return null;
}

export function resolveGlobalSpacing(config: HandwritingConfig): SpacingValues {
  return {
    letterGap: config.myHandwritingLetterGap ?? 0.15,
    letterGapVariation: config.myHandwritingLetterGapVariation ?? 0.2,
    wordGapRatio: config.myHandwritingWordGapRatio ?? 0.65,
    wordGapVariation: config.myHandwritingWordGapVariation ?? 0.22,
  };
}

function resolveField(
  key: SpacingKey,
  globalVal: number,
  blockOv: SpacingOverrides | undefined,
  lineOv: LineOverride | undefined
): ResolvedSpacingField {
  const hasBlock = blockOv?.[key] !== undefined;
  const parentSource: 'block' | 'global' = hasBlock ? 'block' : 'global';

  if (lineOv?.[key] !== undefined) {
    return {
      value: lineOv[key] as number,
      source: 'line',
      parentSource,
    };
  }
  if (hasBlock) {
    return {
      value: blockOv![key] as number,
      source: 'block',
      parentSource: 'global',
    };
  }
  return {
    value: globalVal,
    source: 'global',
    parentSource: 'global',
  };
}

/**
 * Resolves effective spacing values with strict priority:
 *   line override > block-type override > global Style tab default.
 */
export function resolveSpacing(
  config: HandwritingConfig,
  blockSpacingOverrides: BlockSpacingOverrides | undefined,
  blockType: BlockType,
  lineOverride: LineOverride | undefined
): ResolvedSpacing {
  const global = resolveGlobalSpacing(config);
  const normalizedBlock = normalizeSpacingBlockType(blockType);
  const blockOv = normalizedBlock ? blockSpacingOverrides?.[normalizedBlock] : undefined;

  const letterGap = resolveField('letterGap', global.letterGap, blockOv, lineOverride);
  const letterGapVariation = resolveField(
    'letterGapVariation',
    global.letterGapVariation,
    blockOv,
    lineOverride
  );
  const wordGapRatio = resolveField('wordGapRatio', global.wordGapRatio, blockOv, lineOverride);
  const wordGapVariation = resolveField(
    'wordGapVariation',
    global.wordGapVariation,
    blockOv,
    lineOverride
  );

  return {
    letterGap,
    letterGapVariation,
    wordGapRatio,
    wordGapVariation,
    hasAnyOverride:
      letterGap.source !== 'global' ||
      letterGapVariation.source !== 'global' ||
      wordGapRatio.source !== 'global' ||
      wordGapVariation.source !== 'global',
  };
}

export type ParagraphKey =
  | 'alignment'
  | 'indentLeft'
  | 'indentRight'
  | 'indentFirstLine'
  | 'spaceBeforeRows'
  | 'spaceAfterRows'
  | 'fontSizeMultiplier'
  | 'inkColor'
  | 'underlineOverride'
  | 'alignmentVariation';

export interface ResolvedParagraphField<T> {
  value: T;
  source: SpacingSource;
  parentSource: 'block' | 'global';
}

export interface ResolvedParagraph {
  alignment: ResolvedParagraphField<'left' | 'center' | 'right' | 'justify'>;
  indentLeft: ResolvedParagraphField<number>;
  indentRight: ResolvedParagraphField<number>;
  indentFirstLine: ResolvedParagraphField<number>;
  spaceBeforeRows: ResolvedParagraphField<number>;
  spaceAfterRows: ResolvedParagraphField<number>;
  fontSizeMultiplier: ResolvedParagraphField<number>;
  inkColor: ResolvedParagraphField<string>;
  underlineOverride: ResolvedParagraphField<'on' | 'off' | null>;
  alignmentVariation: ResolvedParagraphField<number>;
  hasAnyOverride: boolean;
}

function resolveGenericField<T>(
  blockVal: T | undefined,
  lineVal: T | undefined,
  defaultVal: T
): ResolvedParagraphField<T> {
  const hasBlock = blockVal !== undefined;
  const parentSource: 'block' | 'global' = hasBlock ? 'block' : 'global';
  if (lineVal !== undefined) {
    return { value: lineVal, source: 'line', parentSource };
  }
  if (hasBlock) {
    return { value: blockVal as T, source: 'block', parentSource: 'global' };
  }
  return { value: defaultVal, source: 'global', parentSource: 'global' };
}

/**
 * Resolves effective paragraph controls with strict priority:
 *   line override > block-type override > default (Arabic defaults to right alignment).
 */
export function resolveParagraph(
  config: HandwritingConfig,
  blockOverrides: BlockSpacingOverrides | undefined,
  blockType: BlockType,
  direction: 'ltr' | 'rtl',
  lineOverride: LineOverride | undefined
): ResolvedParagraph {
  const normalizedBlock = normalizeSpacingBlockType(blockType);
  const blockOv = normalizedBlock ? blockOverrides?.[normalizedBlock] : undefined;
  const defaultAlignment: 'left' | 'right' = direction === 'rtl' ? 'right' : 'left';

  const alignment = resolveGenericField(
    blockOv?.alignment,
    lineOverride?.alignment,
    defaultAlignment
  );
  const indentLeft = resolveGenericField(
    blockOv?.indentLeft,
    lineOverride?.indentLeft,
    0
  );
  const indentRight = resolveGenericField(
    blockOv?.indentRight,
    lineOverride?.indentRight,
    0
  );
  const indentFirstLine = resolveGenericField(
    blockOv?.indentFirstLine,
    lineOverride?.indentFirstLine,
    0
  );
  const spaceBeforeRows = resolveGenericField(
    blockOv?.spaceBeforeRows,
    lineOverride?.spaceBeforeRows,
    0
  );
  const spaceAfterRows = resolveGenericField(
    blockOv?.spaceAfterRows,
    lineOverride?.spaceAfterRows,
    0
  );
  const fontSizeMultiplier = resolveGenericField(
    blockOv?.fontSizeMultiplier,
    lineOverride?.fontSizeMultiplier,
    1
  );
  const inkColor = resolveGenericField(
    blockOv?.inkColor,
    lineOverride?.inkColor,
    config.inkColor
  );
  const underlineOverride = resolveGenericField<'on' | 'off' | null>(
    blockOv?.underlineOverride,
    lineOverride?.underlineOverride,
    null
  );
  const alignmentVariation = resolveGenericField(
    blockOv?.alignmentVariation,
    lineOverride?.alignmentVariation,
    0
  );

  const hasAnyOverride =
    alignment.source !== 'global' ||
    indentLeft.source !== 'global' ||
    indentRight.source !== 'global' ||
    indentFirstLine.source !== 'global' ||
    spaceBeforeRows.source !== 'global' ||
    spaceAfterRows.source !== 'global' ||
    fontSizeMultiplier.source !== 'global' ||
    inkColor.source !== 'global' ||
    underlineOverride.source !== 'global' ||
    alignmentVariation.source !== 'global';

  return {
    alignment,
    indentLeft,
    indentRight,
    indentFirstLine,
    spaceBeforeRows,
    spaceAfterRows,
    fontSizeMultiplier,
    inkColor,
    underlineOverride,
    alignmentVariation,
    hasAnyOverride,
  };
}

export function hasAnyParagraphKey(ov: SpacingOverrides | LineOverride | undefined): boolean {
  if (!ov) return false;
  return (
    ov.alignment !== undefined ||
    ov.indentLeft !== undefined ||
    ov.indentRight !== undefined ||
    ov.indentFirstLine !== undefined ||
    ov.spaceBeforeRows !== undefined ||
    ov.spaceAfterRows !== undefined ||
    (ov.fontSizeMultiplier !== undefined && ov.fontSizeMultiplier !== 1) ||
    ov.inkColor !== undefined ||
    ov.underlineOverride !== undefined ||
    ov.alignmentVariation !== undefined
  );
}

export function hasAnySpacingKey(ov: SpacingOverrides | LineOverride | undefined): boolean {
  if (!ov) return false;
  return (
    ov.letterGap !== undefined ||
    ov.letterGapVariation !== undefined ||
    ov.wordGapRatio !== undefined ||
    ov.wordGapVariation !== undefined
  );
}

export function hasAnyBlockOverrideKey(ov: SpacingOverrides | undefined): boolean {
  return hasAnySpacingKey(ov) || hasAnyParagraphKey(ov);
}

/** Strips undefined keys so unset/inherited values are never stored as copies. */
export function cleanSpacingOverrides(ov: SpacingOverrides): SpacingOverrides | undefined {
  const out: SpacingOverrides = {};
  if (ov.letterGap !== undefined && Number.isFinite(ov.letterGap)) {
    out.letterGap = ov.letterGap;
  }
  if (ov.letterGapVariation !== undefined && Number.isFinite(ov.letterGapVariation)) {
    out.letterGapVariation = ov.letterGapVariation;
  }
  if (ov.wordGapRatio !== undefined && Number.isFinite(ov.wordGapRatio)) {
    out.wordGapRatio = ov.wordGapRatio;
  }
  if (ov.wordGapVariation !== undefined && Number.isFinite(ov.wordGapVariation)) {
    out.wordGapVariation = ov.wordGapVariation;
  }
  if (ov.alignment !== undefined) {
    out.alignment = ov.alignment;
  }
  if (ov.indentLeft !== undefined && Number.isFinite(ov.indentLeft)) {
    out.indentLeft = ov.indentLeft;
  }
  if (ov.indentRight !== undefined && Number.isFinite(ov.indentRight)) {
    out.indentRight = ov.indentRight;
  }
  if (ov.indentFirstLine !== undefined && Number.isFinite(ov.indentFirstLine)) {
    out.indentFirstLine = ov.indentFirstLine;
  }
  if (ov.spaceBeforeRows !== undefined && Number.isFinite(ov.spaceBeforeRows)) {
    out.spaceBeforeRows = Math.max(0, Math.round(ov.spaceBeforeRows));
  }
  if (ov.spaceAfterRows !== undefined && Number.isFinite(ov.spaceAfterRows)) {
    out.spaceAfterRows = Math.max(0, Math.round(ov.spaceAfterRows));
  }
  if (ov.fontSizeMultiplier !== undefined && Number.isFinite(ov.fontSizeMultiplier)) {
    out.fontSizeMultiplier = ov.fontSizeMultiplier;
  }
  if (ov.inkColor !== undefined && typeof ov.inkColor === 'string' && ov.inkColor.length > 0) {
    out.inkColor = ov.inkColor;
  }
  if (ov.underlineOverride === 'on' || ov.underlineOverride === 'off') {
    out.underlineOverride = ov.underlineOverride;
  }
  if (ov.alignmentVariation !== undefined && Number.isFinite(ov.alignmentVariation)) {
    out.alignmentVariation = ov.alignmentVariation;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Deterministic 32-bit integer hash combining seed, line index, word index, and salt. */
export function hashLineWordSeed(
  randomSeed: number,
  lineIndex: number,
  wordIndex: number,
  salt: number
): number {
  let h =
    (Math.imul(randomSeed | 0, 7919) ^
      Math.imul((lineIndex + 1) | 0, 100003) ^
      Math.imul((wordIndex + 1) | 0, 9973) ^
      Math.imul(salt | 0, 31337)) |
    0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) | 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) | 0;
  return (h ^ (h >>> 15)) >>> 0;
}

/** Deterministic signed value in [-1, 1] for a specific line, word, and sub-index. */
export function deterministicSignedUnit(
  randomSeed: number,
  lineIndex: number,
  wordIndex: number,
  subIndex: number,
  salt: number
): number {
  const h = hashLineWordSeed(randomSeed, lineIndex, wordIndex, salt + subIndex * 313);
  return (h / 4294967295) * 2 - 1;
}

export function loadBlockSpacingFromStorage(): BlockSpacingOverrides {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: BlockSpacingOverrides = {};
    for (const bt of SPACING_BLOCK_TYPES) {
      const entry = (parsed as Record<string, unknown>)[bt];
      if (!entry || typeof entry !== 'object') continue;
      const cleaned = cleanSpacingOverrides(entry as SpacingOverrides);
      if (cleaned) out[bt] = cleaned;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveBlockSpacingToStorage(overrides: BlockSpacingOverrides): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // ignore quota / private mode errors
  }
}
