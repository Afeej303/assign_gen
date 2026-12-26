import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Grid2x2, RotateCcw, Shuffle } from 'lucide-react';
import type { GlyphEntry, GlyphManifest, MetricsOverrides } from './types';
import { layoutRuledLine, VARIANT_BADGE_CLASSES } from './variantPicker';

interface RuledWordPreviewProps {
  manifest: GlyphManifest;
  overrides: MetricsOverrides;
  imageCache: Map<string, HTMLImageElement>;
  cacheVersion: number;
  onSelectGlyph: (glyph: GlyphEntry) => void;
}

export function RuledWordPreview({
  manifest,
  overrides,
  imageCache,
  cacheVersion,
  onSelectGlyph,
}: RuledWordPreviewProps) {
  const [text, setText] = useState('satisfaction');
  const [seed, setSeed] = useState(42);
  const [displayScale, setDisplayScale] = useState(0.68);
  const [spaceWidth, setSpaceWidth] = useState(44);
  const [showOverlay, setShowOverlay] = useState(false);
  const [showChecker, setShowChecker] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const layout = useMemo(
    () => layoutRuledLine(text, manifest, overrides, displayScale, spaceWidth, seed),
    [text, manifest, overrides, displayScale, spaceWidth, seed],
  );

  // Check consecutive duplicate variants per letter (assertion badge)
  const hasConsecutiveRepeat = useMemo(() => {
    const last = new Map<string, number>();
    for (const item of layout.items) {
      if (item.kind !== 'glyph' || !item.glyph) continue;
      if (last.get(item.char) === item.glyph.variant) return true;
      last.set(item.char, item.glyph.variant);
    }
    return false;
  }, [layout]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const padX = 56;
    const logicalW = Math.max(820, Math.ceil(layout.totalWidth + padX * 2));
    const logicalH = Math.max(220, Math.round(manifest.commonCapHeightPx * displayScale * 3.1));

    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    canvas.style.width = `${logicalW}px`;
    canvas.style.height = `${logicalH}px`;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, logicalW, logicalH);

    // Background: either warm ruled paper or transparency checkerboard
    if (showChecker) {
      const sq = 12;
      for (let y = 0; y < logicalH; y += sq) {
        for (let x = 0; x < logicalW; x += sq) {
          ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? '#ffffff' : '#e5e7eb';
          ctx.fillRect(x, y, sq, sq);
        }
      }
    } else {
      ctx.fillStyle = '#fcfaf4';
      ctx.fillRect(0, 0, logicalW, logicalH);
    }

    const ruleStep = Math.max(54, Math.round(manifest.commonCapHeightPx * displayScale * 1.48));
    const baselineY = Math.round(logicalH * 0.62);
    const ruleY = baselineY + 2;

    // Draw ruled notebook lines
    ctx.lineWidth = 1;
    ctx.strokeStyle = showChecker ? 'rgba(59, 130, 246, 0.35)' : 'rgba(100, 149, 237, 0.42)';
    for (let y = ruleY - ruleStep * 2; y <= logicalH; y += ruleStep) {
      if (y < 0) continue;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(logicalW, y + 0.5);
      ctx.stroke();
    }

    // Highlight active baseline slightly in paper mode
    ctx.strokeStyle = showOverlay ? 'rgba(220, 38, 38, 0.7)' : 'rgba(59, 130, 246, 0.55)';
    ctx.lineWidth = showOverlay ? 1.25 : 1;
    ctx.beginPath();
    ctx.moveTo(0, (showOverlay ? baselineY : ruleY) + 0.5);
    ctx.lineTo(logicalW, (showOverlay ? baselineY : ruleY) + 0.5);
    ctx.stroke();

    // Left margin line
    if (!showChecker) {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(32.5, 0);
      ctx.lineTo(32.5, logicalH);
      ctx.stroke();
    }

    const startX = Math.max(padX, (logicalW - layout.totalWidth) * 0.5);

    for (const item of layout.items) {
      const penX = startX + item.x;
      if (item.kind === 'missing') {
        ctx.save();
        ctx.strokeStyle = '#dc2626';
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(penX + 2, baselineY - 40 * displayScale, item.advance - 4, 40 * displayScale);
        ctx.fillStyle = '#dc2626';
        ctx.font = '12px monospace';
        ctx.fillText('?', penX + item.advance * 0.35, baselineY - 14 * displayScale);
        ctx.restore();
        continue;
      }

      if (item.kind !== 'glyph' || !item.glyph || !item.metrics || !item.sheet) continue;

      const scale = item.sheet.commonScaleFactor * displayScale;
      const drawX = penX + item.metrics.leftOffset * scale;
      const drawY = baselineY - item.metrics.baselineY * scale;
      const drawW = item.glyph.width * scale;
      const drawH = item.glyph.height * scale;

      if (showOverlay) {
        // Advance width column
        ctx.fillStyle = 'rgba(30, 58, 138, 0.045)';
        ctx.fillRect(penX, baselineY - ruleStep * 1.15, item.advance, ruleStep * 1.6);
        ctx.strokeStyle = 'rgba(30, 58, 138, 0.3)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(penX + 0.5, baselineY - ruleStep * 1.15);
        ctx.lineTo(penX + 0.5, baselineY + ruleStep * 0.45);
        ctx.stroke();
        ctx.setLineDash([]);

        // PNG bounding box
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.7)';
        ctx.lineWidth = 1;
        ctx.strokeRect(drawX, drawY, drawW, drawH);

        // Baseline anchor dot
        ctx.fillStyle = '#dc2626';
        ctx.beginPath();
        ctx.arc(penX, baselineY, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      const img = imageCache.get(item.glyph.id);
      if (img && img.complete) {
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
      }
    }
  }, [layout, manifest, displayScale, showOverlay, showChecker, imageCache, cacheVersion]);

  const placedGlyphs = layout.items.filter((it) => it.kind === 'glyph' && it.glyph);

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Ruled-Line Preview</h2>
          <p className="text-xs text-slate-500">
            Single common scale ({Math.round(displayScale * 100)}%) across all 4 sheets · never uses the same variant twice in a row for a letter
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSeed((s) => s + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 active:scale-[0.99]"
          >
            <Shuffle className="h-3.5 w-3.5" />
            Re-roll variants
          </button>
          <button
            type="button"
            onClick={() => setShowOverlay((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              showOverlay
                ? 'border-blue-600 bg-blue-50 text-blue-700'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            Metrics overlay
          </button>
          <button
            type="button"
            onClick={() => setShowChecker((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              showChecker
                ? 'border-slate-700 bg-slate-800 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            Transparency
          </button>
        </div>
      </div>

      {/* Controls row */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3">
        <div className="flex min-w-[240px] flex-1 items-center gap-2">
          <label htmlFor="preview-text" className="text-xs font-medium text-slate-600">
            Text
          </label>
          <input
            id="preview-text"
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full max-w-md rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
            placeholder="satisfaction"
          />
          {text !== 'satisfaction' && (
            <button
              type="button"
              onClick={() => setText('satisfaction')}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
              title="Reset to satisfaction"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-600">
          <span className="font-medium">Common scale</span>
          <input
            type="range"
            min={0.35}
            max={1.2}
            step={0.01}
            value={displayScale}
            onChange={(e) => setDisplayScale(parseFloat(e.target.value))}
            className="w-28 accent-blue-700"
          />
          <span className="w-10 font-mono text-slate-800">{Math.round(displayScale * 100)}%</span>
        </label>

        <label className="flex items-center gap-2 text-xs text-slate-600">
          <span className="font-medium">Space width</span>
          <input
            type="range"
            min={16}
            max={96}
            step={2}
            value={spaceWidth}
            onChange={(e) => setSpaceWidth(parseInt(e.target.value, 10))}
            className="w-24 accent-blue-700"
          />
          <span className="w-10 font-mono text-slate-800">{spaceWidth}px</span>
        </label>
      </div>

      {/* Canvas */}
      <div className="overflow-x-auto bg-slate-100/70 p-4">
        <div className="mx-auto w-fit overflow-hidden rounded-lg border border-slate-300/80 shadow-sm">
          <canvas ref={canvasRef} className="block" />
        </div>
      </div>

      {/* Variant sequence strip */}
      <div className="border-t border-slate-200 px-5 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-600">
            Chosen variant sequence (click any letter to tune its baseline, offsets, or advance width)
          </span>
          <span
            className={`text-xs font-mono ${
              hasConsecutiveRepeat ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {hasConsecutiveRepeat ? 'Repeat detected' : 'No consecutive repeats'}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {placedGlyphs.map((item, idx) => {
            const g = item.glyph!;
            return (
              <button
                key={`${g.id}-${idx}`}
                type="button"
                onClick={() => onSelectGlyph(g)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-xs transition hover:brightness-95 ${
                  VARIANT_BADGE_CLASSES[g.variant] ?? 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
                title={`Edit ${g.char} (Variant ${g.variant})`}
              >
                <span className="font-semibold">{g.char}</span>
                <span className="opacity-75">v{g.variant}</span>
              </button>
            );
          })}
          {layout.items
            .filter((it) => it.kind === 'missing')
            .map((it, idx) => (
              <span
                key={`miss-${idx}`}
                className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2 py-1 font-mono text-xs text-red-700"
              >
                {it.char} missing
              </span>
            ))}
        </div>
      </div>
    </section>
  );
}
