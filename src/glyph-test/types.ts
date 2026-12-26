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

export type MetricsOverrides = Record<string, Partial<GlyphMetrics>>;

export interface LoadedGlyphData {
  manifest: GlyphManifest;
  overrides: MetricsOverrides;
  images: Map<string, HTMLImageElement>;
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
