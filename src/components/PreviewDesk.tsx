import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Dices,
  Download,
  FilePlus2,
  Loader2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { STYLE_PRESETS } from '../constants/fontsAndPresets';
import { formatMissingCharLabel } from '../glyph-test/variantPicker';
import type { RenderedPageMeta } from '../types/handwriting';
import { inspectCanvasOutput } from '../utils/canvasDiagnostics';

interface PreviewDeskProps {
  canvases: HTMLCanvasElement[];
  pagesMeta: RenderedPageMeta[];
  missingGlyphChars?: string[];
  glyphsLoading?: boolean;
  isRendering: boolean;
  renderError?: string | null;
  hasText: boolean;
  activePresetId: string | null;
  onSelectPreset: (presetId: string) => void;
  onReseed: () => void;
  onDownloadPng: (pageIndex: number) => void;
  onLoadSample: () => void;
}

const ZOOM_MIN = 25;
const ZOOM_MAX = 400;
const BASE_PAGE_WIDTH_PX = 860;
const ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400];

function clampZoom(pct: number): number {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(pct)));
}

interface PageCanvasCardProps {
  sourceCanvas: HTMLCanvasElement;
  meta: RenderedPageMeta;
  pageWidthPx: number | null; // null = Fit
  onDoubleClickPaper: (clientX: number, clientY: number) => void;
  onDownloadPng: () => void;
}

function PageCanvasCard({
  sourceCanvas,
  meta,
  pageWidthPx,
  onDoubleClickPaper,
  onDownloadPng,
}: PageCanvasCardProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    try {
      sourceCanvas.className = 'block w-full h-auto select-none';
      sourceCanvas.draggable = false;
      sourceCanvas.setAttribute('aria-label', `Handwritten sheet page ${meta.pageNumber}`);
      host.replaceChildren(sourceCanvas);

      const check = inspectCanvasOutput(sourceCanvas, `answer-page-${meta.pageNumber}`, {
        expectNonEmpty: true,
      });
      if (check.error) {
        setCardError(`Page ${meta.pageNumber}: ${check.error}`);
      } else if (check.isEmpty) {
        setCardError(
          `Page ${meta.pageNumber} rendered blank white (${check.width}×${check.height}). Canvas memory or rendering may have failed.`
        );
      } else {
        setCardError(null);
      }
    } catch (err) {
      const msg = `Page ${meta.pageNumber} mount failed: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[canvas-check:answer-page]', err);
      setCardError(msg);
    }
  }, [sourceCanvas, meta.pageNumber]);

  const scriptLabel =
    meta.hasLtr && meta.hasRtl
      ? 'Bilingual LTR + RTL'
      : meta.hasRtl
      ? 'Arabic RTL'
      : 'English LTR';

  const cardStyle =
    pageWidthPx === null
      ? undefined
      : { width: `${pageWidthPx}px`, maxWidth: 'none' };

  return (
    <div
      className={`mx-auto flex flex-col gap-2.5 shrink-0 ${
        pageWidthPx === null ? 'w-full max-w-[760px]' : ''
      }`}
      style={cardStyle}
    >
      <div
        className="relative bg-white rounded-[3px] shadow-[0_8px_28px_rgba(15,23,42,0.10),0_1px_3px_rgba(15,23,42,0.06)] overflow-hidden ring-1 ring-black/6"
        onDoubleClick={(e) => onDoubleClickPaper(e.clientX, e.clientY)}
      >
        <div ref={canvasHostRef} className="w-full" />
        {cardError && (
          <div
            role="alert"
            className="absolute inset-x-4 top-4 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50/95 px-3 py-2.5 text-xs text-red-900 shadow-sm"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
            <span>{cardError}</span>
          </div>
        )}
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
  renderError = null,
  hasText,
  activePresetId,
  onSelectPreset,
  onReseed,
  onDownloadPng,
  onLoadSample,
}: PreviewDeskProps) {
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [isPanning, setIsPanning] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const panStateRef = useRef<{
    active: boolean;
    captured: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({
    active: false,
    captured: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });
  const pinchStateRef = useRef<{
    active: boolean;
    initialDist: number;
    initialPct: number;
  }>({ active: false, initialDist: 0, initialPct: 100 });
  const pendingAnchorRef = useRef<{
    ratioX: number;
    ratioY: number;
    clientOffsetX: number;
    clientOffsetY: number;
  } | null>(null);

  const getCurrentRenderedPct = useCallback((): number => {
    if (zoomMode === 'manual') return zoomPct;
    const stage = stageRef.current;
    if (!stage) return 85;
    const innerWidth = Math.max(240, stage.clientWidth - 64);
    const fitWidth = Math.min(760, innerWidth);
    return clampZoom((fitWidth / BASE_PAGE_WIDTH_PX) * 100);
  }, [zoomMode, zoomPct]);

  const applyZoomAnchored = useCallback(
    (nextPctRaw: number, clientX?: number, clientY?: number) => {
      const nextPct = clampZoom(nextPctRaw);
      const stage = stageRef.current;
      if (stage) {
        const rect = stage.getBoundingClientRect();
        const cx = clientX ?? rect.left + rect.width * 0.5;
        const cy = clientY ?? rect.top + rect.height * 0.5;
        const contentX = stage.scrollLeft + (cx - rect.left);
        const contentY = stage.scrollTop + (cy - rect.top);
        const totalW = Math.max(1, stage.scrollWidth);
        const totalH = Math.max(1, stage.scrollHeight);
        pendingAnchorRef.current = {
          ratioX: contentX / totalW,
          ratioY: contentY / totalH,
          clientOffsetX: cx - rect.left,
          clientOffsetY: cy - rect.top,
        };
      }
      setZoomMode('manual');
      setZoomPct(nextPct);
    },
    []
  );

  // Restore scroll anchor after zoom layout update so the point under the cursor stays put
  useEffect(() => {
    const anchor = pendingAnchorRef.current;
    const stage = stageRef.current;
    if (!anchor || !stage) return;
    pendingAnchorRef.current = null;
    requestAnimationFrame(() => {
      const targetX = anchor.ratioX * stage.scrollWidth - anchor.clientOffsetX;
      const targetY = anchor.ratioY * stage.scrollHeight - anchor.clientOffsetY;
      stage.scrollLeft = Math.max(0, targetX);
      stage.scrollTop = Math.max(0, targetY);
    });
  }, [zoomMode, zoomPct]);

  const handleStepZoom = useCallback(
    (direction: 1 | -1) => {
      const current = getCurrentRenderedPct();
      if (direction === 1) {
        const next = ZOOM_STEPS.find((s) => s > current + 2) ?? ZOOM_MAX;
        applyZoomAnchored(next);
      } else {
        const prev = [...ZOOM_STEPS].reverse().find((s) => s < current - 2) ?? ZOOM_MIN;
        applyZoomAnchored(prev);
      }
    },
    [getCurrentRenderedPct, applyZoomAnchored]
  );

  const handleFit = useCallback(() => {
    setZoomMode('fit');
    const stage = stageRef.current;
    if (stage) {
      stage.scrollLeft = 0;
    }
  }, []);

  const handleDoubleClickPaper = useCallback(
    (clientX: number, clientY: number) => {
      if (zoomMode === 'fit' || zoomPct < 150) {
        applyZoomAnchored(200, clientX, clientY);
      } else {
        handleFit();
      }
    },
    [zoomMode, zoomPct, applyZoomAnchored, handleFit]
  );

  // Ctrl/Cmd + wheel zoom anchored to mouse cursor
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const current = getCurrentRenderedPct();
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      applyZoomAnchored(current * factor, e.clientX, e.clientY);
    };

    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [getCurrentRenderedPct, applyZoomAnchored]);

  // Keyboard shortcuts: +/- to zoom, 0 to fit (ignored when typing in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '+' || e.key === '=') {
        if (e.ctrlKey || e.metaKey || !e.altKey) {
          e.preventDefault();
          handleStepZoom(1);
        }
      } else if (e.key === '-') {
        if (e.ctrlKey || e.metaKey || !e.altKey) {
          e.preventDefault();
          handleStepZoom(-1);
        }
      } else if (e.key === '0' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleFit();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleStepZoom, handleFit]);

  // Pointer drag-to-pan when zoomed beyond viewport width (or middle-button anytime)
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    const isMiddle = e.button === 1;
    const canPan =
      isMiddle ||
      (e.button === 0 &&
        stage.scrollWidth > stage.clientWidth + 4 &&
        (e.target as HTMLElement)?.tagName !== 'BUTTON');
    if (!canPan) return;

    panStateRef.current = {
      active: true,
      captured: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan.active) return;
    const stage = stageRef.current;
    if (!stage) return;
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    if (!pan.captured) {
      if (Math.hypot(dx, dy) < 4) return;
      pan.captured = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(pan.pointerId);
      } catch {
        // ignore
      }
    }
    stage.scrollLeft = pan.scrollLeft - dx;
    stage.scrollTop = pan.scrollTop - dy;
  };

  const endPan = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan.active) return;
    pan.active = false;
    if (pan.captured) {
      pan.captured = false;
      setIsPanning(false);
      try {
        e.currentTarget.releasePointerCapture(pan.pointerId);
      } catch {
        // ignore if capture already released
      }
    }
  };

  // Two-finger touch pinch zoom on mobile / tablets
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 2) return;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    pinchStateRef.current = {
      active: true,
      initialDist: Math.hypot(dx, dy) || 1,
      initialPct: getCurrentRenderedPct(),
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!pinchStateRef.current.active || e.touches.length !== 2) return;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy) || 1;
    const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
    const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
    const scale = dist / pinchStateRef.current.initialDist;
    applyZoomAnchored(pinchStateRef.current.initialPct * scale, midX, midY);
  };

  const handleTouchEnd = () => {
    pinchStateRef.current.active = false;
  };

  const pageWidthPx =
    zoomMode === 'fit' ? null : Math.round((BASE_PAGE_WIDTH_PX * zoomPct) / 100);
  const displayZoomLabel = zoomMode === 'fit' ? 'Fit' : `${zoomPct}%`;
  const isOverflowingX =
    zoomMode === 'manual' && pageWidthPx !== null && pageWidthPx > 720;

  return (
    <section
      aria-label="Handwritten page preview"
      className="flex-1 flex flex-col min-w-0 min-h-0 studio-desk-bg"
    >
      {/* Preview Toolbar */}
      <div className="h-11 shrink-0 bg-white/90 backdrop-blur-xs border-b border-[#E4E6EB] px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 text-xs text-[#4B5563] font-mono tabular-nums whitespace-nowrap min-w-0">
          <span>
            {canvases.length} {canvases.length === 1 ? 'Page' : 'Pages'}
          </span>
          <span aria-hidden="true" className="hidden md:inline">
            ·
          </span>
          <span className="hidden md:inline">A4 · 300 DPI Export</span>
          {(isRendering || glyphsLoading) && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-[#1E3A8A] font-sans">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span className="hidden sm:inline">
                  {glyphsLoading ? 'Loading glyphs' : 'Updating'}
                </span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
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

          {/* Zoom Controls */}
          <div
            className="flex items-center gap-0.5 p-0.5 bg-[#F3F4F6] rounded-md border border-[#E5E7EB]"
            role="group"
            aria-label="Preview zoom controls"
          >
            <button
              id="btn-zoom-out"
              type="button"
              onClick={() => handleStepZoom(-1)}
              disabled={zoomMode === 'manual' && zoomPct <= ZOOM_MIN}
              title="Zoom out (-)"
              aria-label="Zoom out"
              className="p-1 text-[#374151] hover:text-[#111827] hover:bg-white rounded disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <button
              id="btn-zoom-level"
              type="button"
              onClick={() => (zoomMode === 'fit' ? applyZoomAnchored(100) : handleFit())}
              title="Toggle Fit / 100% (Double-click paper for 200%, Ctrl+Scroll to zoom)"
              className="min-w-[44px] px-1.5 py-0.5 text-xs font-mono tabular-nums text-[#111827] hover:bg-white rounded transition-colors cursor-pointer"
            >
              {displayZoomLabel}
            </button>

            <button
              id="btn-zoom-in"
              type="button"
              onClick={() => handleStepZoom(1)}
              disabled={zoomMode === 'manual' && zoomPct >= ZOOM_MAX}
              title="Zoom in (+)"
              aria-label="Zoom in"
              className="p-1 text-[#374151] hover:text-[#111827] hover:bg-white rounded disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="hidden lg:flex items-center gap-0.5 pl-1 ml-0.5 border-l border-[#D1D5DB]">
              {(
                [
                  { id: 'fit', label: 'Fit', pct: null },
                  { id: '100', label: '100%', pct: 100 },
                  { id: '200', label: '200%', pct: 200 },
                  { id: '300', label: '300%', pct: 300 },
                ] as const
              ).map((opt) => {
                const active =
                  opt.pct === null
                    ? zoomMode === 'fit'
                    : zoomMode === 'manual' && zoomPct === opt.pct;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      opt.pct === null ? handleFit() : applyZoomAnchored(opt.pct)
                    }
                    className={`px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-[#111827] shadow-xs font-medium'
                        : 'text-[#4B5563] hover:text-[#111827]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Visible error / empty-output banner */}
      {renderError && (
        <div
          role="alert"
          className="shrink-0 flex items-center gap-2 border-b border-red-300 bg-red-50 px-4 py-2 text-xs text-red-900"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
          <span className="font-semibold">Preview error:</span>
          <span>{renderError}</span>
        </div>
      )}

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

      {/* Scrollable, Zoomable Multi-Page Canvas Stage */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className={`flex-1 overflow-auto p-4 sm:p-6 lg:p-8 studio-scroll ${
          isPanning
            ? 'cursor-grabbing select-none'
            : isOverflowingX
            ? 'cursor-grab'
            : ''
        }`}
      >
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
          <div
            className={`space-y-8 pb-8 flex flex-col items-center ${
              zoomMode === 'fit' ? 'w-full' : 'min-w-full w-fit'
            }`}
          >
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
                pageWidthPx={pageWidthPx}
                onDoubleClickPaper={handleDoubleClickPaper}
                onDownloadPng={() => onDownloadPng(idx)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
