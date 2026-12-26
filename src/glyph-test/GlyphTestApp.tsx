import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, RotateCcw, Upload } from 'lucide-react';
import type {
  GlyphCategory,
  GlyphManifest,
  GlyphMetrics,
  GlyphStrokeEdit,
  MetricsOverrides,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
  StrokeEditsMap,
} from './types';
import {
  getEffectiveMetrics,
  getFlagLabel,
  isGlyphModified,
  parseImportedGlyphMetrics,
  sanitizeStrokeEdits,
  VARIANT_BADGE_CLASSES,
} from './variantPicker';
import { RuledWordPreview } from './RuledWordPreview';
import { GlyphEditorModal } from './GlyphEditorModal';
import { CenterlineContactSheet } from './CenterlineContactSheet';

interface GlyphTestAppProps {
  manifest: GlyphManifest | null;
  error: string | null;
  overrides: MetricsOverrides;
  imageCache: Map<string, HTMLImageElement>;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits: StrokeEditsMap;
  fallbackIds: Set<string>;
  strokeWidth: number;
  strokeToORatio: number;
  smoothing: number;
  pressureStrength: number;
  taperStrength: number;
  taperLengthPct: number;
  cacheVersion: number;
  onChangeOverrides: (next: MetricsOverrides) => void;
  onToggleFallback: (glyphId: string) => void;
  onSetFallbacks: (ids: string[]) => void;
  onToggleReverseStroke: (glyphId: string, strokeIndex: number) => void;
  onSetReversedStrokes: (map: ReversedStrokesMap) => void;
  onChangeStrokeEdit: (glyphId: string, next: GlyphStrokeEdit | null) => void;
  onSetStrokeEdits: (map: StrokeEditsMap) => void;
  onResetGlyphAll?: (glyphId: string) => void;
  onChangeStrokeWidth: (next: number, ratio: number) => void;
  onChangeSmoothing: (next: number) => void;
  onChangePressureStrength: (next: number) => void;
  onChangeTaperStrength: (next: number) => void;
  onChangeTaperLengthPct: (next: number) => void;
  onNotify?: (message: string) => void;
}

const CATEGORIES: Array<{ id: 'all' | GlyphCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'upper', label: 'A–Z' },
  { id: 'lower', label: 'a–z' },
  { id: 'digit', label: '0–9' },
  { id: 'punct', label: 'Punctuation' },
  { id: 'sym', label: 'Symbols' },
];

export function GlyphTestApp({
  manifest,
  error,
  overrides,
  imageCache,
  centerlines,
  reversedStrokes,
  strokeEdits,
  fallbackIds,
  strokeWidth,
  strokeToORatio,
  smoothing,
  pressureStrength,
  taperStrength,
  taperLengthPct,
  cacheVersion,
  onChangeOverrides,
  onToggleFallback,
  onSetFallbacks,
  onToggleReverseStroke,
  onSetReversedStrokes,
  onChangeStrokeEdit,
  onSetStrokeEdits,
  onResetGlyphAll,
  onChangeStrokeWidth,
  onChangeSmoothing,
  onChangePressureStrength,
  onChangeTaperStrength,
  onChangeTaperLengthPct,
  onNotify,
}: GlyphTestAppProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [variantFilter, setVariantFilter] = useState<'all' | number>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | GlyphCategory>('all');
  const [specialFilter, setSpecialFilter] = useState<'none' | 'flagged' | 'edited'>('none');
  const [trueRelativeScale, setTrueRelativeScale] = useState(true);
  const [copied, setCopied] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const modifiedCount = useMemo(() => {
    if (!manifest) return 0;
    return manifest.glyphs.filter(
      (g) => isGlyphModified(g, overrides) || Boolean(strokeEdits[g.id])
    ).length;
  }, [manifest, overrides, strokeEdits]);

  const flaggedGlyphs = useMemo(() => {
    if (!manifest) return [];
    return manifest.glyphs.filter((g) => g.flags.length > 0);
  }, [manifest]);

  const filteredGlyphs = useMemo(() => {
    if (!manifest) return [];
    return manifest.glyphs.filter((g) => {
      if (variantFilter !== 'all' && g.variant !== variantFilter) return false;
      if (categoryFilter !== 'all' && g.category !== categoryFilter) return false;
      if (specialFilter === 'flagged' && g.flags.length === 0) return false;
      if (specialFilter === 'edited' && !isGlyphModified(g, overrides) && !strokeEdits[g.id]) {
        return false;
      }
      return true;
    });
  }, [manifest, variantFilter, categoryFilter, specialFilter, overrides, strokeEdits]);

  const selectedGlyph = useMemo(() => {
    if (!manifest || !selectedId) return null;
    return manifest.glyphs.find((g) => g.id === selectedId) ?? null;
  }, [manifest, selectedId]);

  const handleUpdateGlyphMetrics = useCallback(
    (glyphId: string, next: GlyphMetrics) => {
      onChangeOverrides({ ...overrides, [glyphId]: next });
    },
    [overrides, onChangeOverrides],
  );

  const handleResetGlyph = useCallback(
    (glyphId: string) => {
      if (onResetGlyphAll) {
        onResetGlyphAll(glyphId);
      } else {
        const next = { ...overrides };
        delete next[glyphId];
        onChangeOverrides(next);
        onChangeStrokeEdit(glyphId, null);
      }
      onNotify?.('Reset glyph to default metrics and strokes');
    },
    [onResetGlyphAll, overrides, onChangeOverrides, onChangeStrokeEdit, onNotify],
  );

  const handleResetAll = useCallback(() => {
    onChangeOverrides({});
    onSetStrokeEdits({});
    onSetReversedStrokes({});
    onNotify?.('Reset all glyph metrics and stroke edits to repo defaults');
  }, [onChangeOverrides, onSetStrokeEdits, onSetReversedStrokes, onNotify]);

  const buildExportJson = useCallback(() => {
    if (!manifest) return '{}';
    const merged = {
      ...manifest,
      fallbackOriginalIds: Array.from(fallbackIds),
      reversedStrokes,
      strokeEdits,
      glyphs: manifest.glyphs.map((g) => ({
        ...g,
        ...getEffectiveMetrics(g, overrides),
      })),
    };
    return JSON.stringify(merged, null, 2);
  }, [manifest, overrides, fallbackIds, reversedStrokes, strokeEdits]);

  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildExportJson());
      setCopied(true);
      onNotify?.('Copied metrics JSON to clipboard');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify?.('Could not access clipboard');
    }
  }, [buildExportJson, onNotify]);

  const handleDownloadJson = useCallback(() => {
    const blob = new Blob([buildExportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'glyph-metrics.json';
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.('Exported glyph-metrics.json');
  }, [buildExportJson, onNotify]);

  const handleImportFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !manifest) return;
      try {
        const text = await file.text();
        const result = parseImportedGlyphMetrics(text, manifest);
        onChangeOverrides(result.overrides);
        let importedStrokeEditCount = 0;
        try {
          const parsed = JSON.parse(text) as {
            fallbackOriginalIds?: unknown;
            reversedStrokes?: unknown;
            strokeEdits?: unknown;
          };
          if (Array.isArray(parsed.fallbackOriginalIds)) {
            onSetFallbacks(
              parsed.fallbackOriginalIds.filter((id): id is string => typeof id === 'string')
            );
          }
          if (parsed.reversedStrokes && typeof parsed.reversedStrokes === 'object' && !Array.isArray(parsed.reversedStrokes)) {
            const cleaned: ReversedStrokesMap = {};
            for (const [k, v] of Object.entries(parsed.reversedStrokes as Record<string, unknown>)) {
              if (Array.isArray(v)) {
                cleaned[k] = v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0);
              }
            }
            onSetReversedStrokes(cleaned);
          }
          if (parsed.strokeEdits && typeof parsed.strokeEdits === 'object' && !Array.isArray(parsed.strokeEdits)) {
            const cleanedEdits = sanitizeStrokeEdits(parsed.strokeEdits);
            importedStrokeEditCount = Object.keys(cleanedEdits).length;
            onSetStrokeEdits(cleanedEdits);
          }
        } catch {
          // Ignore optional metadata errors
        }
        onNotify?.(
          `Imported metrics (${result.modifiedCount} glyph${
            result.modifiedCount === 1 ? '' : 's'
          }${importedStrokeEditCount > 0 ? `, ${importedStrokeEditCount} stroke edit${importedStrokeEditCount === 1 ? '' : 's'}` : ''})`,
        );
      } catch (err) {
        onNotify?.(
          `Import failed: ${err instanceof Error ? err.message : 'Invalid JSON file'}`,
        );
      }
    },
    [manifest, onChangeOverrides, onSetFallbacks, onSetReversedStrokes, onSetStrokeEdits, onNotify],
  );

  const stepSelection = useCallback(
    (delta: number) => {
      if (!selectedGlyph || filteredGlyphs.length === 0) return;
      const idx = filteredGlyphs.findIndex((g) => g.id === selectedGlyph.id);
      if (idx === -1) return;
      const nextIdx = (idx + delta + filteredGlyphs.length) % filteredGlyphs.length;
      setSelectedId(filteredGlyphs[nextIdx].id);
    },
    [selectedGlyph, filteredGlyphs],
  );

  if (error) {
    return (
      <div className="mx-auto max-w-2xl p-8">
        <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
          Failed to load glyph manifest: {error}
        </div>
      </div>
    );
  }

  if (!manifest) {
    return (
      <div className="flex h-full min-h-[280px] items-center justify-center text-sm text-slate-500">
        Loading extracted handwritten glyphs…
      </div>
    );
  }

  const sheetList = Object.entries(manifest.sheets).sort((a, b) => a[1].variant - b[1].variant);
  const gridBaseScale = 0.56;

  return (
    <div className="h-full overflow-y-auto bg-[#F4F5F7] text-slate-900 studio-scroll">
      {/* Sub-header toolbar */}
      <div className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900">
                Glyph Editor
              </h1>
              <p className="text-xs text-slate-500">
                Edits save automatically in your browser and update &ldquo;My Handwriting&rdquo; immediately
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <span className="rounded-md bg-slate-100 px-2 py-1 text-slate-700">
                {manifest.glyphs.length} PNGs
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-1 text-slate-700">
                4 variants
              </span>
              <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-800">
                {flaggedGlyphs.length} flagged
              </span>
              {modifiedCount > 0 && (
                <span className="rounded-md bg-blue-50 px-2 py-1 text-blue-700">
                  {modifiedCount} edited
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            {modifiedCount > 0 && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset edits
              </button>
            )}
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Import JSON
            </button>
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied JSON' : 'Copy JSON'}
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[1440px] space-y-6 px-5 py-6">
        {/* 1. Ruled-line "satisfaction" test */}
        <RuledWordPreview
          manifest={manifest}
          overrides={overrides}
          imageCache={imageCache}
          cacheVersion={cacheVersion}
          onSelectGlyph={(g) => setSelectedId(g.id)}
        />

        {/* 2. Pressure Comparison Showcase + Full 392-glyph Contact Sheet */}
        <CenterlineContactSheet
          manifest={manifest}
          imageCache={imageCache}
          centerlines={centerlines}
          reversedStrokes={reversedStrokes}
          strokeEdits={strokeEdits}
          cacheVersion={cacheVersion}
          strokeWidth={strokeWidth}
          strokeToORatio={strokeToORatio}
          smoothing={smoothing}
          pressureStrength={pressureStrength}
          taperStrength={taperStrength}
          taperLengthPct={taperLengthPct}
          fallbackIds={fallbackIds}
          onChangeStrokeWidth={onChangeStrokeWidth}
          onChangeSmoothing={onChangeSmoothing}
          onChangePressureStrength={onChangePressureStrength}
          onChangeTaperStrength={onChangeTaperStrength}
          onChangeTaperLengthPct={onChangeTaperLengthPct}
          onToggleFallback={onToggleFallback}
          onFallbackAllFlagged={(ids) => {
            onSetFallbacks(Array.from(new Set([...fallbackIds, ...ids])));
            onNotify?.(`Fell back ${ids.length} flagged glyph${ids.length === 1 ? '' : 's'} to original image`);
          }}
          onClearAllFallbacks={() => {
            onSetFallbacks([]);
            onNotify?.('Cleared all original-image glyph fallbacks');
          }}
          onSelectGlyph={(g) => setSelectedId(g.id)}
        />

        {/* 2. Honest sheet audit */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">
                Extraction Audit — Missing, Duplicate, Clipped &amp; Unclear
              </h2>
            </div>
            <div className="flex flex-wrap gap-2 font-mono text-[11px] text-slate-600">
              {sheetList.map(([id, info]) => (
                <span key={id} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5">
                  {id}: cap={info.capHeightPx}px · scale={info.commonScaleFactor}
                </span>
              ))}
            </div>
          </div>

          <div className="grid gap-5 p-5 lg:grid-cols-[1.3fr_1fr]">
            <ul className="space-y-2 text-sm text-slate-700">
              {manifest.notes.map((note, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                  <span>{note}</span>
                </li>
              ))}
            </ul>

            <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3.5">
              <div className="mb-2 text-xs font-semibold text-amber-900">
                Flagged glyphs ({flaggedGlyphs.length}) — click to inspect or adjust
              </div>
              <div className="flex flex-wrap gap-1.5">
                {flaggedGlyphs.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setSelectedId(g.id)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2 py-1 text-xs text-slate-800 hover:bg-amber-50 cursor-pointer"
                  >
                    <span className="font-mono font-bold">
                      {g.sheetId} {g.char}
                    </span>
                    <span className="text-[11px] text-amber-800">
                      {g.flags.map(getFlagLabel).join(', ')}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 3. Full grid of EVERY cut transparent PNG */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Every Cut Glyph ({filteredGlyphs.length} shown of {manifest.glyphs.length})
              </h2>
              <p className="text-xs text-slate-500">
                Transparent PNGs shown over checkerboard with red baseline guide · click any tile to edit its baseline, left/right offsets, and advance width
              </p>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={trueRelativeScale}
                onChange={(e) => setTrueRelativeScale(e.target.checked)}
                className="accent-blue-700"
              />
              True relative scale (common baseline)
            </label>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 1, 2, 3, 4] as const).map((v) => (
                <button
                  key={String(v)}
                  type="button"
                  onClick={() => setVariantFilter(v)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    variantFilter === v
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {v === 'all' ? 'All variants' : `Variant ${v}`}
                </button>
              ))}
              <span className="mx-1 h-4 w-px bg-slate-300" />
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryFilter(c.id)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    categoryFilter === c.id
                      ? 'border-blue-700 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSpecialFilter((f) => (f === 'flagged' ? 'none' : 'flagged'))}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  specialFilter === 'flagged'
                    ? 'border-amber-500 bg-amber-50 text-amber-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                Flagged ({flaggedGlyphs.length})
              </button>
              <button
                type="button"
                onClick={() => setSpecialFilter((f) => (f === 'edited' ? 'none' : 'edited'))}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  specialFilter === 'edited'
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                Edited ({modifiedCount})
              </button>
            </div>
          </div>

          {/* Grid */}
          <div className="grid grid-cols-3 gap-2.5 p-4 sm:grid-cols-5 md:grid-cols-7 lg:grid-cols-9 xl:grid-cols-11">
            {filteredGlyphs.map((g) => {
              const sheet = manifest.sheets[g.sheetId];
              const m = getEffectiveMetrics(g, overrides);
              const edited = isGlyphModified(g, overrides) || Boolean(strokeEdits[g.id]);
              const flagged = g.flags.length > 0;
              const scale = (sheet?.commonScaleFactor ?? 1) * gridBaseScale;
              const scaledW = g.width * scale;
              const scaledH = g.height * scale;
              const baseLinePx = 70;
              const topPx = baseLinePx - m.baselineY * scale;

              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedId(g.id)}
                  className={`group flex flex-col overflow-hidden rounded-lg border text-left transition hover:shadow-md cursor-pointer ${
                    edited
                      ? 'border-blue-500 ring-1 ring-blue-200'
                      : flagged
                        ? 'border-amber-400 bg-amber-50/30'
                        : 'border-slate-200 hover:border-slate-400'
                  }`}
                >
                  <div className="relative h-[108px] w-full overflow-hidden bg-[conic-gradient(#e2e8f0_90deg,#ffffff_90deg_180deg,#e2e8f0_180deg_270deg,#ffffff_270deg)] bg-[length:12px_12px]">
                    {trueRelativeScale ? (
                      <>
                        <div
                          className="pointer-events-none absolute inset-x-0 border-t border-red-500/60"
                          style={{ top: `${baseLinePx}px` }}
                        />
                        <img
                          src={g.file}
                          alt={`${g.sheetId} ${g.char}`}
                          loading="lazy"
                          className="pointer-events-none absolute left-1/2 max-w-none -translate-x-1/2 select-none"
                          style={{
                            width: `${scaledW}px`,
                            height: `${scaledH}px`,
                            top: `${topPx}px`,
                          }}
                        />
                      </>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-2">
                        <img
                          src={g.file}
                          alt={`${g.sheetId} ${g.char}`}
                          loading="lazy"
                          className="max-h-full max-w-full object-contain select-none"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1 border-t border-slate-200 bg-white px-2 py-1">
                    <span className="truncate font-mono text-xs font-bold text-slate-900">
                      {g.char}
                    </span>
                    <span
                      className={`rounded border px-1 py-0 font-mono text-[10px] font-medium ${
                        VARIANT_BADGE_CLASSES[g.variant] ?? 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      v{g.variant}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {filteredGlyphs.length === 0 && (
            <div className="px-5 py-12 text-center text-sm text-slate-500">
              No glyphs match the current filters.
            </div>
          )}
        </section>
      </div>

      {selectedGlyph && (
        <GlyphEditorModal
          glyph={selectedGlyph}
          manifest={manifest}
          metrics={getEffectiveMetrics(selectedGlyph, overrides)}
          isModified={isGlyphModified(selectedGlyph, overrides)}
          isFallbackOriginal={fallbackIds.has(selectedGlyph.id)}
          imageCache={imageCache}
          centerlines={centerlines}
          reversedStrokes={reversedStrokes}
          strokeEdits={strokeEdits}
          strokeWidth={strokeWidth}
          smoothing={smoothing}
          pressureStrength={pressureStrength}
          taperStrength={taperStrength}
          taperLengthPct={taperLengthPct}
          cacheVersion={cacheVersion}
          onChange={(next) => handleUpdateGlyphMetrics(selectedGlyph.id, next)}
          onToggleFallback={() => onToggleFallback(selectedGlyph.id)}
          onToggleReverseStroke={onToggleReverseStroke}
          onChangeStrokeEdit={onChangeStrokeEdit}
          onSelectGlyphId={(id) => setSelectedId(id)}
          onReset={() => handleResetGlyph(selectedGlyph.id)}
          onPrev={() => stepSelection(-1)}
          onNext={() => stepSelection(1)}
          onClose={() => setSelectedId(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
