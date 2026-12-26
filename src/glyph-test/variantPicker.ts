import type {
  EditableStroke,
  GlyphEntry,
  GlyphManifest,
  GlyphMetrics,
  GlyphStrokeEdit,
  MetricsOverrides,
  PlacedGlyphItem,
  StrokeEditsMap,
} from './types';

export const GLYPH_OVERRIDES_STORAGE_KEY = 'glyph_test_metrics_overrides_v1';
export const GLYPH_FALLBACKS_STORAGE_KEY = 'glyph_fallback_originals_v1';
export const GLYPH_REVERSED_STROKES_STORAGE_KEY = 'glyph_reversed_strokes_v1';
export const GLYPH_STROKE_EDITS_STORAGE_KEY = 'glyph_stroke_edits_v1';
export const DEFAULT_GLYPH_SPACE_PX = 44;

export function loadGlyphOverridesFromStorage(): MetricsOverrides {
  try {
    const raw = localStorage.getItem(GLYPH_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as MetricsOverrides) : {};
  } catch {
    return {};
  }
}

export function saveGlyphOverridesToStorage(overrides: MetricsOverrides): void {
  try {
    localStorage.setItem(GLYPH_OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadGlyphFallbacksFromStorage(): string[] {
  try {
    const raw = localStorage.getItem(GLYPH_FALLBACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function saveGlyphFallbacksToStorage(ids: string[]): void {
  try {
    localStorage.setItem(GLYPH_FALLBACKS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadReversedStrokesFromStorage(): Record<string, number[]> {
  try {
    const raw = localStorage.getItem(GLYPH_REVERSED_STROKES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveReversedStrokesToStorage(map: Record<string, number[]>): void {
  try {
    localStorage.setItem(GLYPH_REVERSED_STROKES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function sanitizeStrokeEdits(raw: unknown): StrokeEditsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: StrokeEditsMap = {};
  for (const [glyphId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const rawStrokes = (value as { strokes?: unknown }).strokes;
    if (!Array.isArray(rawStrokes)) continue;
    const cleaned: EditableStroke[] = [];
    for (let i = 0; i < rawStrokes.length; i++) {
      const s = rawStrokes[i];
      if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
      const obj = s as Record<string, unknown>;
      if (!Array.isArray(obj.pts)) continue;
      const pts: number[] = [];
      for (let j = 0; j < obj.pts.length; j++) {
        const v = obj.pts[j];
        if (typeof v === 'number' && Number.isFinite(v)) {
          pts.push(Math.round(v * 10) / 10);
        }
      }
      if (pts.length < 2 || pts.length % 2 !== 0) continue;
      const entry: EditableStroke = {
        id: typeof obj.id === 'string' && obj.id.length > 0 ? obj.id : `s${i}`,
        pts,
        closed: Boolean(obj.closed),
        freeStart: typeof obj.freeStart === 'boolean' ? obj.freeStart : true,
        freeEnd: typeof obj.freeEnd === 'boolean' ? obj.freeEnd : true,
      };
      if (obj.isDot === true) entry.isDot = true;
      if (typeof obj.dotScale === 'number' && Number.isFinite(obj.dotScale)) {
        entry.dotScale = Math.round(Math.max(0.4, Math.min(2.5, obj.dotScale)) * 100) / 100;
      }
      if (obj.deleted === true) entry.deleted = true;
      if (obj.reversed === true) entry.reversed = true;
      cleaned.push(entry);
    }
    if (cleaned.length > 0) {
      const edit: GlyphStrokeEdit = { strokes: cleaned };
      out[glyphId] = edit;
    }
  }
  return out;
}

export function loadStrokeEditsFromStorage(): StrokeEditsMap {
  try {
    const raw = localStorage.getItem(GLYPH_STROKE_EDITS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeStrokeEdits(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveStrokeEditsToStorage(map: StrokeEditsMap): void {
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(GLYPH_STROKE_EDITS_STORAGE_KEY);
    } else {
      localStorage.setItem(GLYPH_STROKE_EDITS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getEffectiveMetrics(
  glyph: GlyphEntry,
  overrides: MetricsOverrides,
): GlyphMetrics {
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

/**
 * Parses an imported metrics JSON file. Accepts either:
 * 1. A full exported manifest (`{ glyphs: [{ id, baselineY, leftOffset, rightOffset, advanceWidth }, ...] }`)
 * 2. A partial overrides map (`{ [glyphId]: { baselineY, leftOffset, rightOffset, advanceWidth } }`)
 * Returns overrides relative to the repo default manifest so unchanged glyphs stay clean.
 */
export function parseImportedGlyphMetrics(
  jsonText: string,
  defaultManifest: GlyphManifest,
): { overrides: MetricsOverrides; modifiedCount: number } {
  const parsed: unknown = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JSON must be an object containing glyph metrics.');
  }

  const byId = new Map(defaultManifest.glyphs.map((g) => [g.id, g]));
  const nextOverrides: MetricsOverrides = {};

  const isFiniteNum = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v);

  const applyEntry = (id: string, raw: Record<string, unknown>) => {
    const base = byId.get(id);
    if (!base) return;
    const candidate: GlyphMetrics = {
      baselineY: isFiniteNum(raw.baselineY) ? Math.round(raw.baselineY) : base.baselineY,
      leftOffset: isFiniteNum(raw.leftOffset) ? Math.round(raw.leftOffset) : base.leftOffset,
      rightOffset: isFiniteNum(raw.rightOffset) ? Math.round(raw.rightOffset) : base.rightOffset,
      advanceWidth: isFiniteNum(raw.advanceWidth)
        ? Math.max(4, Math.round(raw.advanceWidth))
        : base.advanceWidth,
    };
    if (
      candidate.baselineY !== base.baselineY ||
      candidate.leftOffset !== base.leftOffset ||
      candidate.rightOffset !== base.rightOffset ||
      candidate.advanceWidth !== base.advanceWidth
    ) {
      nextOverrides[id] = candidate;
    }
  };

  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj.glyphs)) {
    for (const item of obj.glyphs) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        applyEntry((item as Record<string, unknown>).id as string, item as Record<string, unknown>);
      }
    }
  } else {
    let matchedAny = false;
    for (const [id, value] of Object.entries(obj)) {
      if (byId.has(id) && value && typeof value === 'object' && !Array.isArray(value)) {
        matchedAny = true;
        applyEntry(id, value as Record<string, unknown>);
      }
    }
    if (!matchedAny) {
      throw new Error('No matching glyph IDs found in this JSON file.');
    }
  }

  return { overrides: nextOverrides, modifiedCount: Object.keys(nextOverrides).length };
}

export function createGlyphRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EXCLUDED_FROM_SEQUENCE = new Set(['Q_dup', '`2']);
const EXCLUDED_GLYPH_IDS = new Set(['v4_u0057']);

export function buildVariantMap(manifest: GlyphManifest): Map<string, GlyphEntry[]> {
  const map = new Map<string, GlyphEntry[]>();
  for (const g of manifest.glyphs) {
    if (EXCLUDED_FROM_SEQUENCE.has(g.char) || EXCLUDED_GLYPH_IDS.has(g.id)) continue;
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
 * Picks a glyph variant for a single character while strictly guaranteeing the same variant
 * is never chosen twice in a row for that character.
 */
export function pickNonRepeatingVariant(
  ch: string,
  variantMap: Map<string, GlyphEntry[]>,
  lastVariantByChar: Map<string, number>,
  rng: () => number,
): GlyphEntry | null {
  const candidates = variantMap.get(ch);
  if (!candidates || candidates.length === 0) return null;
  const prevVariant = lastVariantByChar.get(ch);
  const allowed =
    candidates.length > 1 && prevVariant !== undefined
      ? candidates.filter((g) => g.variant !== prevVariant)
      : candidates;
  const pick = allowed[Math.floor(rng() * allowed.length)] ?? candidates[0];
  lastVariantByChar.set(ch, pick.variant);
  return pick;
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
  const rng = createGlyphRng(seed);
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

    const pick = pickNonRepeatingVariant(ch, variantMap, lastVariantByChar, rng);
    if (!pick) {
      const adv = manifest.commonCapHeightPx * 0.45 * displayScale;
      items.push({ kind: 'missing', char: ch, x: cursorX, advance: adv });
      cursorX += adv;
      continue;
    }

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

export function formatMissingCharLabel(ch: string): string {
  const cp = ch.codePointAt(0);
  const hex = cp !== undefined ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : '';
  return `${ch} (${hex})`;
}
