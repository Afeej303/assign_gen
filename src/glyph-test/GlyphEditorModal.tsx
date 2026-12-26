import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  MousePointer2,
  MoveVertical,
  Redo2,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  applyStrokeDirections,
  closestPointOnSegment,
  editableStrokeToCenterline,
  getCenterlineGlyphCanvas,
  getGlyphCenterline,
  materializeEditableStrokes,
  refreshEndpointJunctionFlags,
  reverseEditableStroke,
  splitEditableStrokeAt,
} from './centerlineEngine';
import type {
  EditableStroke,
  GlyphEntry,
  GlyphManifest,
  GlyphMetrics,
  GlyphStrokeEdit,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
  StrokeEditsMap,
} from './types';
import { getFlagLabel, VARIANT_BADGE_CLASSES } from './variantPicker';

const STROKE_COLORS = [
  '#dc2626',
  '#2563eb',
  '#059669',
  '#9333ea',
  '#d97706',
  '#0891b2',
  '#db2777',
  '#4f46e5',
  '#65a30d',
  '#ea580c',
];

type EditorTool = 'edit' | 'split' | 'baseline';

interface HitVertex {
  strokeIdx: number;
  pointIdx: number;
  dist: number;
}

interface HitSegment {
  strokeIdx: number;
  segIdx: number;
  t: number;
  x: number;
  y: number;
  dist: number;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function cloneEdit(edit: GlyphStrokeEdit | null): GlyphStrokeEdit | null {
  if (!edit) return null;
  return {
    strokes: edit.strokes.map((s) => ({
      ...s,
      pts: [...s.pts],
    })),
  };
}

interface GlyphEditorModalProps {
  glyph: GlyphEntry;
  manifest: GlyphManifest;
  metrics: GlyphMetrics;
  isModified: boolean;
  isFallbackOriginal?: boolean;
  imageCache: Map<string, HTMLImageElement>;
  centerlines?: Map<string, PrecomputedGlyphCenterline>;
  reversedStrokes?: ReversedStrokesMap;
  strokeEdits?: StrokeEditsMap;
  strokeWidth?: number;
  smoothing?: number;
  pressureStrength?: number;
  taperStrength?: number;
  taperLengthPct?: number;
  cacheVersion: number;
  onChange: (next: GlyphMetrics) => void;
  onToggleFallback?: () => void;
  onToggleReverseStroke?: (glyphId: string, strokeIndex: number) => void;
  onChangeStrokeEdit?: (glyphId: string, next: GlyphStrokeEdit | null) => void;
  onSelectGlyphId?: (glyphId: string) => void;
  onReset: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onNotify?: (message: string) => void;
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
  strokeEdits,
  strokeWidth = 7,
  smoothing = 0.45,
  pressureStrength = 0.5,
  taperStrength = 0.35,
  taperLengthPct = 0.12,
  cacheVersion,
  onChange,
  onToggleFallback,
  onToggleReverseStroke,
  onChangeStrokeEdit,
  onSelectGlyphId,
  onReset,
  onPrev,
  onNext,
  onClose,
  onNotify,
}: GlyphEditorModalProps) {
  const editorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contextCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [showArrows, setShowArrows] = useState(true);
  const [previewMode, setPreviewMode] = useState<'redraw' | 'orig'>('redraw');
  const [tool, setTool] = useState<EditorTool>('edit');
  const [zoom, setZoom] = useState<number>(2.5);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [selectedStrokeIdx, setSelectedStrokeIdx] = useState<number | null>(null);
  const [hoverVertex, setHoverVertex] = useState<{ strokeIdx: number; pointIdx: number } | null>(null);
  const [hoverSplit, setHoverSplit] = useState<HitSegment | null>(null);
  const [undoStack, setUndoStack] = useState<Array<GlyphStrokeEdit | null>>([]);
  const [redoStack, setRedoStack] = useState<Array<GlyphStrokeEdit | null>>([]);

  const baselineDragRef = useRef<{ startY: number; startBaseline: number } | null>(null);
  const pointDragRef = useRef<{
    strokeIdx: number;
    pointIdx: number;
    startSnapshot: GlyphStrokeEdit | null;
    workingEdit: GlyphStrokeEdit;
    moved: boolean;
  } | null>(null);
  const idCounterRef = useRef(1);

  const sheet = manifest.sheets[glyph.sheetId];
  const activeStrokeEdit = strokeEdits?.[glyph.id] ?? null;
  const hasStrokeEdit = Boolean(activeStrokeEdit && activeStrokeEdit.strokes.length > 0);
  const hasReversed = (reversedStrokes?.[glyph.id]?.length ?? 0) > 0;
  const isAnythingModified = isModified || hasStrokeEdit || hasReversed;

  // All variants of the same character for fast v1/v2/v3/v4 switching
  const siblingVariants = useMemo(() => {
    return manifest.glyphs
      .filter((g) => g.char === glyph.char)
      .sort((a, b) => a.variant - b.variant);
  }, [manifest.glyphs, glyph.char]);

  // Reset modal-local editor selection & undo/redo when switching glyphs
  useEffect(() => {
    setSelectedStrokeIdx(null);
    setHoverVertex(null);
    setHoverSplit(null);
    setUndoStack([]);
    setRedoStack([]);
    pointDragRef.current = null;
    baselineDragRef.current = null;
  }, [glyph.id]);

  // Immutable original healed centerline (never mutated)
  const originalHealed = useMemo(() => {
    void cacheVersion;
    const img = imageCache.get(glyph.id);
    const raw = getGlyphCenterline(glyph, img, centerlines);
    if (!raw) return null;
    return applyStrokeDirections(raw, reversedStrokes?.[glyph.id]);
  }, [glyph, imageCache, centerlines, reversedStrokes, cacheVersion]);

  // Editable stroke list displayed in canvas & segment panel (includes deleted segments for restore)
  const editableStrokes: EditableStroke[] = useMemo(() => {
    if (activeStrokeEdit && activeStrokeEdit.strokes.length > 0) {
      return activeStrokeEdit.strokes;
    }
    if (!originalHealed) return [];
    return materializeEditableStrokes(originalHealed, reversedStrokes?.[glyph.id]);
  }, [activeStrokeEdit, originalHealed, reversedStrokes]);

  // Live direction metadata for each editable stroke
  const strokeMeta = useMemo(
    () => editableStrokes.map((s) => editableStrokeToCenterline(s)),
    [editableStrokes]
  );

  // Canvas geometry helper shared between drawing and pointer hit-testing
  const getLayout = useCallback(() => {
    const W = 460;
    const H = 340;
    const totalStepPx = metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset;
    const baseZoom = 2.1;
    let penX: number;
    let baseY: number;
    let drawX: number;
    let drawY: number;

    if (zoom <= baseZoom + 0.05) {
      penX = Math.round((W - totalStepPx * zoom) / 2);
      baseY = 230;
      drawX = penX + metrics.leftOffset * zoom;
      drawY = baseY - metrics.baselineY * zoom;
    } else {
      // At higher zoom (3x/4x), center glyph box so joints stay nicely centered
      drawX = Math.round(W * 0.5 - (glyph.width * zoom) * 0.5);
      drawY = Math.round(H * 0.5 - (glyph.height * zoom) * 0.5);
      penX = drawX - metrics.leftOffset * zoom;
      baseY = drawY + metrics.baselineY * zoom;
    }

    return {
      W,
      H,
      penX,
      baseY,
      drawX,
      drawY,
      drawW: glyph.width * zoom,
      drawH: glyph.height * zoom,
      totalStepPx,
    };
  }, [glyph.width, glyph.height, metrics, zoom]);

  const makeUniqueStrokeId = useCallback((existing: EditableStroke[], base: string) => {
    const used = new Set(existing.map((s) => s.id));
    let candidate = base;
    while (used.has(candidate)) {
      candidate = `${base}_${idCounterRef.current++}`;
    }
    return candidate;
  }, []);

  const commitStrokeEdit = useCallback(
    (next: GlyphStrokeEdit | null, pushUndo = true) => {
      if (!onChangeStrokeEdit) return;
      if (pushUndo) {
        const snapshot = cloneEdit(activeStrokeEdit);
        setUndoStack((prev) => [...prev.slice(-39), snapshot]);
        setRedoStack([]);
      }
      onChangeStrokeEdit(glyph.id, next);
    },
    [onChangeStrokeEdit, activeStrokeEdit, glyph.id]
  );

  const ensureWorkingEdit = useCallback((): GlyphStrokeEdit => {
    if (activeStrokeEdit && activeStrokeEdit.strokes.length > 0) {
      return cloneEdit(activeStrokeEdit)!;
    }
    return {
      strokes: editableStrokes.map((s) => ({ ...s, pts: [...s.pts] })),
    };
  }, [activeStrokeEdit, editableStrokes]);

  const handleUndo = useCallback(() => {
    if (!onChangeStrokeEdit || undoStack.length === 0) return;
    const prevSnapshot = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, cloneEdit(activeStrokeEdit)]);
    onChangeStrokeEdit(glyph.id, cloneEdit(prevSnapshot));
  }, [onChangeStrokeEdit, undoStack, activeStrokeEdit, glyph.id]);

  const handleRedo = useCallback(() => {
    if (!onChangeStrokeEdit || redoStack.length === 0) return;
    const nextSnapshot = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, cloneEdit(activeStrokeEdit)]);
    onChangeStrokeEdit(glyph.id, cloneEdit(nextSnapshot));
  }, [onChangeStrokeEdit, redoStack, activeStrokeEdit, glyph.id]);

  const handleToggleDeleteStroke = useCallback(
    (strokeIdx: number) => {
      if (!onChangeStrokeEdit || strokeIdx < 0 || strokeIdx >= editableStrokes.length) return;
      const working = ensureWorkingEdit();
      const target = working.strokes[strokeIdx];
      if (!target) return;
      const nextDeleted = !target.deleted;
      working.strokes[strokeIdx] = { ...target, deleted: nextDeleted ? true : undefined };
      working.strokes = refreshEndpointJunctionFlags(working.strokes);
      commitStrokeEdit(working);
      onNotify?.(nextDeleted ? 'Segment hidden (click Restore to bring it back)' : 'Segment restored');
    },
    [onChangeStrokeEdit, editableStrokes.length, ensureWorkingEdit, commitStrokeEdit, onNotify]
  );

  const handleReverseStrokeAt = useCallback(
    (strokeIdx: number) => {
      if (strokeIdx < 0 || strokeIdx >= editableStrokes.length) return;
      if (editableStrokes[strokeIdx].isDot) return;
      if (hasStrokeEdit && onChangeStrokeEdit) {
        const working = ensureWorkingEdit();
        working.strokes[strokeIdx] = reverseEditableStroke(working.strokes[strokeIdx]);
        commitStrokeEdit(working);
      } else if (onToggleReverseStroke) {
        onToggleReverseStroke(glyph.id, strokeIdx);
      }
    },
    [editableStrokes, hasStrokeEdit, onChangeStrokeEdit, ensureWorkingEdit, commitStrokeEdit, onToggleReverseStroke, glyph.id]
  );

  const handleToggleEndpointType = useCallback(
    (strokeIdx: number, end: 'start' | 'end') => {
      if (!onChangeStrokeEdit) return;
      const working = ensureWorkingEdit();
      const st = working.strokes[strokeIdx];
      if (!st || st.closed || st.isDot) return;
      working.strokes[strokeIdx] =
        end === 'start' ? { ...st, freeStart: !st.freeStart } : { ...st, freeEnd: !st.freeEnd };
      commitStrokeEdit(working);
    },
    [onChangeStrokeEdit, ensureWorkingEdit, commitStrokeEdit]
  );

  const handleResetStrokesOnly = useCallback(() => {
    if (!onChangeStrokeEdit || !hasStrokeEdit) return;
    commitStrokeEdit(null);
    setSelectedStrokeIdx(null);
    onNotify?.('Restored original centerline strokes for this glyph');
  }, [onChangeStrokeEdit, hasStrokeEdit, commitStrokeEdit, onNotify]);

  // Keyboard shortcuts: Esc, Arrows, Undo/Redo, Delete/Backspace
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedStrokeIdx !== null) {
        e.preventDefault();
        handleToggleDeleteStroke(selectedStrokeIdx);
        return;
      }
      if (e.key === 'ArrowLeft') onPrev();
      if (e.key === 'ArrowRight') onNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onPrev, onNext, handleUndo, handleRedo, handleToggleDeleteStroke, selectedStrokeIdx]);

  // Hit-testing helpers (in canvas CSS px coordinates)
  const getCanvasPoint = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }, []);

  const toGlyphCoords = useCallback(
    (cx: number, cy: number) => {
      const { drawX, drawY } = getLayout();
      return { x: (cx - drawX) / zoom, y: (cy - drawY) / zoom };
    },
    [getLayout, zoom]
  );

  const findHitVertex = useCallback(
    (cx: number, cy: number): HitVertex | null => {
      const { drawX, drawY } = getLayout();
      let best: HitVertex | null = null;
      for (let si = 0; si < editableStrokes.length; si++) {
        const s = editableStrokes[si];
        if (s.deleted) continue;
        const isSelected = si === selectedStrokeIdx;
        const count = s.pts.length / 2;
        for (let pi = 0; pi < count; pi++) {
          const isEndpoint = s.isDot || count === 1 || (!s.closed && (pi === 0 || pi === count - 1));
          // Endpoints of ANY active stroke can be dragged directly; interior vertices when selected
          if (!isSelected && !isEndpoint) continue;
          const sx = drawX + s.pts[pi * 2] * zoom;
          const sy = drawY + s.pts[pi * 2 + 1] * zoom;
          const dist = Math.hypot(cx - sx, cy - sy);
          const hitRadius = isEndpoint ? 11 : 8;
          if (dist <= hitRadius && (!best || dist < best.dist)) {
            best = { strokeIdx: si, pointIdx: pi, dist };
          }
        }
      }
      return best;
    },
    [editableStrokes, selectedStrokeIdx, getLayout, zoom]
  );

  const findHitSegment = useCallback(
    (gx: number, gy: number, includeDeleted = false, maxSourceDist = 8): HitSegment | null => {
      let best: HitSegment | null = null;
      for (let si = 0; si < editableStrokes.length; si++) {
        const s = editableStrokes[si];
        if (s.deleted && !includeDeleted) continue;
        const count = s.pts.length / 2;
        if (count === 0) continue;
        if (s.isDot || count === 1) {
          const d = Math.hypot(gx - s.pts[0], gy - s.pts[1]);
          if (d <= maxSourceDist && (!best || d < best.dist)) {
            best = { strokeIdx: si, segIdx: 0, t: 0, x: s.pts[0], y: s.pts[1], dist: d };
          }
          continue;
        }
        const segCount = s.closed ? count : count - 1;
        for (let k = 0; k < segCount; k++) {
          const iNext = (k + 1) % count;
          const res = closestPointOnSegment(
            gx,
            gy,
            s.pts[k * 2],
            s.pts[k * 2 + 1],
            s.pts[iNext * 2],
            s.pts[iNext * 2 + 1]
          );
          if (res.dist <= maxSourceDist && (!best || res.dist < best.dist)) {
            best = {
              strokeIdx: si,
              segIdx: k,
              t: res.t,
              x: res.x,
              y: res.y,
              dist: res.dist,
            };
          }
        }
      }
      return best;
    },
    [editableStrokes]
  );

  const findSnapTarget = useCallback(
    (strokes: EditableStroke[], selfIdx: number, gx: number, gy: number, snapRadius = 3.0) => {
      let best: { x: number; y: number; dist: number } | null = null;
      for (let si = 0; si < strokes.length; si++) {
        if (si === selfIdx) continue;
        const o = strokes[si];
        if (o.deleted) continue;
        const count = o.pts.length / 2;
        if (count === 0) continue;
        if (o.isDot || count === 1) {
          const d = Math.hypot(gx - o.pts[0], gy - o.pts[1]);
          if (d <= snapRadius && (!best || d < best.dist)) {
            best = { x: o.pts[0], y: o.pts[1], dist: d };
          }
          continue;
        }
        const segCount = o.closed ? count : count - 1;
        for (let k = 0; k < segCount; k++) {
          const iNext = (k + 1) % count;
          const hit = closestPointOnSegment(
            gx,
            gy,
            o.pts[k * 2],
            o.pts[k * 2 + 1],
            o.pts[iNext * 2],
            o.pts[iNext * 2 + 1]
          );
          if (hit.dist <= snapRadius && (!best || hit.dist < best.dist)) {
            best = { x: hit.x, y: hit.y, dist: hit.dist };
          }
        }
      }
      return best;
    },
    []
  );

  // Draw zoomed metric + stroke editor canvas
  useEffect(() => {
    const canvas = editorCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { W, H, penX, baseY, drawX, drawY, drawW, drawH, totalStepPx } = getLayout();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Checkerboard
    const sq = 12;
    for (let y = 0; y < H; y += sq) {
      for (let x = 0; x < W; x += sq) {
        ctx.fillStyle = (x / sq + y / sq) % 2 === 0 ? '#ffffff' : '#eef1f5';
        ctx.fillRect(x, y, sq, sq);
      }
    }

    // Advance zone shading
    const advEndX = penX + (metrics.leftOffset + metrics.advanceWidth) * zoom;
    const nextPenX = penX + totalStepPx * zoom;
    ctx.fillStyle = 'rgba(30, 58, 138, 0.045)';
    ctx.fillRect(penX, 0, nextPenX - penX, H);

    // Baseline rule
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.72)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, baseY + 0.5);
    ctx.lineTo(W, baseY + 0.5);
    ctx.stroke();

    // Vertical metric guides
    const drawGuide = (x: number, color: string, label: string, alignBottom = false) => {
      if (x < -10 || x > W + 10) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.65;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = 'bold 9.5px monospace';
      ctx.fillText(label, x + 3, alignBottom ? H - 8 : 13);
      ctx.restore();
    };

    drawGuide(penX, '#1e3a8a', 'start');
    drawGuide(drawX, '#059669', 'left', true);
    drawGuide(advEndX, '#7c3aed', 'adv');
    drawGuide(nextPenX, '#0f172a', 'next', true);

    // PNG frame
    ctx.strokeStyle = 'rgba(5, 150, 105, 0.4)';
    ctx.lineWidth = 1;
    ctx.strokeRect(drawX, drawY, drawW, drawH);

    // Underlying glyph preview (softened slightly so colored centerline segments pop clearly)
    const img = imageCache.get(glyph.id);
    ctx.save();
    ctx.globalAlpha = showArrows ? 0.3 : 1.0;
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
        taperStrength,
        taperLengthPct,
        false,
        strokeEdits
      );
      ctx.drawImage(clCanvas, drawX, drawY, drawW, drawH);
    } else if (img && img.complete) {
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
    }
    ctx.restore();

    // Draw each centerline segment in its own distinct color (+ deleted segments dashed)
    for (let si = 0; si < editableStrokes.length; si++) {
      const es = editableStrokes[si];
      const meta = strokeMeta[si];
      const color = STROKE_COLORS[si % STROKE_COLORS.length];
      const isSelected = si === selectedStrokeIdx;
      const isDeleted = Boolean(es.deleted);
      const count = es.pts.length / 2;
      if (count === 0) continue;

      ctx.save();
      if (isDeleted) {
        ctx.globalAlpha = isSelected ? 0.8 : 0.4;
        ctx.setLineDash([5, 4]);
      }

      if (es.isDot || count === 1) {
        const sx = drawX + es.pts[0] * zoom;
        const sy = drawY + es.pts[1] * zoom;
        if (isSelected) {
          ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
          ctx.beginPath();
          ctx.arc(sx, sy, 11, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = isDeleted ? '#94a3b8' : color;
        ctx.strokeStyle = isSelected ? '#0f172a' : '#ffffff';
        ctx.lineWidth = isSelected ? 2 : 1.5;
        ctx.beginPath();
        ctx.arc(sx, sy, isSelected ? 6.5 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Selection halo
      if (isSelected) {
        ctx.save();
        ctx.strokeStyle = isDeleted ? '#64748b' : color;
        ctx.globalAlpha = 0.24;
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(drawX + es.pts[0] * zoom, drawY + es.pts[1] * zoom);
        for (let i = 1; i < count; i++) {
          ctx.lineTo(drawX + es.pts[i * 2] * zoom, drawY + es.pts[i * 2 + 1] * zoom);
        }
        if (es.closed) ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      // Segment path
      ctx.strokeStyle = isDeleted ? '#64748b' : color;
      ctx.lineWidth = isSelected ? 3.2 : 2.3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(drawX + es.pts[0] * zoom, drawY + es.pts[1] * zoom);
      for (let i = 1; i < count; i++) {
        ctx.lineTo(drawX + es.pts[i * 2] * zoom, drawY + es.pts[i * 2 + 1] * zoom);
      }
      if (es.closed) ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);

      // Directional arrows (for active strokes when Arrows enabled)
      if (showArrows && !isDeleted && meta && meta.points.length >= 2 && meta.length >= 12) {
        const pts = meta.points;
        const arrowSpacing = Math.max(26, Math.min(48, meta.length * 0.45));
        const arrowPositions: number[] = [];
        for (let s = arrowSpacing * 0.55; s < meta.length - 6; s += arrowSpacing) {
          arrowPositions.push(s);
        }
        if (arrowPositions.length === 0) arrowPositions.push(meta.length * 0.52);

        ctx.fillStyle = color;
        for (const targetS of arrowPositions) {
          let segIdx = 0;
          while (segIdx < pts.length - 2 && pts[segIdx + 1].s < targetS) segIdx++;
          const pA = pts[Math.max(0, segIdx - 1)];
          const pB = pts[Math.min(pts.length - 1, segIdx + 1)];
          const ax = drawX + pts[segIdx].x * zoom;
          const ay = drawY + pts[segIdx].y * zoom;
          const angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
          const headLen = 8;
          const headW = 4.2;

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
      }

      // Draw draggable interior vertices when selected
      if (isSelected && !isDeleted) {
        for (let pi = 1; pi < count - (es.closed ? 0 : 1); pi++) {
          const vx = drawX + es.pts[pi * 2] * zoom;
          const vy = drawY + es.pts[pi * 2 + 1] * zoom;
          const isHov = hoverVertex?.strokeIdx === si && hoverVertex.pointIdx === pi;
          ctx.fillStyle = isHov ? '#0f172a' : '#ffffff';
          ctx.strokeStyle = color;
          ctx.lineWidth = isHov ? 2 : 1.6;
          ctx.beginPath();
          ctx.arc(vx, vy, isHov ? 5.2 : 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Start & end handles (always visible for active strokes so fixing bad joints is immediate)
      if (!isDeleted) {
        const sx = drawX + es.pts[0] * zoom;
        const sy = drawY + es.pts[1] * zoom;
        const startHov = hoverVertex?.strokeIdx === si && hoverVertex.pointIdx === 0;
        const startIsJunction = !es.closed && !es.freeStart;

        ctx.fillStyle = startIsJunction ? '#d97706' : '#16a34a';
        ctx.strokeStyle = startHov ? '#0f172a' : '#ffffff';
        ctx.lineWidth = startHov ? 2.2 : 1.5;
        ctx.beginPath();
        if (startIsJunction) {
          const r = isSelected || startHov ? 6 : 5;
          ctx.rect(sx - r, sy - r, r * 2, r * 2);
        } else {
          ctx.arc(sx, sy, isSelected || startHov ? 6.5 : 5, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();

        // Stroke index badge inside start handle
        ctx.font = 'bold 8.5px monospace';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(si + 1), sx, sy + 0.5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';

        if (!es.closed) {
          const ex = drawX + es.pts[(count - 1) * 2] * zoom;
          const ey = drawY + es.pts[(count - 1) * 2 + 1] * zoom;
          const endHov = hoverVertex?.strokeIdx === si && hoverVertex.pointIdx === count - 1;
          const endIsJunction = !es.freeEnd;

          ctx.fillStyle = endIsJunction ? '#d97706' : '#ffffff';
          ctx.strokeStyle = endHov ? '#0f172a' : endIsJunction ? '#ffffff' : color;
          ctx.lineWidth = endHov ? 2.2 : 2;
          ctx.beginPath();
          if (endIsJunction) {
            const r = isSelected || endHov ? 5.5 : 4.5;
            ctx.rect(ex - r, ey - r, r * 2, r * 2);
          } else {
            ctx.arc(ex, ey, isSelected || endHov ? 5.8 : 4.3, 0, Math.PI * 2);
          }
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // Hover indicator in Split tool mode
    if (tool === 'split' && hoverSplit) {
      const px = drawX + hoverSplit.x * zoom;
      const py = drawY + hoverSplit.y * zoom;
      const color = STROKE_COLORS[hoverSplit.strokeIdx % STROKE_COLORS.length];
      ctx.save();
      ctx.strokeStyle = '#dc2626';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px, py, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (baseY > 14 && baseY < H - 4) {
      ctx.fillStyle = '#dc2626';
      ctx.font = 'bold 10px monospace';
      ctx.fillText(`baseline (${metrics.baselineY}px)`, 8, baseY - 5);
    }
  }, [
    glyph,
    metrics,
    imageCache,
    cacheVersion,
    previewMode,
    isFallbackOriginal,
    showArrows,
    editableStrokes,
    strokeMeta,
    selectedStrokeIdx,
    hoverVertex,
    hoverSplit,
    tool,
    sheet,
    strokeWidth,
    smoothing,
    pressureStrength,
    taperStrength,
    taperLengthPct,
    centerlines,
    reversedStrokes,
    strokeEdits,
    getLayout,
    zoom,
  ]);

  // Draw mini context line ("n" [glyph] "o") using live edited redraw
  useEffect(() => {
    const canvas = contextCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 460;
    const H = 112;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#fcfaf4';
    ctx.fillRect(0, 0, W, H);

    const baseY = 76;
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
      refN
        ? {
            g: refN,
            m: {
              baselineY: refN.baselineY,
              leftOffset: refN.leftOffset,
              rightOffset: refN.rightOffset,
              advanceWidth: refN.advanceWidth,
            },
            active: false,
          }
        : null,
      { g: glyph, m: metrics, active: true },
      refO
        ? {
            g: refO,
            m: {
              baselineY: refO.baselineY,
              leftOffset: refO.leftOffset,
              rightOffset: refO.rightOffset,
              advanceWidth: refO.advanceWidth,
            },
            active: false,
          }
        : null,
    ].filter(Boolean) as Array<{ g: GlyphEntry; m: GlyphMetrics; active: boolean }>;

    const totalW = sequence.reduce(
      (sum, it) => sum + (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale,
      0
    );
    let x = (W - totalW) / 2;

    for (const it of sequence) {
      const img = imageCache.get(it.g.id);
      const itSheetScale = manifest.sheets[it.g.sheetId]?.commonScaleFactor ?? 1;
      if (it.active) {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.08)';
        const adv = (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale;
        ctx.fillRect(x, 8, adv, H - 16);
      }
      ctx.save();
      if (!it.active) ctx.globalAlpha = 0.5;
      const src = getCenterlineGlyphCanvas(
        it.g,
        img,
        strokeWidth / itSheetScale,
        smoothing,
        pressureStrength,
        '#1B2A4A',
        centerlines,
        fallbackIdsSafe(it.g.id, isFallbackOriginal, glyph.id),
        reversedStrokes,
        taperStrength,
        taperLengthPct,
        false,
        strokeEdits
      );
      ctx.drawImage(
        src,
        x + it.m.leftOffset * commonScale,
        baseY - it.m.baselineY * commonScale,
        it.g.width * commonScale,
        it.g.height * commonScale
      );
      ctx.restore();
      x += (it.m.leftOffset + it.m.advanceWidth + it.m.rightOffset) * commonScale;
    }
  }, [
    glyph,
    metrics,
    manifest,
    sheet,
    imageCache,
    cacheVersion,
    centerlines,
    reversedStrokes,
    strokeEdits,
    strokeWidth,
    smoothing,
    pressureStrength,
    taperStrength,
    taperLengthPct,
    isFallbackOriginal,
  ]);

  function fallbackIdsSafe(id: string, isActiveFallback: boolean, activeId: string): boolean {
    return id === activeId ? isActiveFallback : false;
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e);
    const gPt = toGlyphCoords(pt.x, pt.y);

    if (tool === 'baseline') {
      e.currentTarget.setPointerCapture(e.pointerId);
      baselineDragRef.current = { startY: e.clientY, startBaseline: metrics.baselineY };
      return;
    }

    if (tool === 'split') {
      if (!onChangeStrokeEdit) return;
      const hit = findHitSegment(gPt.x, gPt.y, false, 10);
      if (!hit) return;
      const working = ensureWorkingEdit();
      const target = working.strokes[hit.strokeIdx];
      if (!target || target.deleted || target.isDot) return;
      const { result, mode } = splitEditableStrokeAt(target, hit.segIdx, hit.t, (base) =>
        makeUniqueStrokeId(working.strokes, base)
      );
      if (mode === 'noop') return;
      working.strokes.splice(hit.strokeIdx, 1, ...result);
      working.strokes = refreshEndpointJunctionFlags(working.strokes);
      commitStrokeEdit(working);
      setSelectedStrokeIdx(hit.strokeIdx);
      setHoverSplit(null);
      if (mode === 'opened') {
        onNotify?.('Loop opened at point — click another point to split off a section');
      } else {
        onNotify?.('Split segment into 2 parts — select either part to delete it');
      }
      return;
    }

    // Edit (Select / Drag) tool
    const hitV = findHitVertex(pt.x, pt.y);
    if (hitV && onChangeStrokeEdit) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const startSnapshot = cloneEdit(activeStrokeEdit);
      const working = ensureWorkingEdit();
      pointDragRef.current = {
        strokeIdx: hitV.strokeIdx,
        pointIdx: hitV.pointIdx,
        startSnapshot,
        workingEdit: working,
        moved: false,
      };
      setSelectedStrokeIdx(hitV.strokeIdx);
      return;
    }

    // Otherwise select segment (including deleted segments so user can restore them by clicking!)
    const hitSeg = findHitSegment(gPt.x, gPt.y, true, 9);
    if (hitSeg) {
      setSelectedStrokeIdx(hitSeg.strokeIdx);
    } else {
      setSelectedStrokeIdx(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (baselineDragRef.current) {
      const dy = (e.clientY - baselineDragRef.current.startY) / zoom;
      const nextBaseline = Math.round(baselineDragRef.current.startBaseline + dy);
      onChange({ ...metrics, baselineY: nextBaseline });
      return;
    }

    const pt = getCanvasPoint(e);
    const gPt = toGlyphCoords(pt.x, pt.y);

    if (pointDragRef.current && onChangeStrokeEdit) {
      const drag = pointDragRef.current;
      const st = drag.workingEdit.strokes[drag.strokeIdx];
      if (!st) return;

      let nx = gPt.x;
      let ny = gPt.y;
      const count = st.pts.length / 2;
      const isEndpoint = !st.closed && (drag.pointIdx === 0 || drag.pointIdx === count - 1);
      if (snapEnabled && isEndpoint && !e.shiftKey) {
        const snap = findSnapTarget(drag.workingEdit.strokes, drag.strokeIdx, nx, ny, 3.2);
        if (snap) {
          nx = snap.x;
          ny = snap.y;
        }
      }

      const rx = round1(nx);
      const ry = round1(ny);
      if (st.pts[drag.pointIdx * 2] !== rx || st.pts[drag.pointIdx * 2 + 1] !== ry) {
        const nextPts = [...st.pts];
        nextPts[drag.pointIdx * 2] = rx;
        nextPts[drag.pointIdx * 2 + 1] = ry;
        drag.workingEdit = {
          strokes: drag.workingEdit.strokes.map((s, idx) =>
            idx === drag.strokeIdx ? { ...s, pts: nextPts } : s
          ),
        };
        drag.moved = true;
        onChangeStrokeEdit(glyph.id, cloneEdit(drag.workingEdit));
      }
      return;
    }

    if (tool === 'split') {
      const hit = findHitSegment(gPt.x, gPt.y, false, 10);
      setHoverSplit(hit && !editableStrokes[hit.strokeIdx]?.isDot ? hit : null);
      setHoverVertex(null);
      return;
    }

    if (tool === 'edit') {
      const hitV = findHitVertex(pt.x, pt.y);
      setHoverVertex(hitV ? { strokeIdx: hitV.strokeIdx, pointIdx: hitV.pointIdx } : null);
      setHoverSplit(null);
    }
  };

  const handlePointerUp = () => {
    baselineDragRef.current = null;
    if (pointDragRef.current && onChangeStrokeEdit) {
      const drag = pointDragRef.current;
      pointDragRef.current = null;
      if (drag.moved) {
        const refreshed: GlyphStrokeEdit = {
          strokes: refreshEndpointJunctionFlags(drag.workingEdit.strokes),
        };
        setUndoStack((prev) => [...prev.slice(-39), drag.startSnapshot]);
        setRedoStack([]);
        onChangeStrokeEdit(glyph.id, refreshed);
      }
    }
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
      hint: 'Lower drops glyph below the line (g, y, p)',
      min: -40,
      max: glyph.height + 60,
      color: 'accent-red-600',
    },
    {
      key: 'leftOffset',
      label: 'Left Offset',
      hint: 'Shifts ink left (-) or right (+)',
      min: -80,
      max: 80,
      color: 'accent-emerald-600',
    },
    {
      key: 'advanceWidth',
      label: 'Advance Width',
      hint: 'Horizontal step before right offset',
      min: 8,
      max: Math.max(260, glyph.width + 120),
      color: 'accent-violet-600',
    },
    {
      key: 'rightOffset',
      label: 'Right Offset',
      hint: 'Trailing gap (-) or space (+)',
      min: -80,
      max: 80,
      color: 'accent-slate-700',
    },
  ];

  const cursorClass =
    tool === 'baseline'
      ? 'cursor-ns-resize'
      : tool === 'split'
        ? 'cursor-crosshair'
        : hoverVertex
          ? 'cursor-grab'
          : 'cursor-default';

  const selectedStroke =
    selectedStrokeIdx !== null ? editableStrokes[selectedStrokeIdx] ?? null : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[95vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xl font-bold text-slate-900">{glyph.char}</span>
            {siblingVariants.length > 1 && onSelectGlyphId ? (
              <div className="inline-flex overflow-hidden rounded-md border border-slate-300 bg-slate-50">
                {siblingVariants.map((sv) => {
                  const active = sv.id === glyph.id;
                  const edited = Boolean(strokeEdits?.[sv.id]);
                  return (
                    <button
                      key={sv.id}
                      type="button"
                      onClick={() => onSelectGlyphId(sv.id)}
                      className={`relative px-2 py-0.5 font-mono text-xs font-medium cursor-pointer transition ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-white'
                      }`}
                      title={`Edit variant ${sv.variant}`}
                    >
                      v{sv.variant}
                      {edited && (
                        <span
                          className={`absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ${
                            active ? 'bg-sky-300' : 'bg-blue-600'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${
                  VARIANT_BADGE_CLASSES[glyph.variant] ??
                  'bg-slate-100 text-slate-700 border-slate-200'
                }`}
              >
                Variant {glyph.variant}
              </span>
            )}
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              {glyph.width}×{glyph.height}px
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
              scale {sheet?.commonScaleFactor ?? 1}
            </span>
            {hasStrokeEdit && (
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-medium text-blue-700">
                strokes edited
              </span>
            )}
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
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
              title="Previous glyph (←)"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onNext}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
              title="Next glyph (→)"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="ml-1 rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid gap-5 overflow-y-auto p-5 md:grid-cols-[460px_1fr]">
          {/* Left: Interactive canvas & context */}
          <div className="space-y-2.5">
            {/* Tool bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 bg-white text-[11px]">
                <button
                  type="button"
                  id="btn-tool-edit"
                  onClick={() => setTool('edit')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 font-medium cursor-pointer ${
                    tool === 'edit' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                  title="Select segment or drag endpoints and points"
                >
                  <MousePointer2 className="h-3.5 w-3.5" />
                  Select / Drag
                </button>
                <button
                  type="button"
                  id="btn-tool-split"
                  onClick={() => setTool('split')}
                  className={`inline-flex items-center gap-1 border-l border-slate-300 px-2.5 py-1.5 font-medium cursor-pointer ${
                    tool === 'split' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                  title="Click any point on a segment to split it"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  Split
                </button>
                <button
                  type="button"
                  id="btn-tool-baseline"
                  onClick={() => setTool('baseline')}
                  className={`inline-flex items-center gap-1 border-l border-slate-300 px-2.5 py-1.5 font-medium cursor-pointer ${
                    tool === 'baseline'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                  title="Drag vertically to shift baseline"
                >
                  <MoveVertical className="h-3.5 w-3.5" />
                  Baseline
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  id="btn-stroke-undo"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                  title="Undo stroke edit (Ctrl/Cmd+Z)"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  id="btn-stroke-redo"
                  onClick={handleRedo}
                  disabled={redoStack.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                  title="Redo stroke edit (Ctrl/Cmd+Shift+Z)"
                >
                  <Redo2 className="h-3.5 w-3.5" />
                </button>
                <div className="ml-1 inline-flex overflow-hidden rounded-lg border border-slate-300 bg-white text-[10px] font-mono">
                  {[2.1, 3.0, 4.0].map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => setZoom(z)}
                      className={`px-1.5 py-1.5 cursor-pointer ${
                        Math.abs(zoom - z) < 0.2
                          ? 'bg-blue-600 text-white font-semibold'
                          : 'text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {Math.round(z)}×
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-300">
              <canvas
                ref={editorCanvasRef}
                id="glyph-editor-canvas"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onPointerLeave={() => {
                  setHoverVertex(null);
                  setHoverSplit(null);
                }}
                className={`block touch-none ${cursorClass}`}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <p className="text-slate-500">
                {tool === 'edit' && 'Click a segment to select · drag endpoints or points (amber square = junction).'}
                {tool === 'split' && 'Click on any segment to split it (closed loops open on first click).'}
                {tool === 'baseline' && 'Drag vertically on canvas to shift baseline Y.'}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreviewMode((m) => (m === 'redraw' ? 'orig' : 'redraw'))}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {previewMode === 'redraw' ? 'Bg: Redraw' : 'Bg: Original'}
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={snapEnabled}
                    onChange={(e) => setSnapEnabled(e.target.checked)}
                    className="accent-blue-600"
                  />
                  Snap
                </label>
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
                Live ruled-line context (n + active + o, using edited strokes)
              </div>
              <div className="overflow-hidden rounded-xl border border-slate-300">
                <canvas ref={contextCanvasRef} className="block" />
              </div>
            </div>
          </div>

          {/* Right: Segment editor + metrics */}
          <div className="flex flex-col justify-between gap-4">
            <div className="space-y-4">
              {/* Centerline Segments Editor */}
              {editableStrokes.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800">
                      Centerline Segments ({editableStrokes.filter((s) => !s.deleted).length} active
                      {editableStrokes.some((s) => s.deleted)
                        ? ` · ${editableStrokes.filter((s) => s.deleted).length} deleted`
                        : ''}
                      )
                    </span>
                    {hasStrokeEdit && onChangeStrokeEdit && (
                      <button
                        type="button"
                        id="btn-reset-strokes"
                        onClick={handleResetStrokesOnly}
                        className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                      >
                        Reset strokes
                      </button>
                    )}
                  </div>

                  <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
                    {editableStrokes.map((s, idx) => {
                      const color = STROKE_COLORS[idx % STROKE_COLORS.length];
                      const meta = strokeMeta[idx];
                      const isSel = idx === selectedStrokeIdx;
                      const isDel = Boolean(s.deleted);
                      return (
                        <div
                          key={s.id}
                          onClick={() => setSelectedStrokeIdx(idx)}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition cursor-pointer ${
                            isSel
                              ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-200'
                              : isDel
                                ? 'border-dashed border-slate-300 bg-slate-100/70 opacity-75'
                                : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold text-white"
                              style={{ backgroundColor: isDel ? '#94a3b8' : color }}
                            >
                              {idx + 1}
                            </span>
                            <div className="leading-tight">
                              <div className={`font-mono text-[11px] ${isDel ? 'line-through text-slate-500' : 'text-slate-800'}`}>
                                {s.isDot ? 'dot' : s.closed ? 'loop' : meta?.directionLabel ?? 'segment'}
                                {s.reversed && !s.isDot ? ' (rev)' : ''}
                              </div>
                              <div className="font-mono text-[10px] text-slate-500">
                                {Math.round(meta?.length ?? 0)} px · {s.pts.length / 2} pts
                                {isDel ? ' · deleted' : ''}
                              </div>
                            </div>
                          </div>

                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {!s.isDot && !isDel && (
                              <button
                                type="button"
                                onClick={() => handleReverseStrokeAt(idx)}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                                title="Reverse drawing direction"
                              >
                                <ArrowLeftRight className="h-3 w-3" />
                              </button>
                            )}
                            {onChangeStrokeEdit && (
                              <button
                                type="button"
                                id={`btn-segment-toggle-${idx}`}
                                onClick={() => handleToggleDeleteStroke(idx)}
                                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                                  isDel
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                                }`}
                              >
                                {isDel ? (
                                  <>
                                    <RotateCcw className="h-3 w-3" />
                                    Restore
                                  </>
                                ) : (
                                  <>
                                    <Trash2 className="h-3 w-3" />
                                    Delete
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Selected open stroke endpoint toggles */}
                  {selectedStroke && !selectedStroke.closed && !selectedStroke.isDot && !selectedStroke.deleted && onChangeStrokeEdit && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2 text-[11px]">
                      <span className="font-medium text-slate-600">
                        Segment {(selectedStrokeIdx ?? 0) + 1} ends:
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleEndpointType(selectedStrokeIdx!, 'start')}
                        className={`rounded border px-2 py-0.5 font-mono cursor-pointer ${
                          selectedStroke.freeStart
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-amber-300 bg-amber-50 text-amber-800'
                        }`}
                        title="Toggle start endpoint between free (tapered) and junction (locked)"
                      >
                        start: {selectedStroke.freeStart ? 'free' : 'junction'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleEndpointType(selectedStrokeIdx!, 'end')}
                        className={`rounded border px-2 py-0.5 font-mono cursor-pointer ${
                          selectedStroke.freeEnd
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-amber-300 bg-amber-50 text-amber-800'
                        }`}
                        title="Toggle end endpoint between free (tapered) and junction (locked)"
                      >
                        end: {selectedStroke.freeEnd ? 'free' : 'junction'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Metrics sliders (compact 2-col grid) */}
              <div className="grid gap-2.5 sm:grid-cols-2">
                {fields.map((f) => (
                  <div
                    key={f.key}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-slate-800">{f.label}</label>
                      <div className="flex items-center gap-0.5">
                        <input
                          type="number"
                          value={metrics[f.key]}
                          onChange={(e) => updateField(f.key, parseInt(e.target.value, 10))}
                          className="w-16 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                        <span className="font-mono text-[10px] text-slate-500">px</span>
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
                    <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-slate-500">
                      <span className="truncate">{f.hint}</span>
                      <span className="shrink-0 font-mono">def {glyph[f.key]}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] text-slate-600">
                Total step:{' '}
                <span className="font-semibold text-slate-900">
                  {metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset} px
                </span>{' '}
                (raw) ·{' '}
                <span className="font-semibold text-slate-900">
                  {Math.round(
                    (metrics.leftOffset + metrics.advanceWidth + metrics.rightOffset) *
                      (sheet?.commonScaleFactor ?? 1)
                  )}{' '}
                  px
                </span>{' '}
                (normalized)
              </div>

              {onToggleFallback && (
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/50 px-3 py-2 text-xs text-slate-800">
                  <div>
                    <div className="font-semibold text-blue-950">Use original image (fallback)</div>
                    <div className="text-[11px] text-slate-600">
                      Skip centerline redraw and use this glyph&apos;s normalized scanned mask.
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
                id="btn-reset-glyph"
                onClick={onReset}
                disabled={!isAnythingModified}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset this glyph
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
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
