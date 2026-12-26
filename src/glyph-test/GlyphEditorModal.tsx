import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react';
import {
  applyStrokeDirections,
  getCenterlineGlyphCanvas,
  getGlyphCenterline,
  smoothPixelKinks,
} from './centerlineEngine';
import type {
  GlyphEntry,
  GlyphManifest,
  GlyphMetrics,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
} from './types';
import { getFlagLabel, VARIANT_BADGE_CLASSES } from './variantPicker';

const STROKE_COLORS = ['#dc2626', '#2563eb', '#059669', '#9333ea', '#d97706', '#0891b2'];

interface GlyphEditorModalProps {
  glyph: GlyphEntry;
  manifest: GlyphManifest;
  metrics: GlyphMetrics;
  isModified: boolean;
  isFallbackOriginal?: boolean;
  imageCache: Map<string, HTMLImageElement>;
  centerlines?: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes?: ReversedStrokesMap;
  strokeWidth?: number;
  smoothing?: number;
  pressureStrength?: number;
  taperEnabled?: boolean;
  cacheVersion: number;
  onChange: (next: GlyphMetrics) => void;
  onToggleFallback?: () => void;
  onToggleReverseStroke?: (glyphId: string, strokeIndex: number) => void;
  onReset: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function GlyphEditorModal({
  glyph,
  manifest,
  metrics,
  isModified,
  isFallbackOriginal = false,
  imageCache,
  centerlines,
  reversedStrokes,
  strokeWidth = 7,
  smoothing = 0.45,
  pressureStrength = 0.5,
  taperEnabled = true,
  cacheVersion,
  onChange,
  onToggleFallback,
  onToggleReverseStroke,
  onReset,
  onPrev,
  onNext,
  onClose,
}: GlyphEditorModalProps) {
  const editorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contextCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ startY: number; startBaseline: number } | null>(null);
  const [showArrows, setShowArrows] = useState(true);
  const [previewMode, setPreviewMode] = useState<'redraw' | 'orig'>('redraw');

  const sheet = manifest.sheets[glyph.sheetId];
  const zoom = 2.1;

  const orientedCenterline = useMemo(() => {
    void cacheVersion;
    const img = imageCache.get(glyph.id);
    const raw = getGlyphCenterline(glyph, img, centerlines);
    if (!raw) return null;
    const oriented = applyStrokeDirections(raw, reversedStrokes?.[glyph.id]);
    return {
      ...oriented,
      strokes: oriented.strokes.map((s) => smoothPixelKinks(s, smoothing)),
    };
  }, [glyph, imageCache, centerlines, reversedStrokes, smoothing, cacheVersion]);

  // Close on Escape, navigate on arrows
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'ArrowLeft') onPrev();
      if (e.key === 'ArrowRight') onNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onPrev, onNext]);

  // Draw zoomed metric editor canvas
  useEffect(() => {
    const canvas = editorCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 460;
    const H = 340;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Checkerboard
    const sq = 12;
    for (let y = 0; y < H; y += sq) {
      for (let x = 0; x < W; x += sq) {
        ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? '#ffffff' : '#e2e8f0';
        ctx.fillRect(x, y, sq, sq);
      }
    }

    const totalStepPx = metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset;
    const penX = Math.round((W - totalStepPx * zoom) / 2);
    const baseY = 230;

    // Advance zone shading
    const advEndX = penX + (metrics.leftOffset + metrics.advanceWidth) * zoom;
    const nextPenX = penX + totalStepPx * zoom;
    ctx.fillStyle = 'rgba(30, 58, 138, 0.06)';
    ctx.fillRect(penX, 0, nextPenX - penX, H);

    // Baseline rule
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, baseY + 0.5);
    ctx.lineTo(W, baseY + 0.5);
    ctx.stroke();

    // Vertical guides
    const drawGuide = (x: number, color: string, label: string, alignBottom = false) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = 'bold 10px monospace';
      ctx.fillText(label, x + 4, alignBottom ? H - 10 : 16);
      ctx.restore();
    };

    const drawX = penX + metrics.leftOffset * zoom;
    const drawY = baseY - metrics.baselineY * zoom;
    const drawW = glyph.width * zoom;
    const drawH = glyph.height * zoom;

    drawGuide(penX, '#1e3a8a', 'start');
    drawGuide(drawX, '#059669', 'left', true);
    drawGuide(advEndX, '#7c3aed', 'adv');
    drawGuide(nextPenX, '#0f172a', 'next', true);

    // PNG frame
    ctx.strokeStyle = 'rgba(5, 150, 105, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(drawX, drawY, drawW, drawH);

    const img = imageCache.get(glyph.id);
    if (previewMode === 'redraw' && !isFallbackOriginal) {
      const sheetScale = sheet?.commonScaleFactor || 1;
      const clCanvas = getCenterlineGlyphCanvas(
        glyph,
        img,
        strokeWidth / sheetScale,
        smoothing,
        pressureStrength,
        '#1B2A4A',
        centerlines,
        false,
        reversedStrokes,
        taperEnabled
      );
      ctx.drawImage(clCanvas, drawX, drawY, drawW, drawH);
    } else if (img && img.complete) {
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
    }

    // Draw stroke centerlines + inferred/reversed drawing-direction arrows
    if (showArrows && orientedCenterline) {
      ctx.save();
      for (let si = 0; si < orientedCenterline.strokes.length; si++) {
        const stroke = orientedCenterline.strokes[si];
        const color = STROKE_COLORS[si % STROKE_COLORS.length];
        const pts = stroke.points;
        if (pts.length === 0) continue;

        if (stroke.isDot || pts.length === 1) {
          const sx = drawX + pts[0].x * zoom;
          const sy = drawY + pts[0].y * zoom;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }

        // Stroke path line
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.0;
        ctx.globalAlpha = 0.88;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(drawX + pts[0].x * zoom, drawY + pts[0].y * zoom);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(drawX + pts[i].x * zoom, drawY + pts[i].y * zoom);
        }
        ctx.stroke();

        // Directional arrowheads along the stroke
        const arrowSpacing = Math.max(26, Math.min(48, stroke.length * 0.45));
        const arrowPositions: number[] = [];
        if (stroke.length >= 16) {
          for (let s = arrowSpacing * 0.55; s < stroke.length - 6; s += arrowSpacing) {
            arrowPositions.push(s);
          }
          if (arrowPositions.length === 0) arrowPositions.push(stroke.length * 0.5);
        } else {
          arrowPositions.push(stroke.length * 0.55);
        }

        ctx.fillStyle = color;
        for (const targetS of arrowPositions) {
          let segIdx = 0;
          while (segIdx < pts.length - 2 && pts[segIdx + 1].s < targetS) segIdx++;
          const pA = pts[Math.max(0, segIdx - 1)];
          const pB = pts[Math.min(pts.length - 1, segIdx + 1)];
          const ax = drawX + pts[segIdx].x * zoom;
          const ay = drawY + pts[segIdx].y * zoom;
          const angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
          const headLen = 8.5;
          const headW = 4.5;

          ctx.save();
          ctx.translate(ax, ay);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.moveTo(headLen * 0.55, 0);
          ctx.lineTo(-headLen * 0.45, -headW);
          ctx.lineTo(-headLen * 0.45, headW);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Start dot (solid green circle with white ring)
        const sx = drawX + pts[0].x * zoom;
        const sy = drawY + pts[0].y * zoom;
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#16a34a';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Stroke index badge near start
        ctx.font = 'bold 9px monospace';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(si + 1), sx, sy + 0.5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';

        // End dot (hollow ring for open strokes)
        if (!stroke.closed) {
          const last = pts[pts.length - 1];
          const ex = drawX + last.x * zoom;
          const ey = drawY + last.y * zoom;
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    ctx.fillStyle = '#dc2626';
    ctx.font = 'bold 10px monospace';
    ctx.fillText(`baseline (${metrics.baselineY}px)`, 8, baseY - 6);
  }, [
    glyph,
    metrics,
    imageCache,
    cacheVersion,
    previewMode,
    isFallbackOriginal,
    showArrows,
    orientedCenterline,
    sheet,
    strokeWidth,
    smoothing,
    pressureStrength,
    taperEnabled,
    centerlines,
    reversedStrokes,
  ]);

  // Draw mini context line ("n" [glyph] "o") at one common scale
  useEffect(() => {
    const canvas = contextCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 460;
    const H = 128;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#fcfaf4';
    ctx.fillRect(0, 0, W, H);

    const baseY = 82;
    ctx.strokeStyle = 'rgba(100, 149, 237, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baseY + 2.5);
    ctx.lineTo(W, baseY + 2.5);
    ctx.stroke();

    const refN = manifest.glyphs.find((g) => g.sheetId === glyph.sheetId && g.char === 'n');
    const refO = manifest.glyphs.find((g) => g.sheetId === glyph.sheetId && g.char === 'o');
    const commonScale = (sheet?.commonScaleFactor ?? 1) * 0.56;

    const sequence = [
      refN ? { g: refN, m: { baselineY: refN.baselineY, leftOffset: refN.leftOffset, rightOffset: refN.rightOffset, advanceWidth: refN.advanceWidth }, active: false } : null,
      { g: glyph, m: metrics, active: true },
      refO ? { g: refO, m: { baselineY: refO.baselineY, leftOffset: refO.leftOffset, rightOffset: refO.rightOffset, advanceWidth: refO.advanceWidth }, active: false } : null,
    ].filter(Boolean) as Array<{ g: GlyphEntry; m: GlyphMetrics; active: boolean }>;

    const totalW = sequence.reduce(
      (sum, it) => sum + (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale,
      0,
    );
    let x = (W - totalW) / 2;

    for (const it of sequence) {
      const img = imageCache.get(it.g.id);
      if (it.active) {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.08)';
        const adv = (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale;
        ctx.fillRect(x, 10, adv, H - 20);
      }
      if (img && img.complete) {
        ctx.save();
        if (!it.active) ctx.globalAlpha = 0.55;
        ctx.drawImage(
          img,
          x + it.m.leftOffset * commonScale,
          baseY - it.m.baselineY * commonScale,
          it.g.width * commonScale,
          it.g.height * commonScale,
        );
        ctx.restore();
      }
      x += (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale;
    }
  }, [glyph, metrics, manifest, sheet, imageCache, cacheVersion]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startBaseline: metrics.baselineY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    const dy = (e.clientY - dragRef.current.startY) / zoom;
    const nextBaseline = Math.round(dragRef.current.startBaseline + dy);
    onChange({ ...metrics, baselineY: nextBaseline });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const updateField = (key: keyof GlyphMetrics, value: number) => {
    if (!Number.isFinite(value)) return;
    onChange({ ...metrics, [key]: Math.round(value) });
  };

  const fields: Array<{
    key: keyof GlyphMetrics;
    label: string;
    hint: string;
    min: number;
    max: number;
    color: string;
  }> = [
    {
      key: 'baselineY',
      label: 'Baseline Y',
      hint: 'Lower value drops the glyph below the line (e.g. g, y, p)',
      min: -40,
      max: glyph.height + 60,
      color: 'accent-red-600',
    },
    {
      key: 'leftOffset',
      label: 'Left Offset',
      hint: 'Shifts ink left (-) or right (+) from cursor start',
      min: -80,
      max: 80,
      color: 'accent-emerald-600',
    },
    {
      key: 'advanceWidth',
      label: 'Advance Width',
      hint: 'Base horizontal step before right offset',
      min: 8,
      max: Math.max(260, glyph.width + 120),
      color: 'accent-violet-600',
    },
    {
      key: 'rightOffset',
      label: 'Right Offset',
      hint: 'Extra trailing gap (-) or space (+) after advance',
      min: -80,
      max: 80,
      color: 'accent-slate-700',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono text-xl font-bold text-slate-900">{glyph.char}</span>
            <span
              className={`rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${
                VARIANT_BADGE_CLASSES[glyph.variant] ?? 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              Variant {glyph.variant}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              {glyph.width}×{glyph.height}px
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              scale {sheet?.commonScaleFactor ?? 1}
            </span>
            {glyph.flags.map((flag) => (
              <span
                key={flag}
                className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800"
              >
                {getFlagLabel(flag)}
              </span>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onPrev}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
              title="Previous glyph (←)"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onNext}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
              title="Next glyph (→)"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="ml-1 rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid gap-6 overflow-y-auto p-5 md:grid-cols-[460px_1fr]">
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-slate-300">
              <canvas
                ref={editorCanvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="block cursor-ns-resize touch-none"
                title="Drag vertically to shift baseline"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <p className="text-slate-500">
                Drag vertically on canvas to shift baseline.
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreviewMode((m) => (m === 'redraw' ? 'orig' : 'redraw'))}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {previewMode === 'redraw' ? 'Showing: Redraw' : 'Showing: Original'}
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={showArrows}
                    onChange={(e) => setShowArrows(e.target.checked)}
                    className="accent-red-600"
                  />
                  Arrows
                </label>
              </div>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-medium text-slate-600">
                Ruled-line context (n + active + o, common scale)
              </div>
              <div className="overflow-hidden rounded-xl border border-slate-300">
                <canvas ref={contextCanvasRef} className="block" />
              </div>
            </div>
          </div>

          {/* Sliders & numeric inputs */}
          <div className="flex flex-col justify-between gap-4">
            <div className="space-y-4">
              {fields.map((f) => (
                <div key={f.key} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label className="text-sm font-medium text-slate-800">{f.label}</label>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        value={metrics[f.key]}
                        onChange={(e) => updateField(f.key, parseInt(e.target.value, 10))}
                        className="w-20 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                      <span className="font-mono text-xs text-slate-500">px</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={f.min}
                    max={f.max}
                    step={1}
                    value={metrics[f.key]}
                    onChange={(e) => updateField(f.key, parseInt(e.target.value, 10))}
                    className={`w-full ${f.color}`}
                  />
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>{f.hint}</span>
                    <span className="shrink-0 whitespace-nowrap font-mono">default {glyph[f.key]}</span>
                  </div>
                </div>
              ))}

              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-600">
                Total step:{' '}
                <span className="font-semibold text-slate-900">
                  {metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset} px
                </span>{' '}
                (raw PNG space) ·{' '}
                <span className="font-semibold text-slate-900">
                  {Math.round(
                    (metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset) *
                      (sheet?.commonScaleFactor ?? 1),
                  )}{' '}
                  px
                </span>{' '}
                (normalized)
              </div>

              {onToggleReverseStroke && orientedCenterline && orientedCenterline.strokes.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">
                      Stroke Directions ({orientedCenterline.strokes.length})
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      Green=start · Ring=end
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {orientedCenterline.strokes.map((stroke, idx) => {
                      const color = STROKE_COLORS[idx % STROKE_COLORS.length];
                      return (
                        <div
                          key={idx}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold text-white"
                              style={{ backgroundColor: color }}
                            >
                              {idx + 1}
                            </span>
                            <span className="font-mono text-[11px] text-slate-700">
                              {stroke.directionLabel ?? 'stroke'}
                              {stroke.reversed ? ' (reversed)' : ''}
                            </span>
                          </div>
                          {!stroke.isDot && (
                            <button
                              type="button"
                              onClick={() => onToggleReverseStroke(glyph.id, idx)}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <ArrowLeftRight className="h-3 w-3" />
                              Reverse
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {onToggleFallback && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/50 px-3.5 py-2.5 text-xs text-slate-800">
                  <div>
                    <div className="font-semibold text-blue-950">Use original image (fallback)</div>
                    <div className="text-[11px] text-slate-600">
                      Skip centerline redraw for this glyph and use its normalized scanned mask.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={isFallbackOriginal}
                    onChange={onToggleFallback}
                    className="h-4 w-4 accent-blue-600"
                  />
                </label>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={onReset}
                disabled={!isModified}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset glyph
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
