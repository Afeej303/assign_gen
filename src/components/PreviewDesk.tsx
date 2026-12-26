import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Dices, Download, FilePlus2, Loader2 } from 'lucide-react';
import { STYLE_PRESETS } from '../constants/fontsAndPresets';
import { formatMissingCharLabel } from '../glyph-test/variantPicker';
import type { RenderedPageMeta } from '../types/handwriting';

interface PreviewDeskProps {
  canvases: HTMLCanvasElement[];
  pagesMeta: RenderedPageMeta[];
  missingGlyphChars?: string[];
  glyphsLoading?: boolean;
  isRendering: boolean;
  hasText: boolean;
  activePresetId: string | null;
  onSelectPreset: (presetId: string) => void;
  onReseed: () => void;
  onDownloadPng: (pageIndex: number) => void;
  onLoadSample: () => void;
}

type ZoomLevel = 'fit' | '75' | '100';

interface PageCanvasCardProps {
  sourceCanvas: HTMLCanvasElement;
  meta: RenderedPageMeta;
  zoom: ZoomLevel;
  onDownloadPng: () => void;
}

function PageCanvasCard({
  sourceCanvas,
  meta,
  zoom,
  onDownloadPng,
}: PageCanvasCardProps) {
  const displayRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const target = displayRef.current;
    if (!target) return;
    target.width = sourceCanvas.width;
    target.height = sourceCanvas.height;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(sourceCanvas, 0, 0);
  }, [sourceCanvas]);

  const widthClass =
    zoom === 'fit'
      ? 'w-full max-w-[760px]'
      : zoom === '75'
      ? 'w-[580px] max-w-none'
      : 'w-[860px] max-w-none';

  const scriptLabel =
    meta.hasLtr && meta.hasRtl
      ? 'Bilingual LTR + RTL'
      : meta.hasRtl
      ? 'Arabic RTL'
      : 'English LTR';

  return (
    <div className={`mx-auto ${widthClass} flex flex-col gap-2.5`}>
      <div className="bg-white rounded-[3px] shadow-[0_8px_28px_rgba(15,23,42,0.10),0_1px_3px_rgba(15,23,42,0.06)] overflow-hidden ring-1 ring-black/6">
        <canvas
          ref={displayRef}
          className="block w-full h-auto"
          aria-label={`Handwritten sheet page ${meta.pageNumber}`}
        />
      </div>

      <div className="flex items-center justify-between px-1 text-xs text-[#4B5563]">
        <span className="font-mono tabular-nums">
          Page {meta.pageNumber} · {scriptLabel}
        </span>
        <button
          type="button"
          onClick={onDownloadPng}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#374151] hover:text-[#1E3A8A] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download PNG</span>
        </button>
      </div>
    </div>
  );
}

export function PreviewDesk({
  canvases,
  pagesMeta,
  missingGlyphChars = [],
  glyphsLoading = false,
  isRendering,
  hasText,
  activePresetId,
  onSelectPreset,
  onReseed,
  onDownloadPng,
  onLoadSample,
}: PreviewDeskProps) {
  const [zoom, setZoom] = useState<ZoomLevel>('fit');

  return (
    <section
      aria-label="Handwritten page preview"
      className="flex-1 flex flex-col min-w-0 min-h-0 studio-desk-bg"
    >
      {/* Preview Toolbar */}
      <div className="h-11 shrink-0 bg-white/90 backdrop-blur-xs border-b border-[#E4E6EB] px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs text-[#4B5563] font-mono tabular-nums whitespace-nowrap">
          <span>
            {canvases.length} {canvases.length === 1 ? 'Page' : 'Pages'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="hidden sm:inline">A4 · 300 DPI Export</span>
          {(isRendering || glyphsLoading) && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-[#1E3A8A] font-sans">
                <Loader2 className="w-3 h-3 animate-spin" />
                {glyphsLoading ? 'Loading glyphs' : 'Updating'}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          {/* Mobile Preset Selector */}
          <select
            aria-label="Quick style preset"
            value={activePresetId ?? ''}
            onChange={(e) => {
              if (e.target.value) onSelectPreset(e.target.value);
            }}
            className="md:hidden text-xs font-medium text-[#374151] bg-white border border-[#D1D5DB] rounded-md px-2 py-1 focus:outline-none focus:border-[#1E3A8A]"
          >
            <option value="" disabled>
              Presets
            </option>
            {STYLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onReseed}
            title="Regenerate organic ink & jitter variation"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#374151] hover:text-[#1E3A8A] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <Dices className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Re-seed Ink</span>
          </button>

          <div className="hidden sm:flex items-center gap-0.5 p-0.5 bg-[#F3F4F6] rounded-md">
            {(
              [
                { id: 'fit', label: 'Fit' },
                { id: '75', label: '75%' },
                { id: '100', label: '100%' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setZoom(opt.id)}
                className={`px-2 py-1 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
                  zoom === opt.id
                    ? 'bg-white text-[#111827] shadow-xs font-medium'
                    : 'text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Visible missing glyph warning for "My Handwriting" */}
      {missingGlyphChars.length > 0 && (
        <div
          role="alert"
          className="shrink-0 flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span className="font-semibold">
            Missing glyph{missingGlyphChars.length === 1 ? '' : 's'} in My Handwriting:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {missingGlyphChars.map((ch) => (
              <span
                key={ch}
                className="rounded border border-amber-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-amber-900"
              >
                {formatMissingCharLabel(ch)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable Multi-Page Canvas Stage */}
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 studio-scroll">
        {!hasText ? (
          <div className="h-full min-h-[340px] flex flex-col items-center justify-center text-center max-w-sm mx-auto">
            <div className="w-12 h-12 rounded-xl bg-white border border-[#E4E6EB] flex items-center justify-center mb-4">
              <FilePlus2 className="w-6 h-6 text-[#1E3A8A]" />
            </div>
            <h2 className="text-base font-semibold text-[#111827]">
              Blank Sheet Ready
            </h2>
            <p className="mt-1.5 text-sm text-[#6B7280] leading-relaxed">
              Type Markdown, paste formatted text from Word or Google Docs, or upload a .docx file to render handwritten pages.
            </p>
            <button
              type="button"
              onClick={onLoadSample}
              className="mt-4 px-4 py-2 text-xs font-medium text-white bg-[#1E3A8A] hover:bg-[#1E40AF] rounded-lg transition-colors cursor-pointer"
            >
              Load Bilingual Sample
            </button>
          </div>
        ) : (
          <div className="space-y-8 pb-8">
            {canvases.map((canvas, idx) => (
              <PageCanvasCard
                key={idx}
                sourceCanvas={canvas}
                meta={
                  pagesMeta[idx] ?? {
                    pageNumber: idx + 1,
                    lineIndices: [],
                    hasLtr: true,
                    hasRtl: false,
                  }
                }
                zoom={zoom}
                onDownloadPng={() => onDownloadPng(idx)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
