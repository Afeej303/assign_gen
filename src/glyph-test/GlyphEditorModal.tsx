import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react';
import type { GlyphEntry, GlyphManifest, GlyphMetrics } from './types';
import { getFlagLabel, VARIANT_BADGE_CLASSES } from './variantPicker';

interface GlyphEditorModalProps {
  glyph: GlyphEntry;
  manifest: GlyphManifest;
  metrics: GlyphMetrics;
  isModified: boolean;
  imageCache: Map<string, HTMLImageElement>;
  cacheVersion: number;
  onChange: (next: GlyphMetrics) => void;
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
  imageCache,
  cacheVersion,
  onChange,
  onReset,
  onPrev,
  onNext,
  onClose,
}: GlyphEditorModalProps) {
  const editorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contextCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ startY: number; startBaseline: number } | null>(null);

  const sheet = manifest.sheets[glyph.sheetId];
  const zoom = 2.1;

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
    if (img && img.complete) {
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
    }

    ctx.fillStyle = '#dc2626';
    ctx.font = 'bold 10px monospace';
    ctx.fillText(`baseline (${metrics.baselineY}px)`, 8, baseY - 6);
  }, [glyph, metrics, imageCache, cacheVersion]);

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
            <p className="text-[11px] text-slate-500">
              Tip: drag vertically on the checkerboard above to shift the glyph against the red baseline.
            </p>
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
