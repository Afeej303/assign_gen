import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, RotateCcw } from 'lucide-react';
import type { GlyphCategory, GlyphEntry, GlyphManifest, GlyphMetrics, MetricsOverrides } from './types';
import {
  getEffectiveMetrics,
  getFlagLabel,
  isGlyphModified,
  VARIANT_BADGE_CLASSES,
} from './variantPicker';
import { RuledWordPreview } from './RuledWordPreview';
import { GlyphEditorModal } from './GlyphEditorModal';

const STORAGE_KEY = 'glyph_test_metrics_overrides_v1';

function loadStoredOverrides(): MetricsOverrides {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as MetricsOverrides) : {};
  } catch {
    return {};
  }
}

const CATEGORIES: Array<{ id: 'all' | GlyphCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'upper', label: 'A–Z' },
  { id: 'lower', label: 'a–z' },
  { id: 'digit', label: '0–9' },
  { id: 'punct', label: 'Punctuation' },
  { id: 'sym', label: 'Symbols' },
];

export function GlyphTestApp() {
  const [manifest, setManifest] = useState<GlyphManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<MetricsOverrides>(loadStoredOverrides);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [variantFilter, setVariantFilter] = useState<'all' | number>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | GlyphCategory>('all');
  const [specialFilter, setSpecialFilter] = useState<'none' | 'flagged' | 'edited'>('none');
  const [trueRelativeScale, setTrueRelativeScale] = useState(true);
  const [copied, setCopied] = useState(false);

  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [cacheVersion, setCacheVersion] = useState(0);

  // Load manifest JSON
  useEffect(() => {
    let active = true;
    fetch('/glyphs/manifest.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading /glyphs/manifest.json`);
        return res.json() as Promise<GlyphManifest>;
      })
      .then((data) => {
        if (active) setManifest(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  // Preload all cut PNGs into HTMLImageElement cache for instant canvas drawing
  useEffect(() => {
    if (!manifest) return;
    let cancelled = false;
    const cache = imageCacheRef.current;
    let loadedCount = 0;

    for (const g of manifest.glyphs) {
      if (cache.has(g.id)) continue;
      const img = new Image();
      img.onload = () => {
        loadedCount++;
        if (!cancelled && (loadedCount % 24 === 0 || loadedCount === manifest.glyphs.length)) {
          setCacheVersion((v) => v + 1);
        }
      };
      img.src = g.file;
      cache.set(g.id, img);
    }

    // Also bump after brief tick in case images load synchronously
    const timer = window.setTimeout(() => {
      if (!cancelled) setCacheVersion((v) => v + 1);
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [manifest]);

  // Persist overrides to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
    } catch {
      // Ignore storage quota errors
    }
  }, [overrides]);

  const modifiedCount = useMemo(() => {
    if (!manifest) return 0;
    return manifest.glyphs.filter((g) => isGlyphModified(g, overrides)).length;
  }, [manifest, overrides]);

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
      if (specialFilter === 'edited' && !isGlyphModified(g, overrides)) return false;
      return true;
    });
  }, [manifest, variantFilter, categoryFilter, specialFilter, overrides]);

  const selectedGlyph = useMemo(() => {
    if (!manifest || !selectedId) return null;
    return manifest.glyphs.find((g) => g.id === selectedId) ?? null;
  }, [manifest, selectedId]);

  const handleUpdateGlyphMetrics = useCallback((glyphId: string, next: GlyphMetrics) => {
    setOverrides((prev) => ({ ...prev, [glyphId]: next }));
  }, []);

  const handleResetGlyph = useCallback((glyphId: string) => {
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[glyphId];
      return next;
    });
  }, []);

  const handleResetAll = useCallback(() => {
    setOverrides({});
  }, []);

  const buildExportJson = useCallback(() => {
    if (!manifest) return '{}';
    const merged = {
      ...manifest,
      glyphs: manifest.glyphs.map((g) => ({
        ...g,
        ...getEffectiveMetrics(g, overrides),
      })),
    };
    return JSON.stringify(merged, null, 2);
  }, [manifest, overrides]);

  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildExportJson());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }, [buildExportJson]);

  const handleDownloadJson = useCallback(() => {
    const blob = new Blob([buildExportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'glyph-metrics.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [buildExportJson]);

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
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Loading extracted handwritten glyphs…
      </div>
    );
  }

  const sheetList = Object.entries(manifest.sheets).sort((a, b) => a[1].variant - b[1].variant);
  const gridBaseScale = 0.56;

  return (
    <div className="min-h-screen bg-[#F4F5F7] text-slate-900">
      {/* Top header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900">
                Handwritten Glyph Test
              </h1>
              <p className="text-xs text-slate-500">
                Standalone cut-PNG test · separate from main renderer ·{' '}
                <a href="/" className="text-blue-700 underline hover:text-blue-900">
                  Back to Scripta Studio
                </a>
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
            {modifiedCount > 0 && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset edits
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied JSON' : 'Copy JSON'}
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export metrics
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-6 px-5 py-6">
        {/* 1. Ruled-line "satisfaction" test */}
        <RuledWordPreview
          manifest={manifest}
          overrides={overrides}
          imageCache={imageCacheRef.current}
          cacheVersion={cacheVersion}
          onSelectGlyph={(g) => setSelectedId(g.id)}
        />

        {/* 2. Honest sheet audit */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <h2 className="text-base font-semibold text-slate-900">
                Extraction Audit — Missing, Duplicate, Clipped & Unclear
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
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2 py-1 text-xs text-slate-800 hover:bg-amber-50"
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
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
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
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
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
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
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
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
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
              const edited = isGlyphModified(g, overrides);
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
                  className={`group flex flex-col overflow-hidden rounded-lg border text-left transition hover:shadow-md ${
                    edited
                      ? 'border-blue-500 ring-1 ring-blue-200'
                      : flagged
                        ? 'border-amber-400 bg-amber-50/30'
                        : 'border-slate-200 hover:border-slate-400'
                  }`}
                >
                  {/* Transparent checkerboard preview */}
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

                  {/* Footer metadata */}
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
      </main>

      {selectedGlyph && (
        <GlyphEditorModal
          glyph={selectedGlyph}
          manifest={manifest}
          metrics={getEffectiveMetrics(selectedGlyph, overrides)}
          isModified={isGlyphModified(selectedGlyph, overrides)}
          imageCache={imageCacheRef.current}
          cacheVersion={cacheVersion}
          onChange={(next) => handleUpdateGlyphMetrics(selectedGlyph.id, next)}
          onReset={() => handleResetGlyph(selectedGlyph.id)}
          onPrev={() => stepSelection(-1)}
          onNext={() => stepSelection(1)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
