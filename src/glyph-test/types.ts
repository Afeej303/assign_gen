export type GlyphCategory = 'upper' | 'lower' | 'digit' | 'punct' | 'sym';

export interface SheetInfo {
  variant: number;
  sourceFile: string;
  width: number;
  height: number;
  capHeightPx: number;
  commonScaleFactor: number;
}

export interface GlyphMetrics {
  baselineY: number;
  leftOffset: number;
  rightOffset: number;
  advanceWidth: number;
}

export interface GlyphEntry extends GlyphMetrics {
  id: string;
  sheetId: string;
  variant: number;
  char: string;
  category: GlyphCategory;
  file: string;
  width: number;
  height: number;
  inkWidth: number;
  inkHeight: number;
  flags: string[];
}

export interface GlyphManifest {
  version: number;
  commonCapHeightPx: number;
  sheets: Record<string, SheetInfo>;
  glyphs: GlyphEntry[];
  notes: string[];
}

export interface SerializedStroke {
  /** Flat interleaved [x0, y0, x1, y1, ...] rounded to 0.1 source px */
  pts: number[];
  closed: boolean;
  freeStart: boolean;
  freeEnd: boolean;
  /** True for collapsed round dots (periods, i/j dots, colons, etc.) */
  isDot?: boolean;
  /** Optional relative radius multiplier for dots/short ticks (default 1.0) */
  dotScale?: number;
}

export interface PrecomputedGlyphCenterline {
  width: number;
  height: number;
  origWidthPx: number;
  origParts: number;
  origHoles: number;
  prunedSpurs: number;
  strokes: SerializedStroke[];
}

export interface CenterlineManifest {
  version: number;
  generatedFor: number;
  glyphs: Record<string, PrecomputedGlyphCenterline>;
}

export type MetricsOverrides = Record<string, Partial<GlyphMetrics>>;

/** Map of glyphId -> array of stroke indices whose drawing direction is reversed by user */
export type ReversedStrokesMap = Record<string, number[]>;

export interface LoadedGlyphData {
  manifest: GlyphManifest;
  overrides: MetricsOverrides;
  images: Map<string, HTMLImageElement>;
  centerlines?: Map<string, PrecomputedGlyphCenterline>;
  fallbackIds?: Set<string>;
  reversedStrokes?: ReversedStrokesMap;
  ready: boolean;
}

export interface PlacedGlyphItem {
  kind: 'glyph' | 'space' | 'missing';
  char: string;
  glyph?: GlyphEntry;
  sheet?: SheetInfo;
  metrics?: GlyphMetrics;
  x: number;
  advance: number;
}
