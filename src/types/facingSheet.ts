export interface FacingSheetField {
  id: string;
  label: string;
  value: string;
  /** X coordinate as fraction of A4 page width (0..1) */
  xPct: number;
  /** Baseline Y coordinate as fraction of A4 page height (0..1) */
  yPct: number;
  /** Optional per-field font size override in logical px (uses style.fontSize when omitted) */
  fontSize?: number;
}

export interface FacingSheetStyle {
  fontSize: number; // default font size in logical px (16 - 56)
  strokeWidth: number; // normalized sheet-1 stroke width (2.5 - 14)
  inkColor: string; // hex color
  letterGapVariation: number; // 0 - 0.8
  wordGapVariation: number; // 0 - 0.8
  baselineJitter: number; // 0 - 6 logical px subtle per-word/char baseline offset
  seed: number;
}

export interface FacingSheetSignatureState {
  /** Center X fraction of A4 width (0..1) */
  xPct: number;
  /** Center Y fraction of A4 height (0..1) */
  yPct: number;
  /** Width fraction of A4 width (0.04..0.6) */
  widthPct: number;
  /** Luminance cutoff (0..1) for removing white/light background */
  whiteThreshold: number;
}

export interface FacingSheetTemplate {
  id: string;
  name: string;
  createdAt: number;
  fields: Array<{
    id: string;
    label: string;
    xPct: number;
    yPct: number;
    fontSize?: number;
  }>;
  signature: FacingSheetSignatureState;
}

export interface FacingSheetConfig {
  enabled: boolean;
  sheetFileName: string;
  sheetIsPdf: boolean;
  fields: FacingSheetField[];
  style: FacingSheetStyle;
  signature: FacingSheetSignatureState;
}

export const DEFAULT_FACING_SHEET_FIELDS: FacingSheetField[] = [];

export const DEFAULT_FACING_SHEET_CONFIG: FacingSheetConfig = {
  enabled: false,
  sheetFileName: '',
  sheetIsPdf: false,
  fields: DEFAULT_FACING_SHEET_FIELDS,
  style: {
    fontSize: 28,
    strokeWidth: 4.5,
    inkColor: '#1F3A73',
    letterGapVariation: 0.18,
    wordGapVariation: 0.2,
    baselineJitter: 1.2,
    seed: 101,
  },
  signature: {
    xPct: 0.68,
    yPct: 0.455,
    widthPct: 0.18,
    whiteThreshold: 0.84,
  },
};
