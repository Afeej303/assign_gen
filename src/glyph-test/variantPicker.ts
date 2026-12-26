import type { GlyphEntry, GlyphManifest, GlyphMetrics, MetricsOverrides, PlacedGlyphItem } from './types';

export function getEffectiveMetrics(glyph: GlyphEntry, overrides: MetricsOverrides): GlyphMetrics {
  const ov = overrides[glyph.id];
  return {
    baselineY: ov?.baselineY ?? glyph.baselineY,
    leftOffset: ov?.leftOffset ?? glyph.leftOffset,
    rightOffset: ov?.rightOffset ?? glyph.rightOffset,
    advanceWidth: ov?.advanceWidth ?? glyph.advanceWidth,
  };
}

export function isGlyphModified(glyph: GlyphEntry, overrides: MetricsOverrides): boolean {
  const ov = overrides[glyph.id];
  if (!ov) return false;
  return (
    (ov.baselineY !== undefined && ov.baselineY !== glyph.baselineY) ||
    (ov.leftOffset !== undefined && ov.leftOffset !== glyph.leftOffset) ||
    (ov.rightOffset !== undefined && ov.rightOffset !== glyph.rightOffset) ||
    (ov.advanceWidth !== undefined && ov.advanceWidth !== glyph.advanceWidth)
  );
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EXCLUDED_FROM_SEQUENCE = new Set(['Q_dup', '`2']);

export function buildVariantMap(manifest: GlyphManifest): Map<string, GlyphEntry[]> {
  const map = new Map<string, GlyphEntry[]>();
  for (const g of manifest.glyphs) {
    if (EXCLUDED_FROM_SEQUENCE.has(g.char)) continue;
    const list = map.get(g.char) ?? [];
    list.push(g);
    map.set(g.char, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.variant - b.variant);
  }
  return map;
}

/**
 * Places characters along a single baseline using one common scale factor per sheet
 * (`sheet.commonScaleFactor * displayScale`), never stretching glyphs to equal height.
 * Strictly guarantees the same variant is never picked twice in a row for a given character.
 */
export function layoutRuledLine(
  text: string,
  manifest: GlyphManifest,
  overrides: MetricsOverrides,
  displayScale: number,
  spaceWidthPx: number,
  seed: number,
): { items: PlacedGlyphItem[]; totalWidth: number } {
  const variantMap = buildVariantMap(manifest);
  const rng = createRng(seed);
  const lastVariantByChar = new Map<string, number>();
  const items: PlacedGlyphItem[] = [];
  let cursorX = 0;

  for (const ch of Array.from(text)) {
    if (ch === ' ' || ch === '\t') {
      const adv = (ch === '\t' ? spaceWidthPx * 2.5 : spaceWidthPx) * displayScale;
      items.push({ kind: 'space', char: ch, x: cursorX, advance: adv });
      cursorX += adv;
      continue;
    }

    const candidates = variantMap.get(ch);
    if (!candidates || candidates.length === 0) {
      const adv = manifest.commonCapHeightPx * 0.45 * displayScale;
      items.push({ kind: 'missing', char: ch, x: cursorX, advance: adv });
      cursorX += adv;
      continue;
    }

    const prevVariant = lastVariantByChar.get(ch);
    const allowed =
      candidates.length > 1 && prevVariant !== undefined
        ? candidates.filter((g) => g.variant !== prevVariant)
        : candidates;
    const pick = allowed[Math.floor(rng() * allowed.length)] ?? candidates[0];
    lastVariantByChar.set(ch, pick.variant);

    const sheet = manifest.sheets[pick.sheetId];
    const scale = (sheet?.commonScaleFactor ?? 1) * displayScale;
    const metrics = getEffectiveMetrics(pick, overrides);
    const step = (metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset) * scale;

    items.push({
      kind: 'glyph',
      char: ch,
      glyph: pick,
      sheet,
      metrics,
      x: cursorX,
      advance: Math.max(4, step),
    });
    cursorX += step;
  }

  return { items, totalWidth: cursorX };
}

export function getFlagLabel(flag: string): string {
  switch (flag) {
    case 'duplicate':
      return 'Duplicate';
    case 'duplicate-backtick':
      return 'Extra backtick';
    case 'cramped-strokes':
      return 'Cramped strokes';
    case 'wide-double-w':
      return 'Wide double-W';
    case 'check-tail':
      return 'Hooked tail';
    case 'tilted-like-backslash':
      return 'Tilted (like \\)';
    case 'clipped-edge':
      return 'Clipped edge';
    default:
      return flag;
  }
}

export const VARIANT_BADGE_CLASSES: Record<number, string> = {
  1: 'bg-blue-50 text-blue-700 border-blue-200',
  2: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  3: 'bg-violet-50 text-violet-700 border-violet-200',
  4: 'bg-amber-50 text-amber-800 border-amber-200',
};
