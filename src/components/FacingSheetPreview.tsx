import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Maximize2, Minus, Move, Plus, Upload } from 'lucide-react';
import type { FacingSheetConfig, FacingSheetField } from '../types/facingSheet';
import { inspectCanvasOutput } from '../utils/canvasDiagnostics';
import type { FacingSheetRenderResult } from '../utils/facingSheetRenderer';

interface FacingSheetPreviewProps {
  config: FacingSheetConfig;
  renderResult: FacingSheetRenderResult | null;
  renderError?: string | null;
  hasSheetImage: boolean;
  hasSignatureImage?: boolean;
  selectedFieldId: string | null;
  onSelectField: (id: string | null) => void;
  onUpdateConfig: (patch: Partial<FacingSheetConfig>) => void;
  onUploadSheetClick: () => void;
}

type DragState =
  | {
      kind: 'field';
      fieldId: string;
      startClientX: number;
      startClientY: number;
      startXPct: number;
      startYPct: number;
    }
  | {
      kind: 'sig-move';
      startClientX: number;
      startClientY: number;
      startXPct: number;
      startYPct: number;
    }
  | {
      kind: 'sig-resize';
      startClientX: number;
      startWidthPct: number;
    };

export function FacingSheetPreview({
  config,
  renderResult,
  renderError = null,
  hasSheetImage,
  hasSignatureImage = false,
  selectedFieldId,
  onSelectField,
  onUpdateConfig,
  onUploadSheetClick,
}: FacingSheetPreviewProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const pageFrameRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [canvasIssue, setCanvasIssue] = useState<string | null>(null);

  const expectsContent =
    hasSheetImage ||
    hasSignatureImage ||
    config.fields.some((f) => Boolean(f.value.trim()));

  useLayoutEffect(() => {
    const host = canvasHostRef.current;
    const src = renderResult?.canvas;
    if (!host) return;
    if (!src) {
      host.replaceChildren();
      setCanvasIssue(null);
      return;
    }
    try {
      src.id = 'facing-sheet-preview-canvas';
      src.className = 'block w-full h-full';
      src.style.display = 'block';
      src.style.width = '100%';
      src.style.height = '100%';
      host.replaceChildren(src);

      const check = inspectCanvasOutput(src, 'facing-sheet', {
        expectNonEmpty: expectsContent,
      });
      if (check.error) {
        setCanvasIssue(check.error);
      } else if (expectsContent && check.isEmpty) {
        setCanvasIssue(
          `Facing Sheet rendered blank white (${check.width}×${check.height}). Canvas memory or image drawing may have failed.`
        );
      } else {
        setCanvasIssue(null);
      }
    } catch (err) {
      const msg = `Failed to mount Facing Sheet canvas: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[canvas-check:facing-sheet]', err);
      setCanvasIssue(msg);
    }
  }, [renderResult, expectsContent]);

  useEffect(() => {
    if (!dragState) return;

    const handleMove = (e: PointerEvent) => {
      const frame = pageFrameRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (dragState.kind === 'field') {
        const dxPct = (e.clientX - dragState.startClientX) / rect.width;
        const dyPct = (e.clientY - dragState.startClientY) / rect.height;
        const nextX = Math.max(0.01, Math.min(0.96, dragState.startXPct + dxPct));
        const nextY = Math.max(0.02, Math.min(0.98, dragState.startYPct + dyPct));
        onUpdateConfig({
          fields: config.fields.map((f) =>
            f.id === dragState.fieldId
              ? {
                  ...f,
                  xPct: Math.round(nextX * 1000) / 1000,
                  yPct: Math.round(nextY * 1000) / 1000,
                }
              : f
          ),
        });
      } else if (dragState.kind === 'sig-move') {
        const dxPct = (e.clientX - dragState.startClientX) / rect.width;
        const dyPct = (e.clientY - dragState.startClientY) / rect.height;
        const nextX = Math.max(0.03, Math.min(0.97, dragState.startXPct + dxPct));
        const nextY = Math.max(0.03, Math.min(0.97, dragState.startYPct + dyPct));
        onUpdateConfig({
          signature: {
            ...config.signature,
            xPct: Math.round(nextX * 1000) / 1000,
            yPct: Math.round(nextY * 1000) / 1000,
          },
        });
      } else if (dragState.kind === 'sig-resize') {
        const dxPct = ((e.clientX - dragState.startClientX) / rect.width) * 2;
        const nextW = Math.max(0.05, Math.min(0.55, dragState.startWidthPct + dxPct));
        onUpdateConfig({
          signature: {
            ...config.signature,
            widthPct: Math.round(nextW * 1000) / 1000,
          },
        });
      }
    };

    const handleUp = () => setDragState(null);

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [dragState, config.fields, config.signature, onUpdateConfig]);

  const startFieldDrag = (e: React.PointerEvent, field: FacingSheetField) => {
    e.stopPropagation();
    onSelectField(field.id);
    setDragState({
      kind: 'field',
      fieldId: field.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startXPct: field.xPct,
      startYPct: field.yPct,
    });
  };

  const baseWidthPx = Math.round(620 * zoom);

  return (
    <section
      aria-label="Facing sheet preview"
      className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#E8EAED]"
    >
      {/* Toolbar */}
      <div className="shrink-0 h-11 px-4 bg-white/95 border-b border-[#E4E6EB] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-[#374151] min-w-0">
          <Move className="w-3.5 h-3.5 text-[#1E3A8A] shrink-0" />
          <span className="truncate font-medium">
            {config.enabled
              ? 'Page 1 Preview · Drag fields or signature into place'
              : 'Facing Sheet is off (turn on toggle in sidebar to include as page 1)'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))}
            className="p-1.5 rounded hover:bg-[#F3F4F6] text-[#374151] cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-mono tabular-nums text-[#374151] w-11 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(2.2, Math.round((z + 0.15) * 100) / 100))}
            className="p-1.5 rounded hover:bg-[#F3F4F6] text-[#374151] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Reset zoom"
            onClick={() => setZoom(1)}
            className="p-1.5 rounded hover:bg-[#F3F4F6] text-[#374151] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Visible error / empty-output banner */}
      {(renderError || canvasIssue || (renderResult?.layerErrors?.length ?? 0) > 0) && (
        <div
          role="alert"
          className="shrink-0 flex flex-col gap-1 border-b border-red-300 bg-red-50 px-4 py-2 text-xs text-red-900"
        >
          {renderError && (
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{renderError}</span>
            </div>
          )}
          {canvasIssue && (
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{canvasIssue}</span>
            </div>
          )}
          {renderResult?.layerErrors.map((err, i) => (
            <div key={i} className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{err}</span>
            </div>
          ))}
        </div>
      )}

      {/* Scrollable A4 Stage */}
      <div className="flex-1 overflow-auto p-6 flex justify-center items-start studio-scroll">
        <div
          ref={pageFrameRef}
          onClick={() => onSelectField(null)}
          style={{ width: `${baseWidthPx}px` }}
          className="relative aspect-[210/297] shrink-0 bg-white shadow-[0_6px_28px_rgba(15,23,42,0.16)] select-none"
        >
          <div ref={canvasHostRef} className="w-full h-full" />

          {!hasSheetImage && (
            <div className="pointer-events-none absolute inset-x-0 top-10 flex flex-col items-center gap-2 text-center px-8">
              <div className="pointer-events-auto inline-flex flex-col items-center gap-2 rounded-lg border border-dashed border-[#9CA3AF] bg-white/90 px-5 py-4 text-xs text-[#4B5563]">
                <Upload className="w-5 h-5 text-[#1E3A8A]" />
                <span>Upload a PNG, JPG, or 1-page PDF facing sheet to align your fields.</span>
                <button
                  type="button"
                  onClick={onUploadSheetClick}
                  className="px-3 py-1.5 rounded-md bg-[#1E3A8A] text-white text-xs font-medium hover:bg-[#1E40AF] cursor-pointer"
                >
                  Choose file
                </button>
              </div>
            </div>
          )}

          {/* Draggable Field Overlays */}
          {config.fields.map((field) => {
            const box = renderResult?.fieldBoxes.find((b) => b.id === field.id);
            const isSelected = selectedFieldId === field.id;
            const overflows = Boolean(box?.overflows);
            const isDragging = dragState?.kind === 'field' && dragState.fieldId === field.id;
            const hasValue = Boolean(field.value.trim());

            return (
              <div
                key={field.id}
                data-fs-drag-field={field.id}
                onPointerDown={(e) => startFieldDrag(e, field)}
                style={{
                  left: `${field.xPct * 100}%`,
                  top: `${field.yPct * 100}%`,
                  width: box ? `${Math.max(0.08, box.widthPct) * 100}%` : '16%',
                  height: box ? `${Math.max(0.022, box.heightPct) * 100}%` : '2.6%',
                  transform: 'translateY(-78%)',
                }}
                title={`Drag to move ${field.label}`}
                className={`absolute rounded-[3px] cursor-grab active:cursor-grabbing transition-colors ${
                  overflows
                    ? 'border border-amber-500 bg-amber-400/10'
                    : isSelected || isDragging
                    ? 'border border-[#1E3A8A] bg-[#1E3A8A]/[0.06]'
                    : hasValue
                    ? 'border border-transparent hover:border-[#1E3A8A]/55 hover:bg-[#1E3A8A]/[0.04]'
                    : 'border border-dashed border-[#6B7280]/60 bg-white/50 hover:border-[#1E3A8A]'
                }`}
              >
                {(!hasValue || isSelected || isDragging || overflows) && (
                  <span
                    className={`pointer-events-none absolute -top-4 left-0 px-1 py-0.2 rounded text-[9px] font-medium whitespace-nowrap leading-tight ${
                      overflows
                        ? 'bg-amber-600 text-white'
                        : isSelected || isDragging
                        ? 'bg-[#1E3A8A] text-white'
                        : 'bg-[#374151]/80 text-white'
                    }`}
                  >
                    {field.label}
                  </span>
                )}
              </div>
            );
          })}

          {/* Draggable & Resizable Signature Overlay */}
          {renderResult?.signatureBox && (
            <div
              data-fs-drag-signature="true"
              onPointerDown={(e) => {
                e.stopPropagation();
                onSelectField(null);
                setDragState({
                  kind: 'sig-move',
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  startXPct: config.signature.xPct,
                  startYPct: config.signature.yPct,
                });
              }}
              style={{
                left: `${renderResult.signatureBox.xPct * 100}%`,
                top: `${renderResult.signatureBox.yPct * 100}%`,
                width: `${renderResult.signatureBox.widthPct * 100}%`,
                height: `${renderResult.signatureBox.heightPct * 100}%`,
              }}
              title="Drag to move signature · Drag corner square to resize"
              className={`absolute rounded-[3px] cursor-grab active:cursor-grabbing ${
                renderResult.signatureBox.overflows
                  ? 'border border-amber-500 bg-amber-400/10'
                  : 'border border-dashed border-[#1E3A8A]/70 hover:bg-[#1E3A8A]/[0.04]'
              }`}
            >
              <span className="pointer-events-none absolute -top-4 left-0 px-1 rounded text-[9px] font-medium bg-[#0F766E] text-white leading-tight whitespace-nowrap">
                Signature
              </span>
              <div
                data-fs-resize-signature="true"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragState({
                    kind: 'sig-resize',
                    startClientX: e.clientX,
                    startWidthPct: config.signature.widthPct,
                  });
                }}
                className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 rounded-[2px] bg-[#1E3A8A] border border-white shadow cursor-nwse-resize"
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
