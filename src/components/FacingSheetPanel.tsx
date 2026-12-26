import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Dices,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { INK_SWATCHES } from '../constants/fontsAndPresets';
import type {
  FacingSheetConfig,
  FacingSheetField,
  FacingSheetStyle,
  FacingSheetTemplate,
} from '../types/facingSheet';

interface FacingSheetPanelProps {
  config: FacingSheetConfig;
  templates: FacingSheetTemplate[];
  hasSheetImage: boolean;
  hasSignatureImage: boolean;
  selectedFieldId: string | null;
  pdfPageWarning: string | null;
  layerErrors?: string[];
  sheetDimensions?: { width: number; height: number } | null;
  missingGlyphChars: string[];
  overflowingFields: string[];
  signatureOverflows: boolean;
  onSelectField: (id: string | null) => void;
  onUpdateConfig: (patch: Partial<FacingSheetConfig>) => void;
  onUpdateStyle: (patch: Partial<FacingSheetStyle>) => void;
  onUploadSheet: (file: File) => Promise<void>;
  onClearSheet: () => void;
  onUploadSignature: (file: File) => Promise<void>;
  onClearSignature: () => void;
  onSaveTemplate: (name: string) => void;
  onApplyTemplate: (templateId: string) => void;
  onDeleteTemplate: (templateId: string) => void;
  onClearAllBrowserData: () => Promise<void>;
}

export function FacingSheetPanel({
  config,
  templates,
  hasSheetImage,
  hasSignatureImage,
  selectedFieldId,
  pdfPageWarning,
  layerErrors = [],
  sheetDimensions = null,
  missingGlyphChars,
  overflowingFields,
  signatureOverflows,
  onSelectField,
  onUpdateConfig,
  onUpdateStyle,
  onUploadSheet,
  onClearSheet,
  onUploadSignature,
  onClearSignature,
  onSaveTemplate,
  onApplyTemplate,
  onDeleteTemplate,
  onClearAllBrowserData,
}: FacingSheetPanelProps) {
  const sheetInputRef = useRef<HTMLInputElement | null>(null);
  const sigInputRef = useRef<HTMLInputElement | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const handleSheetChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await onUploadSheet(file);
    e.target.value = '';
  };

  const handleSigChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await onUploadSignature(file);
    e.target.value = '';
  };

  const updateField = (id: string, patch: Partial<FacingSheetField>) => {
    onUpdateConfig({
      fields: config.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    });
  };

  const removeField = (id: string) => {
    onUpdateConfig({
      fields: config.fields.filter((f) => f.id !== id),
    });
    if (selectedFieldId === id) onSelectField(null);
  };

  const addField = () => {
    const nextIdx = config.fields.length + 1;
    const newId = `field_${Date.now()}_${nextIdx}`;
    const last = config.fields[config.fields.length - 1];
    const nextY = last ? Math.min(0.92, last.yPct + 0.036) : 0.2;
    const nextX = last ? last.xPct : 0.54;
    onUpdateConfig({
      fields: [
        ...config.fields,
        {
          id: newId,
          label: `Field ${nextIdx}`,
          value: '',
          xPct: nextX,
          yPct: nextY,
        },
      ],
    });
    onSelectField(newId);
  };

  const handleSaveTemplate = () => {
    const trimmed = templateName.trim();
    if (!trimmed) return;
    onSaveTemplate(trimmed);
    setTemplateName('');
  };

  const hasWarnings =
    missingGlyphChars.length > 0 ||
    overflowingFields.length > 0 ||
    signatureOverflows ||
    layerErrors.length > 0 ||
    Boolean(pdfPageWarning);

  return (
    <div className="p-4 space-y-5 overflow-y-auto h-full studio-scroll">
      {/* Enable toggle & privacy note */}
      <section className="space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">Facing Sheet</h2>
            <p className="text-[11px] text-[#6B7280] mt-0.5">
              Optional page 1 before answer sheets. When off or empty, export stays unchanged.
            </p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
            <input
              id="toggle-facing-sheet-enabled"
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => onUpdateConfig({ enabled: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-9 h-5 bg-[#D1D5DB] rounded-full peer peer-checked:bg-[#1E3A8A] transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4" />
          </label>
        </div>

        <p className="text-[11px] text-[#0F766E] bg-[#0F766E]/[0.06] border border-[#0F766E]/20 rounded-md px-2.5 py-1.5">
          Your sheet, details, and signature stay only in this browser.
        </p>
      </section>

      {/* Warnings */}
      {hasWarnings && (
        <section
          role="alert"
          className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-950"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>Check before exporting</span>
          </div>
          {pdfPageWarning && <p>{pdfPageWarning}</p>}
          {missingGlyphChars.length > 0 && (
            <p>
              Missing glyphs:{' '}
              <span className="font-mono font-semibold">
                {missingGlyphChars.join(' ')}
              </span>
            </p>
          )}
          {overflowingFields.length > 0 && (
            <p>
              Overflows page:{' '}
              <span className="font-semibold">{overflowingFields.join(', ')}</span>
            </p>
          )}
          {signatureOverflows && <p>Signature extends outside page bounds.</p>}
          {layerErrors.map((err, i) => (
            <p key={i} className="text-red-700 font-medium">{err}</p>
          ))}
        </section>
      )}

      <hr className="border-[#E4E6EB]" />

      {/* Sheet Upload */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#111827]">Sheet Template Image / PDF</h3>
          {hasSheetImage && (
            <button
              id="btn-clear-facing-sheet"
              type="button"
              onClick={onClearSheet}
              className="inline-flex items-center gap-1 text-[11px] text-[#DC2626] hover:underline cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Remove</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-[#E4E6EB] bg-[#FAFAFB]">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#111827] truncate">
              {hasSheetImage
                ? config.sheetFileName || 'Uploaded facing sheet'
                : 'Upload PNG, JPG, or 1-page PDF'}
            </p>
            <p className="text-[11px] text-[#6B7280]">
              {hasSheetImage && sheetDimensions
                ? `${sheetDimensions.width} × ${sheetDimensions.height} px · fitted to A4`
                : 'Fitted to A4 without stretching or paper effects'}
            </p>
          </div>
          <button
            id="btn-upload-facing-sheet"
            type="button"
            onClick={() => sheetInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] rounded-md transition-colors cursor-pointer shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{hasSheetImage ? 'Replace' : 'Upload'}</span>
          </button>
          <input
            ref={sheetInputRef}
            id="input-facing-sheet-file"
            type="file"
            accept="image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf"
            onChange={(e) => void handleSheetChange(e)}
            className="hidden"
          />
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Reusable Position Templates */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold text-[#111827]">Saved Position Templates</h3>
        <div className="flex items-center gap-1.5">
          <input
            id="input-fs-template-name"
            type="text"
            value={templateName}
            onChange={(e) => setTemplateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveTemplate();
            }}
            placeholder="Template name (e.g. Semester form)"
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-[#D1D5DB] rounded-md focus:border-[#1E3A8A] focus:outline-none"
          />
          <button
            id="btn-save-fs-template"
            type="button"
            disabled={!templateName.trim()}
            onClick={handleSaveTemplate}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#1E3A8A] hover:bg-[#1E40AF] disabled:opacity-45 rounded-md cursor-pointer shrink-0"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>
        </div>

        {templates.length === 0 ? (
          <p className="text-[11px] text-[#6B7280]">
            Drag fields into place, then save their positions to reuse later.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-[120px] overflow-y-auto studio-scroll">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-[#E4E6EB] bg-white"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#111827] truncate">{tpl.name}</p>
                  <p className="text-[10px] text-[#6B7280] font-mono">
                    {tpl.fields.length} fields
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onApplyTemplate(tpl.id)}
                    className="px-2 py-1 text-[11px] font-medium text-[#1E3A8A] bg-[#1E3A8A]/[0.06] hover:bg-[#1E3A8A]/[0.12] rounded cursor-pointer"
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    title="Delete template"
                    onClick={() => onDeleteTemplate(tpl.id)}
                    className="p-1 text-[#6B7280] hover:text-[#DC2626] rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Fields */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#111827]">
            Fields ({config.fields.length})
          </h3>
          <button
            id="btn-add-fs-field"
            type="button"
            onClick={addField}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#1E3A8A] border border-[#1E3A8A]/30 hover:bg-[#1E3A8A]/[0.06] rounded-md cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Add field</span>
          </button>
        </div>
        <p className="text-[11px] text-[#6B7280]">
          Drag any field label on the preview to position it.
        </p>

        {config.fields.length === 0 && (
          <p className="rounded-lg border border-dashed border-[#D1D5DB] bg-[#FAFAFB] px-3 py-3 text-center text-[11px] text-[#6B7280]">
            No fields yet. Click &ldquo;Add field&rdquo; to place text on the sheet.
          </p>
        )}

        <div className="space-y-2">
          {config.fields.map((field) => {
            const isSelected = selectedFieldId === field.id;
            const isOverflowing = overflowingFields.includes(field.label);
            const effSize = field.fontSize ?? config.style.fontSize;
            return (
              <div
                key={field.id}
                onClick={() => onSelectField(field.id)}
                className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
                  isOverflowing
                    ? 'border-amber-400 bg-amber-50/40'
                    : isSelected
                    ? 'border-[#1E3A8A] bg-[#1E3A8A]/[0.03]'
                    : 'border-[#E4E6EB] bg-white'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    aria-label="Field label"
                    value={field.label}
                    onChange={(e) => updateField(field.id, { label: e.target.value })}
                    className="flex-1 min-w-0 px-1.5 py-0.5 text-[11px] font-semibold text-[#111827] bg-transparent border border-transparent hover:border-[#D1D5DB] focus:border-[#1E3A8A] focus:bg-white rounded focus:outline-none"
                  />
                  <span className="text-[10px] font-mono tabular-nums text-[#6B7280] shrink-0">
                    {Math.round(field.xPct * 100)}%, {Math.round(field.yPct * 100)}%
                  </span>
                  <button
                    type="button"
                    title={`Remove ${field.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeField(field.id);
                    }}
                    className="p-1 text-[#9CA3AF] hover:text-[#DC2626] rounded cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>

                <input
                  type="text"
                  data-fs-field-input={field.id}
                  value={field.value}
                  onChange={(e) => updateField(field.id, { value: e.target.value })}
                  placeholder={`Enter ${field.label.toLowerCase()}…`}
                  className="w-full px-2.5 py-1.5 text-xs text-[#111827] bg-white border border-[#D1D5DB] rounded-md focus:border-[#1E3A8A] focus:outline-none"
                />

                <div className="flex items-center gap-2 text-[10px]">
                  <span className="text-[#6B7280] shrink-0">Size</span>
                  <input
                    type="range"
                    min={14}
                    max={64}
                    step={1}
                    value={effSize}
                    onChange={(e) =>
                      updateField(field.id, { fontSize: parseInt(e.target.value, 10) })
                    }
                    className="studio-slider flex-1"
                  />
                  <span className="font-mono tabular-nums text-[#374151] w-8 text-right">
                    {effSize}px
                  </span>
                  {field.fontSize !== undefined && (
                    <button
                      type="button"
                      title="Use default size"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateField(field.id, { fontSize: undefined });
                      }}
                      className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Separate My Handwriting Controls */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-[#111827]">
              Facing Sheet Handwriting
            </h3>
            <p className="text-[10px] text-[#6B7280]">
              Independent from the Style tab
            </p>
          </div>
          <button
            id="btn-fs-reroll-seed"
            type="button"
            onClick={() => onUpdateStyle({ seed: config.style.seed + 1 })}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#1E3A8A] border border-[#D1D5DB] hover:border-[#1E3A8A] bg-white rounded-md cursor-pointer"
          >
            <Dices className="w-3.5 h-3.5" />
            <span>Re-roll</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="slider-fs-size" className="font-medium text-[#374151]">
                Default Size
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {config.style.fontSize}px
              </span>
            </div>
            <input
              id="slider-fs-size"
              type="range"
              min={16}
              max={56}
              step={1}
              value={config.style.fontSize}
              onChange={(e) => onUpdateStyle({ fontSize: parseInt(e.target.value, 10) })}
              className="studio-slider"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="slider-fs-stroke-width" className="font-medium text-[#374151]">
                Stroke Width
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {config.style.strokeWidth.toFixed(1)}px
              </span>
            </div>
            <input
              id="slider-fs-stroke-width"
              type="range"
              min={2.5}
              max={14}
              step={0.1}
              value={config.style.strokeWidth}
              onChange={(e) => onUpdateStyle({ strokeWidth: parseFloat(e.target.value) })}
              className="studio-slider"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#374151]">Ink Color</span>
            <span className="font-mono uppercase text-[#6B7280]">
              {config.style.inkColor}
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {INK_SWATCHES.map((swatch) => {
              const active =
                config.style.inkColor.toLowerCase() === swatch.hex.toLowerCase();
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  title={swatch.name}
                  onClick={() => onUpdateStyle({ inkColor: swatch.hex })}
                  className={`w-6 h-6 rounded-full border cursor-pointer transition-transform ${
                    active
                      ? 'ring-2 ring-offset-1 ring-[#1E3A8A] scale-105 border-white'
                      : 'border-black/15 hover:scale-105'
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}
            <label className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#374151] border border-[#D1D5DB] rounded bg-white cursor-pointer">
              <input
                type="color"
                value={config.style.inkColor}
                onChange={(e) => onUpdateStyle({ inkColor: e.target.value })}
                className="w-3.5 h-3.5 border-0 p-0 bg-transparent cursor-pointer"
              />
              <span>Pick</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="slider-fs-letter-var" className="font-medium text-[#374151]">
                Letter Gap Var
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                ±{Math.round(config.style.letterGapVariation * 100)}%
              </span>
            </div>
            <input
              id="slider-fs-letter-var"
              type="range"
              min={0}
              max={0.8}
              step={0.02}
              value={config.style.letterGapVariation}
              onChange={(e) =>
                onUpdateStyle({ letterGapVariation: parseFloat(e.target.value) })
              }
              className="studio-slider"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="slider-fs-word-var" className="font-medium text-[#374151]">
                Word Gap Var
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                ±{Math.round(config.style.wordGapVariation * 100)}%
              </span>
            </div>
            <input
              id="slider-fs-word-var"
              type="range"
              min={0}
              max={0.8}
              step={0.02}
              value={config.style.wordGapVariation}
              onChange={(e) =>
                onUpdateStyle({ wordGapVariation: parseFloat(e.target.value) })
              }
              className="studio-slider"
            />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor="slider-fs-jitter" className="font-medium text-[#374151]">
              Baseline Jitter
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {config.style.baselineJitter.toFixed(1)}px
            </span>
          </div>
          <input
            id="slider-fs-jitter"
            type="range"
            min={0}
            max={6}
            step={0.2}
            value={config.style.baselineJitter}
            onChange={(e) =>
              onUpdateStyle({ baselineJitter: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Signature */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#111827]">Signature</h3>
          {hasSignatureImage && (
            <button
              id="btn-clear-fs-signature"
              type="button"
              onClick={onClearSignature}
              className="inline-flex items-center gap-1 text-[11px] text-[#DC2626] hover:underline cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Remove</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-[#E4E6EB] bg-[#FAFAFB]">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#111827] truncate">
              {hasSignatureImage ? 'Signature loaded' : 'Upload signature image'}
            </p>
            <p className="text-[11px] text-[#6B7280]">
              White background removed · zero variation added
            </p>
          </div>
          <button
            id="btn-upload-fs-signature"
            type="button"
            onClick={() => sigInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] rounded-md cursor-pointer shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{hasSignatureImage ? 'Replace' : 'Upload'}</span>
          </button>
          <input
            ref={sigInputRef}
            id="input-fs-signature-file"
            type="file"
            accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
            onChange={(e) => void handleSigChange(e)}
            className="hidden"
          />
        </div>

        {hasSignatureImage && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="slider-fs-sig-threshold" className="font-medium text-[#374151]">
                  BG Removal
                </label>
                <span className="font-mono tabular-nums text-[#4B5563]">
                  {Math.round(config.signature.whiteThreshold * 100)}%
                </span>
              </div>
              <input
                id="slider-fs-sig-threshold"
                type="range"
                min={0.25}
                max={0.98}
                step={0.01}
                value={config.signature.whiteThreshold}
                onChange={(e) =>
                  onUpdateConfig({
                    signature: {
                      ...config.signature,
                      whiteThreshold: parseFloat(e.target.value),
                    },
                  })
                }
                className="studio-slider"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="slider-fs-sig-size" className="font-medium text-[#374151]">
                  Width
                </label>
                <span className="font-mono tabular-nums text-[#4B5563]">
                  {Math.round(config.signature.widthPct * 100)}%
                </span>
              </div>
              <input
                id="slider-fs-sig-size"
                type="range"
                min={0.05}
                max={0.55}
                step={0.01}
                value={config.signature.widthPct}
                onChange={(e) =>
                  onUpdateConfig({
                    signature: {
                      ...config.signature,
                      widthPct: parseFloat(e.target.value),
                    },
                  })
                }
                className="studio-slider"
              />
            </div>
          </div>
        )}
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Clear browser data */}
      <section className="flex items-center justify-between gap-2 pb-2">
        <span className="text-[11px] text-[#6B7280]">Browser storage</span>
        {!confirmClearAll ? (
          <button
            id="btn-fs-clear-all"
            type="button"
            onClick={() => setConfirmClearAll(true)}
            className="text-[11px] font-medium text-[#DC2626] hover:underline cursor-pointer"
          >
            Clear saved details &amp; images
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button
              id="btn-fs-clear-all-confirm"
              type="button"
              onClick={() => {
                setConfirmClearAll(false);
                void onClearAllBrowserData();
              }}
              className="px-2 py-1 text-[11px] font-medium text-white bg-[#DC2626] rounded cursor-pointer"
            >
              Confirm clear
            </button>
            <button
              type="button"
              onClick={() => setConfirmClearAll(false)}
              className="text-[11px] text-[#4B5563] hover:underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
