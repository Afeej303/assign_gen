import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, RotateCcw } from 'lucide-react';
import {
  applyStrokeDirections,
  auditGlyphTopology,
  computeMeanNormalizedOHeight,
  computeMeanNormalizedOWidth,
  computePairInkAdvanceNorm,
  getCenterlineGlyphCanvas,
  getGlyphCenterline,
  getGlyphInkProfile,
  getRawGlyphCenterline,
  rasterizeCenterlineAlpha,
  smoothPixelKinks,
  strokeWidthFromORatio,
  type GlyphTopologyAudit,
} from './centerlineEngine';
import {
  buildVariantMap,
  createGlyphRng,
  pickNonRepeatingVariant,
  VARIANT_BADGE_CLASSES,
} from './variantPicker';
import type {
  GlyphCategory,
  GlyphEntry,
  GlyphManifest,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
  StrokeEditsMap,
} from './types';

interface CenterlineContactSheetProps {
  manifest: GlyphManifest;
  imageCache: Map<string, HTMLImageElement>;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  cacheVersion: number;
  strokeWidth: number;
  strokeToORatio: number;
  smoothing: number;
  pressureStrength: number;
  taperStrength: number;
  taperLengthPct: number;
  fallbackIds: Set<string>;
  onChangeStrokeWidth: (next: number, ratio: number) => void;
  onChangeSmoothing: (next: number) => void;
  onChangePressureStrength: (next: number) => void;
  onChangeTaperStrength: (next: number) => void;
  onChangeTaperLengthPct: (next: number) => void;
  onToggleFallback: (glyphId: string) => void;
  onFallbackAllFlagged?: (ids: string[]) => void;
  onClearAllFallbacks?: () => void;
  onSelectGlyph: (glyph: GlyphEntry) => void;
}

const DEFAULT_INK = '#1B2A4A';
const PRESSURE_SHOWCASE_CHARS = ['a', 'e', 'o', 'g', 't'] as const;
const TAPER_SHOWCASE_CHARS = ['n', 'a', 'r', 'y'] as const;
const JOINT_SHOWCASE_CHARS = ['a', 'm', 'n', 'r'] as const;
const INTERNAL_TAPER_LEVELS = [0, 0.35, 0.7] as const;
const PRESSURE_LEVELS = [0, 0.5, 1.0] as const;
const ARROW_COLORS = ['#dc2626', '#2563eb', '#059669', '#9333ea', '#d97706', '#0891b2'];

const CATEGORIES: Array<{ id: 'all' | GlyphCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'upper', label: 'A–Z' },
  { id: 'lower', label: 'a–z' },
  { id: 'digit', label: '0–9' },
  { id: 'punct', label: 'Punct' },
  { id: 'sym', label: 'Sym' },
];

function JointDiagramCanvas({
  glyph,
  img,
  centerlines,
  reversedStrokes,
  strokeEdits,
  showRaw,
  boxW = 196,
  boxH = 166,
}: {
  glyph: GlyphEntry;
  img: HTMLImageElement | undefined;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  showRaw: boolean;
  boxW?: number;
  boxH?: number;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(boxW * dpr);
    canvas.height = Math.round(boxH * dpr);
    canvas.style.width = `${boxW}px`;
    canvas.style.height = `${boxH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FAF6EC';
    ctx.fillRect(0, 0, boxW, boxH);

    const extracted = showRaw
      ? getRawGlyphCenterline(glyph, img, centerlines)
      : getGlyphCenterline(glyph, img, centerlines, strokeEdits);
    if (!extracted) return;

    const oriented =
      !showRaw && strokeEdits?.[glyph.id]
        ? extracted
        : applyStrokeDirections(extracted, reversedStrokes[glyph.id]);
    const padX = 36;
    const padY = 26;
    const scale = Math.min(
      (boxW - padX * 2) / Math.max(1, extracted.width),
      (boxH - padY * 2) / Math.max(1, extracted.height)
    );
    const ox = (boxW - extracted.width * scale) * 0.5;
    const oy = (boxH - extracted.height * scale) * 0.5;

    // Ghosted original ink silhouette behind colored strokes
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.drawImage(img, ox, oy, extracted.width * scale, extracted.height * scale);
      ctx.restore();
    }

    // Draw each stroke in a distinct high-contrast color
    const labels: Array<{ x: number; y: number; text: string; isFree: boolean; color: string }> = [];
    for (let si = 0; si < oriented.strokes.length; si++) {
      const st = oriented.strokes[si];
      const color = ARROW_COLORS[si % ARROW_COLORS.length];
      if (st.points.length === 0) continue;
      if (st.isDot || st.points.length === 1) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(ox + st.points[0].x * scale, oy + st.points[0].y * scale, 4, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      ctx.strokeStyle = color;
      ctx.lineWidth = st.length <= 4.5 ? 4.5 : 3.0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(ox + st.points[0].x * scale, oy + st.points[0].y * scale);
      for (let i = 1; i < st.points.length; i++) {
        ctx.lineTo(ox + st.points[i].x * scale, oy + st.points[i].y * scale);
      }
      ctx.stroke();

      if (!st.closed) {
        const p0 = st.points[0];
        const p1 = st.points[st.points.length - 1];
        labels.push({
          x: ox + p0.x * scale,
          y: oy + p0.y * scale,
          text: st.freeStart ? 'free' : 'junction',
          isFree: st.freeStart,
          color,
        });
        labels.push({
          x: ox + p1.x * scale,
          y: oy + p1.y * scale,
          text: st.freeEnd ? 'free' : 'junction',
          isFree: st.freeEnd,
          color,
        });
      }
    }

    // Draw endpoint markers
    for (const lb of labels) {
      if (lb.isFree) {
        ctx.fillStyle = '#16a34a';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(lb.x, lb.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = '#d97706';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.fillRect(lb.x - 4, lb.y - 4, 8, 8);
        ctx.strokeRect(lb.x - 4, lb.y - 4, 8, 8);
      }
    }

    // De-duplicate nearby identical "junction" badges so labels stay crisp and legible
    const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    // Show "junction" labels first so they always win space, then "free" labels
    const ordered = [...labels].sort((a, b) => Number(a.isFree) - Number(b.isFree));
    for (const lb of ordered) {
      const tw = ctx.measureText(lb.text).width + 6;
      const th = 12;
      // Pick best radial offset that doesn't collide
      const offsets: Array<[number, number]> = [
        [lb.x < boxW * 0.5 ? -tw - 7 : 7, -6],
        [lb.x < boxW * 0.5 ? -tw - 7 : 7, 8],
        [7, -14],
        [-tw - 7, -14],
        [7, 14],
        [-tw - 7, 14],
        [-tw * 0.5, -18],
        [-tw * 0.5, 18],
      ];
      let chosenX = lb.x + 7;
      let chosenY = lb.y - th * 0.5;
      for (const [dx, dy] of offsets) {
        const bx = Math.max(2, Math.min(boxW - tw - 2, lb.x + dx));
        const by = Math.max(2, Math.min(boxH - th - 2, lb.y + dy - th * 0.5));
        const hits = placedBoxes.some(
          (p) => !(bx + tw + 1 < p.x || bx > p.x + p.w + 1 || by + th + 1 < p.y || by > p.y + p.h + 1)
        );
        if (!hits) {
          chosenX = bx;
          chosenY = by;
          break;
        }
      }
      // Skip duplicate "junction" label right on top of same point
      const nearSame = placedBoxes.some(
        (p) => Math.abs(chosenX - p.x) < 12 && Math.abs(chosenY - p.y) < 10
      );
      if (nearSame && !lb.isFree) continue;

      placedBoxes.push({ x: chosenX, y: chosenY, w: tw, h: th });

      ctx.strokeStyle = lb.isFree ? 'rgba(22,163,74,0.45)' : 'rgba(217,119,6,0.55)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(lb.x, lb.y);
      ctx.lineTo(chosenX + tw * 0.5, chosenY + th * 0.5);
      ctx.stroke();

      ctx.fillStyle = lb.isFree ? '#dcfce7' : '#fef3c7';
      ctx.strokeStyle = lb.isFree ? '#16a34a' : '#d97706';
      ctx.lineWidth = 0.9;
      ctx.fillRect(chosenX, chosenY, tw, th);
      ctx.strokeRect(chosenX, chosenY, tw, th);

      ctx.fillStyle = lb.isFree ? '#14532d' : '#78350f';
      ctx.textAlign = 'left';
      ctx.fillText(lb.text, chosenX + 3, chosenY + th * 0.5 + 0.5);
    }
  }, [glyph, img, centerlines, reversedStrokes, strokeEdits, showRaw, boxW, boxH]);

  return (
    <canvas
      ref={ref}
      className="block rounded-md border border-slate-200 bg-[#FAF6EC]"
    />
  );
}

function InternalTaperRowCanvas({
  word,
  manifest,
  imageCache,
  centerlines,
  reversedStrokes,
  strokeEdits,
  strokeWidth,
  smoothing,
  pressureStrength,
  taperStrength,
  taperLengthPct,
  onMeasured,
}: {
  word: string;
  manifest: GlyphManifest;
  imageCache: Map<string, HTMLImageElement>;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  strokeWidth: number;
  smoothing: number;
  pressureStrength: number;
  taperStrength: number;
  taperLengthPct: number;
  onMeasured?: (rnGapPx: number | null, avgGapPx: number | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const boxW = 680;
    const boxH = 148;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(boxW * dpr);
    canvas.style.width = `${boxW}px`;
    canvas.height = Math.round(boxH * dpr);
    canvas.style.height = `${boxH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FAF6EC';
    ctx.fillRect(0, 0, boxW, boxH);

    // Notebook rule line with generous ascender headroom so t and l never clip
    const baselineY = 114;
    ctx.strokeStyle = '#B8CBE0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baselineY + 2);
    ctx.lineTo(boxW, baselineY + 2);
    ctx.stroke();

    const variantMap = buildVariantMap(manifest);
    const lastByChar = new Map<string, number>();
    const rng = createGlyphRng(42 * 7919 + 13);
    const meanOWidthNorm = computeMeanNormalizedOWidth(manifest);
    const targetLetterGapNorm = 0.15 * meanOWidthNorm;
    const minLetterGapNorm = Math.max(3.5, targetLetterGapNorm * 0.42);
    const glyphScale = 0.96;

    const chars = Array.from(word);
    const picked: GlyphEntry[] = [];
    for (const ch of chars) {
      const g = pickNonRepeatingVariant(ch, variantMap, lastByChar, rng);
      if (g) picked.push(g);
    }

    const drawPositions: number[] = [];
    let rnGap: number | null = null;
    const normalGaps: number[] = [];

    for (let i = 0; i < picked.length; i++) {
      const g = picked[i];
      const sheetScaleFactor = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
      const img = imageCache.get(g.id);
      const prof = getGlyphInkProfile(
        g,
        img,
        g.baselineY,
        sheetScaleFactor,
        strokeWidth / sheetScaleFactor,
        smoothing,
        pressureStrength,
        centerlines,
        false,
        reversedStrokes,
        taperStrength,
        taperLengthPct,
        strokeEdits
      );
      if (i === 0) {
        drawPositions.push(-prof.minInkX);
      } else {
        const prevG = picked[i - 1];
        const prevSsf = manifest.sheets[prevG.sheetId]?.commonScaleFactor ?? 1;
        const prevProf = getGlyphInkProfile(
          prevG,
          imageCache.get(prevG.id),
          prevG.baselineY,
          prevSsf,
          strokeWidth / prevSsf,
          smoothing,
          pressureStrength,
          centerlines,
          false,
          reversedStrokes,
          taperStrength,
          taperLengthPct,
          strokeEdits
        );
        const delta = computePairInkAdvanceNorm(
          prevG.char,
          prevProf,
          g.char,
          prof,
          targetLetterGapNorm,
          meanOWidthNorm,
          minLetterGapNorm
        );
        drawPositions.push(drawPositions[i - 1] + delta);

        // Compute true closest row-by-row ink gap between prevG and g
        let minDist = Infinity;
        for (let b = 0; b < prof.rows; b++) {
          const bL = prof.left[b];
          const aR = prevProf.right[b];
          if (Number.isFinite(bL) && Number.isFinite(aR)) {
            const gap = delta + bL - aR;
            if (gap < minDist) minDist = gap;
          }
        }
        if (Number.isFinite(minDist)) {
          if (prevG.char === 'r' && g.char === 'n') rnGap = minDist;
          else normalGaps.push(minDist);
        }
      }
    }

    const totalNormW =
      picked.length > 0
        ? (() => {
            const last = picked[picked.length - 1];
            const lastSsf = manifest.sheets[last.sheetId]?.commonScaleFactor ?? 1;
            return drawPositions[drawPositions.length - 1] + last.width * lastSsf;
          })()
        : 0;
    const startX = Math.max(24, (boxW - totalNormW * glyphScale) * 0.5);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    for (let i = 0; i < picked.length; i++) {
      const g = picked[i];
      const img = imageCache.get(g.id);
      const sheetScaleFactor = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
      const src = getCenterlineGlyphCanvas(
        g,
        img,
        strokeWidth / sheetScaleFactor,
        smoothing,
        pressureStrength,
        DEFAULT_INK,
        centerlines,
        false,
        reversedStrokes,
        taperStrength,
        taperLengthPct,
        false,
        strokeEdits
      );
      const scale = sheetScaleFactor * glyphScale;
      const dx = startX + drawPositions[i] * glyphScale;
      const dy = baselineY - g.baselineY * scale;
      ctx.drawImage(src, dx, dy, g.width * scale, g.height * scale);
    }

    if (onMeasured) {
      const avg =
        normalGaps.length > 0
          ? normalGaps.reduce((a, b) => a + b, 0) / normalGaps.length
          : null;
      onMeasured(rnGap, avg);
    }
  }, [
    word,
    manifest,
    imageCache,
    centerlines,
    reversedStrokes,
    strokeEdits,
    strokeWidth,
    smoothing,
    pressureStrength,
    taperStrength,
    taperLengthPct,
    onMeasured,
  ]);

  return (
    <canvas
      ref={ref}
      className="block max-w-full rounded-md border border-slate-200 bg-[#FAF6EC]"
    />
  );
}

function ShowcaseCanvas({
  glyph,
  img,
  centerlines,
  reversedStrokes,
  strokeEdits,
  targetWidthOnSheet,
  smoothing,
  pressure,
  taperStrength,
  taperLengthPct,
  legacyJointMode = false,
  showArrows,
  boxW = 92,
  boxH = 104,
}: {
  glyph: GlyphEntry;
  img: HTMLImageElement | undefined;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  targetWidthOnSheet: number;
  smoothing: number;
  pressure: number;
  taperStrength: number;
  taperLengthPct: number;
  legacyJointMode?: boolean;
  showArrows: boolean;
  boxW?: number;
  boxH?: number;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(boxW * dpr);
    canvas.height = Math.round(boxH * dpr);
    canvas.style.width = `${boxW}px`;
    canvas.style.height = `${boxH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FAF6EC';
    ctx.fillRect(0, 0, boxW, boxH);

    const src = getCenterlineGlyphCanvas(
      glyph,
      img,
      targetWidthOnSheet,
      smoothing,
      pressure,
      DEFAULT_INK,
      centerlines,
      false,
      reversedStrokes,
      taperStrength,
      taperLengthPct,
      legacyJointMode,
      strokeEdits
    );

    const pad = 8;
    const scale = Math.min((boxW - pad * 2) / Math.max(1, src.width), (boxH - pad * 2) / Math.max(1, src.height));
    const dw = src.width * scale;
    const dh = src.height * scale;
    const dx = (boxW - dw) * 0.5;
    const dy = (boxH - dh) * 0.5;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, dx, dy, dw, dh);

    if (showArrows) {
      const raw = legacyJointMode
        ? getRawGlyphCenterline(glyph, img, centerlines)
        : getGlyphCenterline(glyph, img, centerlines, strokeEdits);
      if (raw) {
        const oriented =
          !legacyJointMode && strokeEdits?.[glyph.id]
            ? raw
            : applyStrokeDirections(raw, reversedStrokes[glyph.id]);
        ctx.save();
        for (let si = 0; si < oriented.strokes.length; si++) {
          const st = smoothPixelKinks(oriented.strokes[si], smoothing);
          if (st.isDot || st.points.length < 2) continue;
          const color = ARROW_COLORS[si % ARROW_COLORS.length];
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.1;
          ctx.globalAlpha = 0.72;
          ctx.beginPath();
          ctx.moveTo(dx + st.points[0].x * scale, dy + st.points[0].y * scale);
          for (let i = 1; i < st.points.length; i++) {
            ctx.lineTo(dx + st.points[i].x * scale, dy + st.points[i].y * scale);
          }
          ctx.stroke();

          // Midpoint arrow showing inferred direction
          const midIdx = Math.floor(st.points.length * 0.48);
          const pA = st.points[Math.max(0, midIdx - 1)];
          const pB = st.points[Math.min(st.points.length - 1, midIdx + 1)];
          const angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
          const ax = dx + st.points[midIdx].x * scale;
          const ay = dy + st.points[midIdx].y * scale;
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.9;
          ctx.save();
          ctx.translate(ax, ay);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.moveTo(4, 0);
          ctx.lineTo(-3, -2.6);
          ctx.lineTo(-3, 2.6);
          ctx.closePath();
          ctx.fill();
          ctx.restore();

          // Start dot
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#16a34a';
          ctx.beginPath();
          ctx.arc(dx + st.points[0].x * scale, dy + st.points[0].y * scale, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
  }, [glyph, img, centerlines, reversedStrokes, strokeEdits, targetWidthOnSheet, smoothing, pressure, taperStrength, taperLengthPct, legacyJointMode, showArrows, boxW, boxH]);

  return (
    <canvas
      ref={ref}
      className="block rounded-md border border-slate-200 bg-[#FAF6EC]"
    />
  );
}

function PairTileCanvas({
  glyph,
  img,
  centerlines,
  reversedStrokes,
  strokeEdits,
  targetWidthOnSheet,
  smoothing,
  pressureStrength,
  taperStrength,
  taperLengthPct,
  mode,
  bgMode,
  highlightFallback,
}: {
  glyph: GlyphEntry;
  img: HTMLImageElement | undefined;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  targetWidthOnSheet: number;
  smoothing: number;
  pressureStrength: number;
  taperStrength: number;
  taperLengthPct: number;
  mode: 'orig' | 'redraw';
  bgMode: 'paper' | 'checker';
  highlightFallback: boolean;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

    const boxW = 68;
    const boxH = 72;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(boxW * dpr);
    canvas.height = Math.round(boxH * dpr);
    canvas.style.width = `${boxW}px`;
    canvas.style.height = `${boxH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, boxW, boxH);

    const src = getCenterlineGlyphCanvas(
      glyph,
      img,
      targetWidthOnSheet,
      smoothing,
      pressureStrength,
      DEFAULT_INK,
      centerlines,
      mode === 'orig',
      reversedStrokes,
      taperStrength,
      taperLengthPct,
      false,
      strokeEdits
    );

    const pad = 6;
    const scale = Math.min((boxW - pad * 2) / Math.max(1, src.width), (boxH - pad * 2) / Math.max(1, src.height));
    const dw = src.width * scale;
    const dh = src.height * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, (boxW - dw) * 0.5, (boxH - dh) * 0.5, dw, dh);
  }, [glyph, img, centerlines, reversedStrokes, strokeEdits, targetWidthOnSheet, smoothing, pressureStrength, taperStrength, taperLengthPct, mode]);

  return (
    <div
      className={`relative flex h-[72px] w-[68px] items-center justify-center overflow-hidden rounded border ${
        highlightFallback ? 'border-blue-400 ring-1 ring-blue-200' : 'border-slate-200'
      } ${
        bgMode === 'paper'
          ? 'bg-[#FAF6EC]'
          : 'bg-[conic-gradient(#e2e8f0_90deg,#ffffff_90deg_180deg,#e2e8f0_180deg_270deg,#ffffff_270deg)] bg-[length:8px_8px]'
      }`}
    >
      <canvas ref={ref} className="block" />
      <span className="pointer-events-none absolute bottom-0.5 left-1 font-mono text-[8px] uppercase tracking-tight text-slate-400">
        {mode === 'orig' ? 'orig' : 'draw'}
      </span>
    </div>
  );
}

function ContactSheetTile({
  glyph,
  img,
  centerlines,
  reversedStrokes,
  strokeEdits,
  targetWidthOnSheet,
  smoothing,
  pressureStrength,
  taperStrength,
  taperLengthPct,
  audit,
  isFallback,
  hasDot,
  hasReversedStroke,
  hasStrokeEdit,
  bgMode,
  onToggleFallback,
  onSelectGlyph,
}: {
  glyph: GlyphEntry;
  img: HTMLImageElement | undefined;
  centerlines: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  targetWidthOnSheet: number;
  smoothing: number;
  pressureStrength: number;
  taperStrength: number;
  taperLengthPct: number;
  audit: GlyphTopologyAudit | undefined;
  isFallback: boolean;
  hasDot: boolean;
  hasReversedStroke: boolean;
  hasStrokeEdit: boolean;
  bgMode: 'paper' | 'checker';
  onToggleFallback: (glyphId: string) => void;
  onSelectGlyph: (glyph: GlyphEntry) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '220px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const flagged = Boolean(audit?.flagged);

  return (
    <div
      ref={containerRef}
      className={`flex flex-col rounded-lg border p-2 transition ${
        isFallback
          ? 'border-blue-400 bg-blue-50/40'
          : flagged
            ? 'border-amber-400 bg-amber-50/40'
            : 'border-slate-200 bg-white'
      }`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => onSelectGlyph(glyph)}
          title="Edit metrics, view direction arrows, or reverse strokes"
          className="flex items-center gap-1 text-left hover:underline cursor-pointer"
        >
          <span className="font-mono text-xs font-bold text-slate-900">{glyph.char}</span>
          <span
            className={`rounded border px-1 py-0 font-mono text-[9px] font-medium ${
              VARIANT_BADGE_CLASSES[glyph.variant] ?? 'border-slate-200 bg-slate-100 text-slate-600'
            }`}
          >
            v{glyph.variant}
          </span>
        </button>
        <div className="flex items-center gap-0.5">
          {hasStrokeEdit && (
            <span className="rounded bg-blue-100 px-1 py-0 font-mono text-[9px] font-semibold text-blue-800">
              edit
            </span>
          )}
          {hasReversedStroke && (
            <span className="rounded bg-indigo-100 px-1 py-0 font-mono text-[9px] text-indigo-800">
              rev
            </span>
          )}
          {hasDot && (
            <span className="rounded bg-slate-100 px-1 py-0 font-mono text-[9px] text-slate-600">
              dot
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center justify-center gap-1">
        {visible ? (
          <>
            <PairTileCanvas
              glyph={glyph}
              img={img}
              centerlines={centerlines}
              reversedStrokes={reversedStrokes}
              strokeEdits={strokeEdits}
              targetWidthOnSheet={targetWidthOnSheet}
              smoothing={smoothing}
              pressureStrength={pressureStrength}
              taperStrength={taperStrength}
              taperLengthPct={taperLengthPct}
              mode="orig"
              bgMode={bgMode}
              highlightFallback={isFallback}
            />
            <PairTileCanvas
              glyph={glyph}
              img={img}
              centerlines={centerlines}
              reversedStrokes={reversedStrokes}
              strokeEdits={strokeEdits}
              targetWidthOnSheet={targetWidthOnSheet}
              smoothing={smoothing}
              pressureStrength={pressureStrength}
              taperStrength={taperStrength}
              taperLengthPct={taperLengthPct}
              mode="redraw"
              bgMode={bgMode}
              highlightFallback={false}
            />
          </>
        ) : (
          <div className="h-[72px] w-[140px] rounded border border-slate-100 bg-slate-50" />
        )}
      </div>

      <div className="mt-1.5 flex min-h-[16px] flex-wrap items-center justify-between gap-1">
        {flagged ? (
          <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 py-0 font-mono text-[9px] font-semibold text-amber-900">
            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
            {audit?.reasons.join(', ')}
          </span>
        ) : audit ? (
          <span className="font-mono text-[9px] text-slate-400">
            {audit.origParts}p · {audit.origHoles}h ok
          </span>
        ) : (
          <span className="font-mono text-[9px] text-slate-300">checking…</span>
        )}
      </div>

      <button
        type="button"
        onClick={() => onToggleFallback(glyph.id)}
        className={`mt-1.5 inline-flex w-full items-center justify-center gap-1 rounded border px-1.5 py-1 text-[10px] font-medium transition cursor-pointer ${
          isFallback
            ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        {isFallback && <Check className="h-2.5 w-2.5" />}
        {isFallback ? 'Using original' : 'Use original'}
      </button>
    </div>
  );
}

export function CenterlineContactSheet({
  manifest,
  imageCache,
  centerlines,
  reversedStrokes,
  strokeEdits,
  cacheVersion,
  strokeWidth,
  strokeToORatio,
  smoothing,
  pressureStrength,
  taperStrength,
  taperLengthPct,
  fallbackIds,
  onChangeStrokeWidth,
  onChangeSmoothing,
  onChangePressureStrength,
  onChangeTaperStrength,
  onChangeTaperLengthPct,
  onToggleFallback,
  onFallbackAllFlagged,
  onClearAllFallbacks,
  onSelectGlyph,
}: CenterlineContactSheetProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'flagged' | 'fallback' | 'dots'>('all');
  const [variantFilter, setVariantFilter] = useState<'all' | number>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | GlyphCategory>('all');
  const [bgMode, setBgMode] = useState<'paper' | 'checker'>('paper');
  const [showcaseVariant, setShowcaseVariant] = useState<number>(1);
  const [showcaseArrows, setShowcaseArrows] = useState<boolean>(false);
  const [taperVariant, setTaperVariant] = useState<number>(1);
  const [taperArrows, setTaperArrows] = useState<boolean>(false);
  const [jointVariant, setJointVariant] = useState<number>(1);
  const [jointDiagRaw, setJointDiagRaw] = useState<boolean>(true);
  const [internalGapStats, setInternalGapStats] = useState<{ rn: number | null; avg: number | null }>({
    rn: null,
    avg: null,
  });
  const [audits, setAudits] = useState<Map<string, GlyphTopologyAudit>>(() => new Map());
  const [auditProgress, setAuditProgress] = useState(0);

  const meanOHeight = useMemo(() => computeMeanNormalizedOHeight(manifest), [manifest]);

  const showcaseGlyphs = useMemo(() => {
    const out: GlyphEntry[] = [];
    for (const ch of PRESSURE_SHOWCASE_CHARS) {
      const g = manifest.glyphs.find((item) => item.char === ch && item.variant === showcaseVariant);
      if (g) out.push(g);
    }
    return out;
  }, [manifest, showcaseVariant]);

  const taperGlyphs = useMemo(() => {
    const out: GlyphEntry[] = [];
    for (const ch of TAPER_SHOWCASE_CHARS) {
      const g = manifest.glyphs.find((item) => item.char === ch && item.variant === taperVariant);
      if (g) out.push(g);
    }
    return out;
  }, [manifest, taperVariant]);

  const jointGlyphs = useMemo(() => {
    const out: GlyphEntry[] = [];
    for (const ch of JOINT_SHOWCASE_CHARS) {
      const g = manifest.glyphs.find((item) => item.char === ch && item.variant === jointVariant);
      if (g) out.push(g);
    }
    return out;
  }, [manifest, jointVariant]);

  useEffect(() => {
    let cancelled = false;
    const nextMap = new Map<string, GlyphTopologyAudit>();
    const list = manifest.glyphs;
    let index = 0;

    setAudits(new Map());
    setAuditProgress(0);

    const step = () => {
      if (cancelled) return;
      const end = Math.min(list.length, index + 24);
      for (; index < end; index++) {
        const g = list[index];
        const img = imageCache.get(g.id);
        const extracted = getGlyphCenterline(g, img, centerlines, strokeEdits);
        if (!extracted) continue;
        const sheetScale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
        const targetOnSheet = strokeWidth / sheetScale;
        const alpha = rasterizeCenterlineAlpha(
          extracted,
          targetOnSheet,
          smoothing,
          pressureStrength,
          strokeEdits?.[g.id] ? undefined : reversedStrokes[g.id],
          taperStrength,
          taperLengthPct
        );
        nextMap.set(g.id, auditGlyphTopology(extracted, alpha));
      }

      setAuditProgress(index);
      if (index < list.length) {
        window.requestAnimationFrame(step);
      } else {
        setAudits(new Map(nextMap));
      }
    };

    const timer = window.setTimeout(() => window.requestAnimationFrame(step), 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [manifest, imageCache, centerlines, cacheVersion, strokeWidth, smoothing, pressureStrength, taperStrength, taperLengthPct, reversedStrokes, strokeEdits]);

  const dotGlyphIds = useMemo(() => {
    const set = new Set<string>();
    for (const g of manifest.glyphs) {
      const pre = centerlines.get(g.id);
      if (pre?.strokes.some((s) => s.isDot)) set.add(g.id);
    }
    return set;
  }, [manifest, centerlines]);

  const flaggedIds = useMemo(() => {
    const ids: string[] = [];
    for (const g of manifest.glyphs) {
      if (audits.get(g.id)?.flagged) ids.push(g.id);
    }
    return ids;
  }, [manifest, audits]);

  const filteredGlyphs = useMemo(() => {
    return manifest.glyphs.filter((g) => {
      if (variantFilter !== 'all' && g.variant !== variantFilter) return false;
      if (categoryFilter !== 'all' && g.category !== categoryFilter) return false;
      if (filterMode === 'flagged' && !audits.get(g.id)?.flagged) return false;
      if (filterMode === 'fallback' && !fallbackIds.has(g.id)) return false;
      if (filterMode === 'dots' && !dotGlyphIds.has(g.id)) return false;
      return true;
    });
  }, [manifest, variantFilter, categoryFilter, filterMode, audits, fallbackIds, dotGlyphIds]);

  const isAuditing = auditProgress < manifest.glyphs.length;

  return (
    <div className="space-y-6">
      {/* Joint Diagnostics & Before/After (300%) for a, m, n, r */}
      <section
        id="section-joint-diagnostics"
        className="rounded-xl border border-amber-300 bg-white shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Joint Diagnostics &amp; Fix — a, m, n, r (300%)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Each stroke in a distinct color with endpoints labelled <span className="font-mono text-emerald-700">free</span> or <span className="font-mono text-amber-700">junction</span>. Fix collapses 1–4.5 px micro-bridges, continues stems through junctions, calms pressure near junctions, extends branches into parent strokes, and draws all strokes into one mask before coloring.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              {([1, 2, 3, 4] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setJointVariant(v)}
                  className={`px-2.5 py-1 font-mono text-xs transition cursor-pointer ${
                    jointVariant === v
                      ? 'bg-slate-900 font-semibold text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  v{v}
                </button>
              ))}
            </div>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              <button
                type="button"
                id="btn-joint-diag-raw"
                onClick={() => setJointDiagRaw(true)}
                className={`px-2.5 py-1 text-xs transition cursor-pointer ${
                  jointDiagRaw
                    ? 'bg-amber-600 font-semibold text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Raw strokes
              </button>
              <button
                type="button"
                id="btn-joint-diag-healed"
                onClick={() => setJointDiagRaw(false)}
                className={`px-2.5 py-1 text-xs transition cursor-pointer ${
                  !jointDiagRaw
                    ? 'bg-emerald-700 font-semibold text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Healed strokes
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-4 overflow-x-auto p-4">
          <div className="grid min-w-[820px] grid-cols-4 gap-3">
            {jointGlyphs.map((g) => (
              <div key={g.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-mono text-sm font-bold text-slate-900">
                    {g.char}{' '}
                    <span className="text-[11px] font-normal text-slate-500">v{g.variant}</span>
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {(jointDiagRaw
                      ? getRawGlyphCenterline(g, imageCache.get(g.id), centerlines)
                      : getGlyphCenterline(g, imageCache.get(g.id), centerlines, strokeEdits)
                    )?.strokes.length ?? 0}{' '}
                    strokes
                  </span>
                </div>
                <JointDiagramCanvas
                  glyph={g}
                  img={imageCache.get(g.id)}
                  centerlines={centerlines}
                  reversedStrokes={reversedStrokes}
                  strokeEdits={strokeEdits}
                  showRaw={jointDiagRaw}
                />
              </div>
            ))}
          </div>

          <div className="grid min-w-[820px] grid-cols-4 gap-3">
            {jointGlyphs.map((g) => {
              const sheetScale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
              const targetOnSheet = strokeWidth / sheetScale;
              return (
                <div key={`ba-${g.id}`} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-slate-800">
                      {g.char} v{g.variant} — 300%
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">Before / After</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([true, false] as const).map((legacy) => (
                      <div key={String(legacy)} className="flex flex-col items-center gap-1">
                        <ShowcaseCanvas
                          glyph={g}
                          img={imageCache.get(g.id)}
                          centerlines={centerlines}
                          reversedStrokes={reversedStrokes}
                          strokeEdits={strokeEdits}
                          targetWidthOnSheet={targetOnSheet}
                          smoothing={smoothing}
                          pressure={pressureStrength}
                          taperStrength={taperStrength}
                          taperLengthPct={taperLengthPct}
                          legacyJointMode={legacy}
                          showArrows={false}
                          boxW={122}
                          boxH={138}
                        />
                        <span
                          className={`font-mono text-[10px] font-medium ${
                            legacy ? 'text-amber-800' : 'text-emerald-800'
                          }`}
                        >
                          {legacy ? 'Before' : 'After'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* "internal" Taper Comparison at 0%, 35%, 70% */}
      <section
        id="section-internal-taper"
        className="rounded-xl border border-blue-200 bg-white shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              &ldquo;internal&rdquo; Taper Comparison — 0%, 35%, 70%
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Same glyph variants and exact row-by-row ink-distance spacing across all three rows. Taper length {Math.round(taperLengthPct * 100)}% (capped at 18 px), tip width never below 40%.
            </p>
          </div>
          {internalGapStats.rn !== null && (
            <div className="flex items-center gap-2 font-mono text-[11px]">
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 font-semibold text-blue-900">
                r→n gap: {internalGapStats.rn.toFixed(1)} px
              </span>
              {internalGapStats.avg !== null && (
                <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-slate-700">
                  other pairs avg: {internalGapStats.avg.toFixed(1)} px
                </span>
              )}
            </div>
          )}
        </div>
        <div className="space-y-3 overflow-x-auto p-4">
          {INTERNAL_TAPER_LEVELS.map((ts) => (
            <div key={ts} className="flex flex-wrap items-center gap-3">
              <div className="w-24 shrink-0">
                <div className="font-mono text-xs font-bold text-slate-900">
                  {Math.round(ts * 100)}%
                </div>
                <div className="text-[10px] text-slate-500">
                  {ts === 0 ? 'No taper' : ts === 0.35 ? 'Default' : 'Strong'}
                </div>
              </div>
              <InternalTaperRowCanvas
                word="internal"
                manifest={manifest}
                imageCache={imageCache}
                centerlines={centerlines}
                reversedStrokes={reversedStrokes}
                strokeEdits={strokeEdits}
                strokeWidth={strokeWidth}
                smoothing={smoothing}
                pressureStrength={pressureStrength}
                taperStrength={ts}
                taperLengthPct={taperLengthPct}
                onMeasured={
                  ts === 0.35
                    ? (rn, avg) => {
                        setInternalGapStats((prev) =>
                          prev.rn === rn && prev.avg === avg ? prev : { rn, avg }
                        );
                      }
                    : undefined
                }
              />
            </div>
          ))}
        </div>
      </section>

      {/* Pressure Strength Showcase: a, e, o, g, t at 0%, 50%, 100% */}
      <section className="rounded-xl border border-indigo-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pressure Strength Comparison (a, e, o, g, t)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Rule-based width &amp; darkness (no random noise): heavier downstrokes, start &amp; sharp-turn pools, open-end tapers. Click any letter to view arrows or reverse a stroke.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              {([1, 2, 3, 4] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setShowcaseVariant(v)}
                  className={`px-2.5 py-1 font-mono text-xs transition cursor-pointer ${
                    showcaseVariant === v
                      ? 'bg-slate-900 font-semibold text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  v{v}
                </button>
              ))}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
              <input
                type="checkbox"
                checked={showcaseArrows}
                onChange={(e) => setShowcaseArrows(e.target.checked)}
                className="accent-red-600"
              />
              Show arrows
            </label>
          </div>
        </div>

        <div className="overflow-x-auto p-4">
          <div className="grid min-w-[760px] grid-cols-5 gap-3">
            {showcaseGlyphs.map((g) => {
              const sheetScale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
              const targetOnSheet = strokeWidth / sheetScale;
              return (
                <div key={g.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectGlyph(g)}
                    className="mb-2 flex w-full items-center justify-between text-left hover:underline cursor-pointer"
                  >
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {g.char}{' '}
                      <span className="text-[11px] font-normal text-slate-500">v{g.variant}</span>
                    </span>
                    <span className="font-mono text-[10px] text-indigo-700">Arrows / Reverse →</span>
                  </button>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PRESSURE_LEVELS.map((p) => (
                      <div key={p} className="flex flex-col items-center gap-1">
                        <ShowcaseCanvas
                          glyph={g}
                          img={imageCache.get(g.id)}
                          centerlines={centerlines}
                          reversedStrokes={reversedStrokes}
                          strokeEdits={strokeEdits}
                          targetWidthOnSheet={targetOnSheet}
                          smoothing={smoothing}
                          pressure={p}
                          taperStrength={p > 0 ? taperStrength : 0}
                          taperLengthPct={taperLengthPct}
                          showArrows={showcaseArrows}
                        />
                        <span className="font-mono text-[10px] font-medium text-slate-600">
                          {Math.round(p * 100)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Tapered Open Ends Showcase: 300% view of n, a, r, y 0% vs active */}
      <section
        id="section-taper-showcase"
        className="rounded-xl border border-emerald-200 bg-white shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Tapered Open Ends — 300% Comparison (n, a, r, y)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Tapers free stroke ends only (more on exits than starts). Joins, dots, and short strokes (&lt;18 px) are never tapered. Tip width floor: 40%.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
              {([1, 2, 3, 4] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setTaperVariant(v)}
                  className={`px-2.5 py-1 font-mono text-xs transition cursor-pointer ${
                    taperVariant === v
                      ? 'bg-slate-900 font-semibold text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  v{v}
                </button>
              ))}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
              <input
                type="checkbox"
                checked={taperArrows}
                onChange={(e) => setTaperArrows(e.target.checked)}
                className="accent-red-600"
              />
              Show arrows
            </label>
          </div>
        </div>

        <div className="overflow-x-auto p-4">
          <div className="grid min-w-[780px] grid-cols-4 gap-3">
            {taperGlyphs.map((g) => {
              const sheetScale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
              const targetOnSheet = strokeWidth / sheetScale;
              return (
                <div key={g.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectGlyph(g)}
                    className="mb-2 flex w-full items-center justify-between text-left hover:underline cursor-pointer"
                  >
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {g.char}{' '}
                      <span className="text-[11px] font-normal text-slate-500">v{g.variant}</span>
                    </span>
                    <span className="font-mono text-[10px] text-emerald-700">Inspect →</span>
                  </button>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([0, taperStrength] as const).map((ts, idx) => (
                      <div key={idx} className="flex flex-col items-center gap-1">
                        <ShowcaseCanvas
                          glyph={g}
                          img={imageCache.get(g.id)}
                          centerlines={centerlines}
                          reversedStrokes={reversedStrokes}
                          strokeEdits={strokeEdits}
                          targetWidthOnSheet={targetOnSheet}
                          smoothing={smoothing}
                          pressure={pressureStrength}
                          taperStrength={ts}
                          taperLengthPct={taperLengthPct}
                          showArrows={taperArrows}
                          boxW={128}
                          boxH={156}
                        />
                        <span
                          className={`font-mono text-[10px] font-medium ${
                            idx === 1 ? 'text-emerald-800' : 'text-slate-500'
                          }`}
                        >
                          {idx === 0 ? '0% (Off)' : `${Math.round(ts * 100)}%`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Full 392-glyph Contact Sheet */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                Centerline Contact Sheet ({filteredGlyphs.length} of {manifest.glyphs.length})
              </h2>
              <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-800">
                {centerlines.size > 0 ? `${centerlines.size} precomputed` : 'on-demand cache'}
              </span>
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-800">
                {isAuditing
                  ? `Auditing ${auditProgress}/${manifest.glyphs.length}…`
                  : `${flaggedIds.length} topology mismatch${flaggedIds.length === 1 ? '' : 'es'}`}
              </span>
              {fallbackIds.size > 0 && (
                <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-800">
                  {fallbackIds.size} fallback
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Original beside centerline redraw. Click any letter header to view inferred stroke arrows or reverse individual strokes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isAuditing && flaggedIds.length > 0 && onFallbackAllFlagged && (
              <button
                type="button"
                onClick={() => onFallbackAllFlagged(flaggedIds)}
                className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                Fallback all flagged ({flaggedIds.length})
              </button>
            )}
            {fallbackIds.size > 0 && onClearAllFallbacks && (
              <button
                type="button"
                onClick={onClearAllFallbacks}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Clear fallbacks
              </button>
            )}
            <button
              type="button"
              onClick={() => setBgMode((m) => (m === 'paper' ? 'checker' : 'paper'))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              {bgMode === 'paper' ? 'Paper bg' : 'Checker bg'}
            </button>
          </div>
        </div>

        {/* Controls row: Stroke Width, Stroke/"o" Ratio, Smoothing, Pressure, Taper Strength, Taper Length */}
        <div className="grid gap-4 border-b border-slate-100 bg-slate-50/70 px-5 py-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-cs-width" className="font-medium text-slate-700">
                Stroke Width
              </label>
              <span className="font-mono text-slate-900">{strokeWidth.toFixed(1)} px</span>
            </div>
            <input
              id="slider-cs-width"
              type="range"
              min={2.5}
              max={14}
              step={0.1}
              value={strokeWidth}
              onChange={(e) => {
                const w = parseFloat(e.target.value);
                onChangeStrokeWidth(w, Math.round((w / meanOHeight) * 1000) / 1000);
              }}
              className="w-full accent-indigo-600"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="input-cs-o-ratio" className="font-medium text-slate-700">
                Stroke / &ldquo;o&rdquo; Ratio
              </label>
              <span className="font-mono text-[10px] text-slate-500">
                o={meanOHeight.toFixed(1)}px
              </span>
            </div>
            <input
              id="input-cs-o-ratio"
              type="number"
              min={0.04}
              max={0.25}
              step={0.005}
              value={strokeToORatio}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                if (!Number.isFinite(val)) return;
                const clamped = Math.max(0.04, Math.min(0.25, val));
                onChangeStrokeWidth(strokeWidthFromORatio(clamped, meanOHeight), clamped);
              }}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs text-slate-900 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-cs-smooth" className="font-medium text-slate-700">
                Smoothing
              </label>
              <span className="font-mono text-slate-900">{Math.round(smoothing * 100)}%</span>
            </div>
            <input
              id="slider-cs-smooth"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={smoothing}
              onChange={(e) => onChangeSmoothing(parseFloat(e.target.value))}
              className="w-full accent-indigo-600"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-cs-pressure" className="font-medium text-slate-700">
                Pressure
              </label>
              <span className="font-mono text-slate-900">{Math.round(pressureStrength * 100)}%</span>
            </div>
            <input
              id="slider-cs-pressure"
              type="range"
              min={0}
              max={3}
              step={0.05}
              value={pressureStrength}
              onChange={(e) => onChangePressureStrength(parseFloat(e.target.value))}
              className="w-full accent-indigo-600"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-cs-taper-strength" className="font-medium text-slate-700">
                Taper Strength
              </label>
              <span className="font-mono text-slate-900">{Math.round(taperStrength * 100)}%</span>
            </div>
            <input
              id="slider-cs-taper-strength"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={taperStrength}
              onChange={(e) => onChangeTaperStrength(parseFloat(e.target.value))}
              className="w-full accent-emerald-600"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-cs-taper-length" className="font-medium text-slate-700">
                Taper Length
              </label>
              <span className="font-mono text-slate-900">{Math.round(taperLengthPct * 100)}%</span>
            </div>
            <input
              id="slider-cs-taper-length"
              type="range"
              min={0.04}
              max={0.35}
              step={0.01}
              value={taperLengthPct}
              onChange={(e) => onChangeTaperLengthPct(parseFloat(e.target.value))}
              className="w-full accent-emerald-600"
            />
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', `All (${manifest.glyphs.length})`],
              ['flagged', `Flagged (${flaggedIds.length})`],
              ['fallback', `Fallback (${fallbackIds.size})`],
              ['dots', `Dots (${dotGlyphIds.size})`],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilterMode(id)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  filterMode === id
                    ? id === 'flagged'
                      ? 'border-amber-500 bg-amber-50 text-amber-900'
                      : id === 'fallback'
                        ? 'border-blue-600 bg-blue-50 text-blue-800'
                        : 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 1, 2, 3, 4] as const).map((v) => (
              <button
                key={String(v)}
                type="button"
                onClick={() => setVariantFilter(v)}
                className={`rounded-md border px-2 py-1 text-xs font-medium transition cursor-pointer ${
                  variantFilter === v
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                {v === 'all' ? 'All v' : `v${v}`}
              </button>
            ))}
            <span className="mx-0.5 h-4 w-px bg-slate-300" />
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategoryFilter(c.id)}
                className={`rounded-md border px-2 py-1 text-xs font-medium transition cursor-pointer ${
                  categoryFilter === c.id
                    ? 'border-indigo-700 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Contact sheet grid */}
        <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7">
          {filteredGlyphs.map((g) => {
            const sheetScale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
            const hasRev = (reversedStrokes[g.id]?.length ?? 0) > 0;
            const hasEdit = Boolean(strokeEdits?.[g.id]);
            return (
              <ContactSheetTile
                key={g.id}
                glyph={g}
                img={imageCache.get(g.id)}
                centerlines={centerlines}
                reversedStrokes={reversedStrokes}
                strokeEdits={strokeEdits}
                targetWidthOnSheet={strokeWidth / sheetScale}
                smoothing={smoothing}
                pressureStrength={pressureStrength}
                taperStrength={taperStrength}
                taperLengthPct={taperLengthPct}
                audit={audits.get(g.id)}
                isFallback={fallbackIds.has(g.id)}
                hasDot={dotGlyphIds.has(g.id)}
                hasReversedStroke={hasRev}
                hasStrokeEdit={hasEdit}
                bgMode={bgMode}
                onToggleFallback={onToggleFallback}
                onSelectGlyph={onSelectGlyph}
              />
            );
          })}
        </div>

        {filteredGlyphs.length === 0 && (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            {filterMode === 'flagged' && isAuditing
              ? 'Auditing glyph topology…'
              : 'No glyphs match the current filter.'}
          </div>
        )}
      </section>
    </div>
  );
}
