import type { PenProfileId, PenProfileSpec } from '../types/handwriting';

/**
 * Physical pen rendering profiles calibrated to millimeter tip widths at 300 DPI A4.
 *
 * Logical coordinate reference: 1240 x 1754 px represents 210 x 297 mm (~5.90 px/mm).
 * At 300 DPI export (renderScale = 2.0 -> 2480 x 3508 px, 11.81 px/mm):
 *   - 0.35 mm fine ballpoint ≈ 2.06 logical px (~4.1 px at 300 DPI)
 *   - 0.50 mm standard ballpoint ≈ 2.95 logical px (~5.9 px at 300 DPI)
 *   - 0.70 mm gel pen ≈ 4.13 logical px (~8.3 px at 300 DPI)
 *
 * Stroke geometry (shape & width) is strictly separated from ink deposition
 * (intra-stroke flow, intersection accumulation, terminal lift, and paper interaction).
 */
export const PEN_PROFILES: Record<PenProfileId, PenProfileSpec> = {
  'fine-ballpoint': {
    id: 'fine-ballpoint',
    name: 'Fine Ballpoint',
    nominalWidthLabel: '0.3–0.38 mm',
    nominalWidthMm: 0.35,
    description:
      'Thin student notebook writing with natural letter-to-letter ballpoint ink variation and clean narrow connections.',
    defaultTool: 'ballpoint',
    latinWeight: 400,
    arabicWeight: 200,
    strokeReinforcementPx: 0, // Zero artificial stroke widening
    reinforcementAlpha: 0,
    boldOffsetPx: 0.24,
    boldPassAlpha: 0.5,
    headingOffsetPx: 0.16,
    headingPassAlpha: 0.34,
    underlineWidthPx: 1.05,
    bulletRadiusScale: 0.082,
    maxDisplacementPx: 0.28,
    letterVariationRange: 0.36,
    densityFluctuation: 0.095,
    accumulationStrength: 0.18,
    terminalVariationRange: 0.12,
    paperInteractionStrength: 0.045,
    coverageRadiusPx: 1.8,
  },
  'standard-ballpoint': {
    id: 'standard-ballpoint',
    name: 'Standard Ballpoint',
    nominalWidthLabel: '0.5 mm',
    nominalWidthMm: 0.5,
    description:
      'Ordinary everyday notebook ballpoint with correlated per-letter ink rhythm and gentle turn accumulation.',
    defaultTool: 'ballpoint',
    latinWeight: 400,
    arabicWeight: 300,
    strokeReinforcementPx: 0.19,
    reinforcementAlpha: 0.4,
    boldOffsetPx: 0.34,
    boldPassAlpha: 0.56,
    headingOffsetPx: 0.22,
    headingPassAlpha: 0.4,
    underlineWidthPx: 1.35,
    bulletRadiusScale: 0.095,
    maxDisplacementPx: 0.4,
    letterVariationRange: 0.34,
    densityFluctuation: 0.105,
    accumulationStrength: 0.2,
    terminalVariationRange: 0.13,
    paperInteractionStrength: 0.055,
    coverageRadiusPx: 2.2,
  },
  'gel-pen': {
    id: 'gel-pen',
    name: 'Gel Pen',
    nominalWidthLabel: '0.7 mm',
    nominalWidthMm: 0.7,
    description:
      'Slightly heavier, dark saturated liquid-gel strokes with steadier flow and restrained letter variation.',
    defaultTool: 'gel',
    latinWeight: 400,
    arabicWeight: 400,
    strokeReinforcementPx: 0.36,
    reinforcementAlpha: 0.56,
    boldOffsetPx: 0.44,
    boldPassAlpha: 0.62,
    headingOffsetPx: 0.28,
    headingPassAlpha: 0.46,
    underlineWidthPx: 1.65,
    bulletRadiusScale: 0.105,
    maxDisplacementPx: 0.24,
    letterVariationRange: 0.22,
    densityFluctuation: 0.065,
    accumulationStrength: 0.16,
    terminalVariationRange: 0.09,
    paperInteractionStrength: 0.035,
    coverageRadiusPx: 2.6,
  },
};

export const PEN_PROFILE_LIST: PenProfileSpec[] = [
  PEN_PROFILES['fine-ballpoint'],
  PEN_PROFILES['standard-ballpoint'],
  PEN_PROFILES['gel-pen'],
];

export function getPenProfile(id: PenProfileId): PenProfileSpec {
  return PEN_PROFILES[id] ?? PEN_PROFILES['fine-ballpoint'];
}
