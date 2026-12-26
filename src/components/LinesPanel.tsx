import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { INK_SWATCHES } from '../constants/fontsAndPresets';
import type {
  BlockSpacingOverrides,
  BlockType,
  DocumentLine,
  HandwritingConfig,
  LineOverride,
  ParagraphAlignment,
  SpacingBlockType,
  SpacingOverrides,
  TextDirection,
  UnderlineOverride,
} from '../types/handwriting';
import {
  SPACING_BLOCK_LABELS,
  SPACING_BLOCK_TYPES,
  hasAnyBlockOverrideKey,
  hasAnyParagraphKey,
  hasAnySpacingKey,
  normalizeSpacingBlockType,
  resolveGlobalSpacing,
  resolveParagraph,
  resolveSpacing,
  type SpacingKey,
  type SpacingSource,
} from '../utils/spacingResolver';

interface LinesPanelProps {
  lines: DocumentLine[];
  overrides: Record<number, LineOverride>;
  blockSpacingOverrides: BlockSpacingOverrides;
  selectedLineIndex: number | null;
  config: HandwritingConfig;
  onSelectLine: (index: number) => void;
  onUpdateLineOverride: (index: number, patch: Partial<LineOverride>) => void;
  onResetLineOverride: (index: number) => void;
  onResetAllOverrides: () => void;
  onUpdateBlockSpacing: (
    blockType: SpacingBlockType,
    patch: Partial<SpacingOverrides>
  ) => void;
  onResetBlockSpacing: (blockType: SpacingBlockType) => void;
  onBatchApply: (
    scope: 'all' | 'headings' | 'normal',
    override: LineOverride
  ) => void;
  onEditRawLine: (index: number, nextRawLine: string) => void;
}

interface SpacingControlDef {
  key: SpacingKey;
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

const SPACING_CONTROLS: SpacingControlDef[] = [
  {
    key: 'letterGap',
    id: 'slider-lines-letter-gap',
    label: 'Letter Gap',
    min: 0.04,
    max: 0.4,
    step: 0.01,
    format: (v) => `${v.toFixed(2)}×o`,
  },
  {
    key: 'letterGapVariation',
    id: 'slider-lines-letter-var',
    label: 'Letter Gap Variation',
    min: 0,
    max: 0.8,
    step: 0.02,
    format: (v) => `±${Math.round(v * 100)}%`,
  },
  {
    key: 'wordGapRatio',
    id: 'slider-lines-word-gap',
    label: 'Word Gap',
    min: 0.35,
    max: 1.4,
    step: 0.02,
    format: (v) => `${v.toFixed(2)}×o`,
  },
  {
    key: 'wordGapVariation',
    id: 'slider-lines-word-var',
    label: 'Word Gap Variation',
    min: 0,
    max: 0.8,
    step: 0.02,
    format: (v) => `±${Math.round(v * 100)}%`,
  },
];

const ALIGNMENT_OPTIONS: Array<{ value: ParagraphAlignment; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
  { value: 'justify', label: 'Justify' },
];

function formatSourceLabel(source: SpacingSource): string {
  if (source === 'line') return 'Line';
  if (source === 'block') return 'Block type';
  return 'Default';
}

function formatSpacingSourceLabel(source: SpacingSource): string {
  if (source === 'line') return 'Line';
  if (source === 'block') return 'Block type';
  return 'Global';
}

function sourceBadgeClass(source: SpacingSource): string {
  if (source === 'line') {
    return 'bg-[#1E3A8A]/10 text-[#1E3A8A] border-[#1E3A8A]/25';
  }
  if (source === 'block') {
    return 'bg-[#0F766E]/10 text-[#0F766E] border-[#0F766E]/25';
  }
  return 'bg-[#F3F4F6] text-[#4B5563] border-[#D1D5DB]';
}

function formatBlockLabel(blockType: BlockType): string {
  if (blockType === 'paragraph') return 'Text';
  if (blockType === 'bullet') return 'Bullet';
  if (blockType === 'blank') return 'Blank';
  return blockType.toUpperCase();
}

function hasCustomOverride(ov: LineOverride | undefined): boolean {
  if (!ov) return false;
  return (
    (ov.lineSpacingMultiplier !== undefined && ov.lineSpacingMultiplier !== 1) ||
    ov.messiness !== undefined ||
    ov.pressureVariation !== undefined ||
    (ov.direction !== undefined && ov.direction !== 'auto') ||
    hasAnySpacingKey(ov) ||
    hasAnyParagraphKey(ov)
  );
}

export function LinesPanel({
  lines,
  overrides,
  blockSpacingOverrides,
  selectedLineIndex,
  config,
  onSelectLine,
  onUpdateLineOverride,
  onResetLineOverride,
  onResetAllOverrides,
  onUpdateBlockSpacing,
  onResetBlockSpacing,
  onBatchApply,
  onEditRawLine,
}: LinesPanelProps) {
  const [spacingScope, setSpacingScope] = useState<'block' | 'line'>('block');
  const [selectedBlockType, setSelectedBlockType] =
    useState<SpacingBlockType>('paragraph');

  const activeIndex =
    selectedLineIndex !== null && selectedLineIndex < lines.length
      ? selectedLineIndex
      : lines.length > 0
      ? 0
      : null;

  const selectedLine = activeIndex !== null ? lines[activeIndex] : null;
  const selectedOverride: LineOverride =
    activeIndex !== null ? overrides[activeIndex] ?? {} : {};

  const overrideCount = Object.values(overrides).filter(hasCustomOverride).length;
  const globalSpacing = resolveGlobalSpacing(config);
  const selectedBlockSpacing = blockSpacingOverrides[selectedBlockType];
  const resolvedLineSpacing = selectedLine
    ? resolveSpacing(
        config,
        blockSpacingOverrides,
        selectedLine.blockType,
        selectedOverride
      )
    : null;
  const selectedLineBlockNorm = selectedLine
    ? normalizeSpacingBlockType(selectedLine.blockType)
    : null;
  const selectedLineDirection: TextDirection = selectedLine
    ? selectedOverride.direction && selectedOverride.direction !== 'auto'
      ? selectedOverride.direction
      : selectedLine.direction
    : 'ltr';
  const resolvedLineParagraph = selectedLine
    ? resolveParagraph(
        config,
        blockSpacingOverrides,
        selectedLine.blockType,
        selectedLineDirection,
        selectedOverride
      )
    : null;

  const effectiveSpacing = selectedOverride.lineSpacingMultiplier ?? 1;
  const effectiveMessiness =
    selectedOverride.messiness !== undefined
      ? selectedOverride.messiness
      : config.messiness;
  const effectivePressure =
    selectedOverride.pressureVariation !== undefined
      ? selectedOverride.pressureVariation
      : config.pressureVariation;
  const effectiveDirection = selectedOverride.direction ?? 'auto';

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header Summary */}
      <div className="px-4 py-3 border-b border-[#E4E6EB] flex items-center justify-between gap-2">
        <div className="text-xs text-[#6B7280] font-mono tabular-nums">
          {lines.length} lines · {overrideCount} customized
        </div>
        {overrideCount > 0 && (
          <button
            type="button"
            onClick={onResetAllOverrides}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#DC2626] hover:underline cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset All</span>
          </button>
        )}
      </div>

      {lines.length === 0 ? (
        <div className="p-6 text-center text-sm text-[#6B7280]">
          Add text in the Content tab to fine-tune individual lines.
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Interactive Clickable Line List */}
          <div className="max-h-[42%] min-h-[160px] overflow-y-auto border-b border-[#E4E6EB] divide-y divide-[#F0F2F5] studio-scroll">
            {lines.map((line) => {
              const ov = overrides[line.index];
              const isSelected = activeIndex === line.index;
              const customized = hasCustomOverride(ov);

              const summaryParts: string[] = [];
              if (ov?.fontSizeMultiplier && ov.fontSizeMultiplier !== 1) {
                summaryParts.push(`${ov.fontSizeMultiplier.toFixed(2)}x size`);
              }
              if (ov?.lineSpacingMultiplier && ov.lineSpacingMultiplier !== 1) {
                summaryParts.push(`${ov.lineSpacingMultiplier.toFixed(2)}x space`);
              }
              if (ov?.messiness !== undefined) {
                summaryParts.push(`${Math.round(ov.messiness * 100)}% rand`);
              }
              if (ov?.inkColor) {
                summaryParts.push(ov.inkColor);
              }
              if (hasAnySpacingKey(ov)) {
                summaryParts.push('spacing');
              }
              if (ov?.alignment) {
                summaryParts.push(ov.alignment);
              }
              if (
                ov?.indentLeft !== undefined ||
                ov?.indentRight !== undefined ||
                ov?.indentFirstLine !== undefined
              ) {
                summaryParts.push('indent');
              }
              if (ov?.spaceBeforeRows || ov?.spaceAfterRows) {
                summaryParts.push('rows');
              }
              if (ov?.underlineOverride) {
                summaryParts.push(`ul:${ov.underlineOverride}`);
              }
              if (ov?.alignmentVariation !== undefined && ov.alignmentVariation > 0) {
                summaryParts.push(`±${ov.alignmentVariation}px`);
              }

              return (
                <button
                  key={line.index}
                  type="button"
                  onClick={() => onSelectLine(line.index)}
                  className={`w-full text-left px-4 py-2.5 transition-colors cursor-pointer flex items-start gap-3 ${
                    isSelected
                      ? 'bg-[#1E3A8A]/[0.06]'
                      : 'bg-white hover:bg-[#F9FAFB]'
                  }`}
                >
                  <span
                    className={`text-[11px] font-mono tabular-nums pt-0.5 shrink-0 ${
                      isSelected ? 'text-[#1E3A8A] font-semibold' : 'text-[#9CA3AF]'
                    }`}
                  >
                    {String(line.index + 1).padStart(2, '0')}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p
                        dir={line.direction}
                        className={`text-xs truncate ${
                          line.blockType === 'blank'
                            ? 'italic text-[#9CA3AF]'
                            : isSelected
                            ? 'font-semibold text-[#111827]'
                            : 'text-[#1F2937]'
                        }`}
                      >
                        {line.blockType === 'blank'
                          ? '(Blank line)'
                          : line.plainText}
                      </p>

                      {ov?.inkColor && (
                        <span
                          className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                          style={{ backgroundColor: ov.inkColor }}
                          title={`Custom ink: ${ov.inkColor}`}
                        />
                      )}
                    </div>

                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#6B7280] font-mono tabular-nums truncate">
                      <span>{formatBlockLabel(line.blockType)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {(ov?.direction && ov.direction !== 'auto'
                          ? ov.direction
                          : line.direction
                        ).toUpperCase()}
                      </span>
                      {line.inlineFontScale && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>[fs:{line.inlineFontScale}]</span>
                        </>
                      )}
                      {customized && summaryParts.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#1E3A8A] truncate">
                            {summaryParts.join(' · ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Line Inspector */}
          {selectedLine && activeIndex !== null && (
            <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#FAFAFB] studio-scroll">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#111827] font-mono tabular-nums">
                  Line {String(activeIndex + 1).padStart(2, '0')} ·{' '}
                  {formatBlockLabel(selectedLine.blockType)}
                </h3>
                {hasCustomOverride(selectedOverride) && (
                  <button
                    type="button"
                    onClick={() => onResetLineOverride(activeIndex)}
                    className="text-xs text-[#1E3A8A] hover:underline cursor-pointer"
                  >
                    Reset line
                  </button>
                )}
              </div>

              {/* Direct Line Text Edit */}
              <div className="space-y-1">
                <label
                  htmlFor="edit-line-text"
                  className="text-xs font-medium text-[#374151]"
                >
                  Line Text (Markdown)
                </label>
                <input
                  id="edit-line-text"
                  type="text"
                  dir="auto"
                  value={selectedLine.rawLine}
                  onChange={(e) => onEditRawLine(activeIndex, e.target.value)}
                  placeholder="(Blank line)"
                  className="w-full px-3 py-2 text-xs text-[#111827] bg-white border border-[#D1D5DB] rounded-md focus:border-[#1E3A8A] focus:outline-none"
                />
              </div>

              {/* Scoped Spacing Controls (Block type / Single line) */}
              <div className="rounded-lg border border-[#E4E6EB] bg-white p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-[#111827]">
                      Spacing Controls
                    </h4>
                    <p className="text-[10px] text-[#6B7280]">
                      Priority: line → block type → global
                    </p>
                  </div>
                  <div className="flex items-center gap-0.5 p-0.5 bg-[#EAECEF] rounded-md shrink-0">
                    <button
                      id="btn-spacing-scope-block"
                      type="button"
                      onClick={() => setSpacingScope('block')}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        spacingScope === 'block'
                          ? 'bg-white text-[#111827] shadow-xs'
                          : 'text-[#4B5563] hover:text-[#111827]'
                      }`}
                    >
                      Block type
                    </button>
                    <button
                      id="btn-spacing-scope-line"
                      type="button"
                      onClick={() => setSpacingScope('line')}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        spacingScope === 'line'
                          ? 'bg-white text-[#111827] shadow-xs'
                          : 'text-[#4B5563] hover:text-[#111827]'
                      }`}
                    >
                      Single line
                    </button>
                  </div>
                </div>

                {spacingScope === 'block' ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1 flex-wrap">
                      {SPACING_BLOCK_TYPES.map((bt) => {
                        const active = selectedBlockType === bt;
                        const hasOv = hasAnyBlockOverrideKey(blockSpacingOverrides[bt]);
                        return (
                          <button
                            key={bt}
                            id={`btn-spacing-block-${bt}`}
                            type="button"
                            onClick={() => setSelectedBlockType(bt)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#0F766E] text-white border-[#0F766E]'
                                : 'bg-white text-[#374151] border-[#D1D5DB] hover:border-[#0F766E]'
                            }`}
                          >
                            <span>{SPACING_BLOCK_LABELS[bt]}</span>
                            {hasOv && (
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  active ? 'bg-white' : 'bg-[#0F766E]'
                                }`}
                                aria-label="customized"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                      <span>
                        Editing <strong className="text-[#111827]">{SPACING_BLOCK_LABELS[selectedBlockType]}</strong> block defaults
                      </span>
                      {hasAnyBlockOverrideKey(selectedBlockSpacing) && (
                        <button
                          id="btn-reset-block-spacing"
                          type="button"
                          onClick={() => onResetBlockSpacing(selectedBlockType)}
                          className="text-[11px] font-medium text-[#0F766E] hover:underline cursor-pointer"
                        >
                          Reset block
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                      <span>
                        Editing{' '}
                        <strong className="text-[#111827] font-mono">
                          Line {String(activeIndex + 1).padStart(2, '0')}
                        </strong>{' '}
                        ({formatBlockLabel(selectedLine.blockType)})
                      </span>
                      {hasAnySpacingKey(selectedOverride) && (
                        <button
                          id="btn-reset-line-spacing"
                          type="button"
                          onClick={() =>
                            onUpdateLineOverride(activeIndex, {
                              letterGap: undefined,
                              letterGapVariation: undefined,
                              wordGapRatio: undefined,
                              wordGapVariation: undefined,
                            })
                          }
                          className="text-[11px] font-medium text-[#1E3A8A] hover:underline cursor-pointer"
                        >
                          Reset line spacing
                        </button>
                      )}
                    </div>
                    {!selectedLineBlockNorm && (
                      <p className="text-[10px] text-[#6B7280]">
                        Block-type overrides apply to Title (H1), H2, H3, Paragraph, and Bullet. This line inherits from Global.
                      </p>
                    )}
                  </div>
                )}

                <div className="space-y-3 pt-1">
                  {SPACING_CONTROLS.map((ctrl) => {
                    const isBlockScope = spacingScope === 'block';
                    const blockOwnValue = selectedBlockSpacing?.[ctrl.key];
                    const effectiveField = isBlockScope
                      ? {
                          value: blockOwnValue ?? globalSpacing[ctrl.key],
                          source: (blockOwnValue !== undefined
                            ? 'block'
                            : 'global') as SpacingSource,
                          canReset: blockOwnValue !== undefined,
                          resetTargetLabel: 'global',
                        }
                      : {
                          value: resolvedLineSpacing![ctrl.key].value,
                          source: resolvedLineSpacing![ctrl.key].source,
                          canReset: selectedOverride[ctrl.key] !== undefined,
                          resetTargetLabel:
                            resolvedLineSpacing![ctrl.key].parentSource === 'block'
                              ? 'block type'
                              : 'global',
                        };

                    return (
                      <div key={ctrl.key} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <label
                            htmlFor={ctrl.id}
                            className="font-medium text-[#374151]"
                          >
                            {ctrl.label}
                          </label>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              data-spacing-source={ctrl.key}
                              className={`px-1.5 py-0.5 text-[10px] font-medium rounded border leading-none ${sourceBadgeClass(
                                effectiveField.source
                              )}`}
                            >
                              {formatSpacingSourceLabel(effectiveField.source)}
                            </span>
                            <span
                              data-spacing-value={ctrl.key}
                              className="font-mono tabular-nums text-[#111827] font-medium min-w-[42px] text-right"
                            >
                              {ctrl.format(effectiveField.value)}
                            </span>
                            {effectiveField.canReset && (
                              <button
                                id={`${ctrl.id}-reset`}
                                type="button"
                                title={`Reset to ${effectiveField.resetTargetLabel}`}
                                onClick={() => {
                                  if (isBlockScope) {
                                    onUpdateBlockSpacing(selectedBlockType, {
                                      [ctrl.key]: undefined,
                                    });
                                  } else {
                                    onUpdateLineOverride(activeIndex, {
                                      [ctrl.key]: undefined,
                                    });
                                  }
                                }}
                                className="text-[10px] text-[#6B7280] hover:text-[#111827] inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span className="sr-only">Reset</span>
                              </button>
                            )}
                          </div>
                        </div>
                        <input
                          id={ctrl.id}
                          type="range"
                          min={ctrl.min}
                          max={ctrl.max}
                          step={ctrl.step}
                          value={effectiveField.value}
                          onChange={(e) => {
                            const nextVal = parseFloat(e.target.value);
                            if (isBlockScope) {
                              onUpdateBlockSpacing(selectedBlockType, {
                                [ctrl.key]: nextVal,
                              });
                            } else {
                              onUpdateLineOverride(activeIndex, {
                                [ctrl.key]: nextVal,
                              });
                            }
                          }}
                          className="studio-slider"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Scoped Paragraph Controls (Block type / Single line) */}
              {(() => {
                const isBlockScope = spacingScope === 'block';
                const blockOv = selectedBlockSpacing;
                const updatePara = (patch: Partial<SpacingOverrides>) => {
                  if (isBlockScope) {
                    onUpdateBlockSpacing(selectedBlockType, patch);
                  } else {
                    onUpdateLineOverride(activeIndex, patch as Partial<LineOverride>);
                  }
                };
                const getNumField = (
                  key:
                    | 'indentLeft'
                    | 'indentRight'
                    | 'indentFirstLine'
                    | 'spaceBeforeRows'
                    | 'spaceAfterRows'
                    | 'fontSizeMultiplier'
                    | 'alignmentVariation',
                  fallback: number
                ) => {
                  if (isBlockScope) {
                    const own = blockOv?.[key];
                    return {
                      value: own ?? fallback,
                      source: (own !== undefined ? 'block' : 'global') as SpacingSource,
                      canReset: own !== undefined,
                      resetTarget: 'default',
                    };
                  }
                  const res = resolvedLineParagraph![key];
                  return {
                    value: res.value,
                    source: res.source,
                    canReset: selectedOverride[key] !== undefined,
                    resetTarget: res.parentSource === 'block' ? 'block type' : 'default',
                  };
                };

                const effAlign = isBlockScope
                  ? {
                      value: blockOv?.alignment ?? 'left',
                      source: (blockOv?.alignment !== undefined
                        ? 'block'
                        : 'global') as SpacingSource,
                      canReset: blockOv?.alignment !== undefined,
                      resetTarget: 'default',
                    }
                  : {
                      value: resolvedLineParagraph!.alignment.value,
                      source: resolvedLineParagraph!.alignment.source,
                      canReset: selectedOverride.alignment !== undefined,
                      resetTarget:
                        resolvedLineParagraph!.alignment.parentSource === 'block'
                          ? 'block type'
                          : 'default',
                    };

                const effInk = isBlockScope
                  ? {
                      value: blockOv?.inkColor ?? config.inkColor,
                      source: (blockOv?.inkColor !== undefined
                        ? 'block'
                        : 'global') as SpacingSource,
                      canReset: blockOv?.inkColor !== undefined,
                      resetTarget: 'default',
                    }
                  : {
                      value: resolvedLineParagraph!.inkColor.value,
                      source: resolvedLineParagraph!.inkColor.source,
                      canReset: selectedOverride.inkColor !== undefined,
                      resetTarget:
                        resolvedLineParagraph!.inkColor.parentSource === 'block'
                          ? 'block type'
                          : 'default',
                    };

                const effUnderline = isBlockScope
                  ? {
                      value: (blockOv?.underlineOverride ?? null) as UnderlineOverride | null,
                      source: (blockOv?.underlineOverride !== undefined
                        ? 'block'
                        : 'global') as SpacingSource,
                      canReset: blockOv?.underlineOverride !== undefined,
                      resetTarget: 'default',
                    }
                  : {
                      value: resolvedLineParagraph!.underlineOverride.value,
                      source: resolvedLineParagraph!.underlineOverride.source,
                      canReset: selectedOverride.underlineOverride !== undefined,
                      resetTarget:
                        resolvedLineParagraph!.underlineOverride.parentSource === 'block'
                          ? 'block type'
                          : 'default',
                    };

                const sliderRows: Array<{
                  key:
                    | 'indentLeft'
                    | 'indentRight'
                    | 'indentFirstLine'
                    | 'spaceBeforeRows'
                    | 'spaceAfterRows'
                    | 'fontSizeMultiplier'
                    | 'alignmentVariation';
                  id: string;
                  label: string;
                  min: number;
                  max: number;
                  step: number;
                  defaultVal: number;
                  format: (v: number) => string;
                  isInt?: boolean;
                }> = [
                  {
                    key: 'indentLeft',
                    id: 'slider-para-indent-left',
                    label: 'Left Indent',
                    min: 0,
                    max: 200,
                    step: 2,
                    defaultVal: 0,
                    format: (v) => `${Math.round(v)}px`,
                  },
                  {
                    key: 'indentRight',
                    id: 'slider-para-indent-right',
                    label: 'Right Indent',
                    min: 0,
                    max: 200,
                    step: 2,
                    defaultVal: 0,
                    format: (v) => `${Math.round(v)}px`,
                  },
                  {
                    key: 'indentFirstLine',
                    id: 'slider-para-indent-first',
                    label: 'First-Line Indent',
                    min: -60,
                    max: 160,
                    step: 2,
                    defaultVal: 0,
                    format: (v) => `${Math.round(v)}px`,
                  },
                  {
                    key: 'spaceBeforeRows',
                    id: 'slider-para-space-before',
                    label: 'Space Before',
                    min: 0,
                    max: 6,
                    step: 1,
                    defaultVal: 0,
                    format: (v) => `${Math.round(v)} ${Math.round(v) === 1 ? 'row' : 'rows'}`,
                    isInt: true,
                  },
                  {
                    key: 'spaceAfterRows',
                    id: 'slider-para-space-after',
                    label: 'Space After',
                    min: 0,
                    max: 6,
                    step: 1,
                    defaultVal: 0,
                    format: (v) => `${Math.round(v)} ${Math.round(v) === 1 ? 'row' : 'rows'}`,
                    isInt: true,
                  },
                  {
                    key: 'fontSizeMultiplier',
                    id: 'line-font-mult',
                    label: 'Text Size',
                    min: 0.5,
                    max: 3.0,
                    step: 0.05,
                    defaultVal: 1,
                    format: (v) => `${v.toFixed(2)}×`,
                  },
                  {
                    key: 'alignmentVariation',
                    id: 'slider-para-align-var',
                    label: 'Alignment Variation',
                    min: 0,
                    max: 12,
                    step: 0.5,
                    defaultVal: 0,
                    format: (v) => (v === 0 ? 'Off' : `±${v.toFixed(1)}px`),
                  },
                ];

                const hasScopeParaOverride = isBlockScope
                  ? hasAnyParagraphKey(blockOv)
                  : hasAnyParagraphKey(selectedOverride);

                return (
                  <div className="rounded-lg border border-[#E4E6EB] bg-white p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold text-[#111827]">
                          Paragraph Controls
                        </h4>
                        <p className="text-[10px] text-[#6B7280]">
                          {isBlockScope
                            ? `Block: ${SPACING_BLOCK_LABELS[selectedBlockType]}`
                            : `Line ${String(activeIndex + 1).padStart(2, '0')}`}{' '}
                          · line → block type → default
                        </p>
                      </div>
                      {hasScopeParaOverride && (
                        <button
                          id="btn-reset-para-scope"
                          type="button"
                          onClick={() =>
                            updatePara({
                              alignment: undefined,
                              indentLeft: undefined,
                              indentRight: undefined,
                              indentFirstLine: undefined,
                              spaceBeforeRows: undefined,
                              spaceAfterRows: undefined,
                              fontSizeMultiplier: undefined,
                              inkColor: undefined,
                              underlineOverride: undefined,
                              alignmentVariation: undefined,
                            })
                          }
                          className="text-[11px] font-medium text-[#1E3A8A] hover:underline cursor-pointer shrink-0"
                        >
                          Reset paragraph
                        </button>
                      )}
                    </div>

                    {/* Alignment */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-[#374151]">Alignment</span>
                        <div className="flex items-center gap-1.5">
                          <span
                            data-para-source="alignment"
                            className={`px-1.5 py-0.5 text-[10px] font-medium rounded border leading-none ${sourceBadgeClass(
                              effAlign.source
                            )}`}
                          >
                            {formatSourceLabel(effAlign.source)}
                          </span>
                          {effAlign.canReset && (
                            <button
                              id="btn-para-alignment-reset"
                              type="button"
                              title={`Reset to ${effAlign.resetTarget}`}
                              onClick={() => updatePara({ alignment: undefined })}
                              className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-4 gap-1 p-0.5 bg-[#EAECEF] rounded-md">
                        {ALIGNMENT_OPTIONS.map((opt) => {
                          const active = effAlign.value === opt.value;
                          return (
                            <button
                              key={opt.value}
                              id={`btn-para-align-${opt.value}`}
                              type="button"
                              onClick={() => updatePara({ alignment: opt.value })}
                              className={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                                active
                                  ? 'bg-white text-[#111827] shadow-xs'
                                  : 'text-[#4B5563] hover:text-[#111827]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[10px] text-[#6B7280]">
                        Arabic defaults to right. Left/Right refer to visual page sides. Justify widens word gaps only (skips last line &amp; &gt;2× gaps).
                      </p>
                    </div>

                    {/* Sliders */}
                    <div className="space-y-2.5">
                      {sliderRows.map((row) => {
                        const field = getNumField(row.key, row.defaultVal);
                        return (
                          <div key={row.key} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <label htmlFor={row.id} className="font-medium text-[#374151]">
                                {row.label}
                              </label>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  data-para-source={row.key}
                                  className={`px-1.5 py-0.5 text-[10px] font-medium rounded border leading-none ${sourceBadgeClass(
                                    field.source
                                  )}`}
                                >
                                  {formatSourceLabel(field.source)}
                                </span>
                                <span
                                  data-para-value={row.key}
                                  className="font-mono tabular-nums text-[#111827] font-medium min-w-[46px] text-right"
                                >
                                  {row.format(field.value)}
                                </span>
                                {field.canReset && (
                                  <button
                                    id={`${row.id}-reset`}
                                    type="button"
                                    title={`Reset to ${field.resetTarget}`}
                                    onClick={() => updatePara({ [row.key]: undefined })}
                                    className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                            <input
                              id={row.id}
                              type="range"
                              min={row.min}
                              max={row.max}
                              step={row.step}
                              value={field.value}
                              onChange={(e) => {
                                const raw = row.isInt
                                  ? parseInt(e.target.value, 10)
                                  : parseFloat(e.target.value);
                                updatePara({ [row.key]: raw });
                              }}
                              className="studio-slider"
                            />
                          </div>
                        );
                      })}
                    </div>

                    {/* Underline On / Off */}
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-[#374151]">Underline</span>
                        <div className="flex items-center gap-1.5">
                          <span
                            data-para-source="underlineOverride"
                            className={`px-1.5 py-0.5 text-[10px] font-medium rounded border leading-none ${sourceBadgeClass(
                              effUnderline.source
                            )}`}
                          >
                            {formatSourceLabel(effUnderline.source)}
                          </span>
                          {effUnderline.canReset && (
                            <button
                              id="btn-para-underline-reset"
                              type="button"
                              title={`Reset to ${effUnderline.resetTarget}`}
                              onClick={() => updatePara({ underlineOverride: undefined })}
                              className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#EAECEF] rounded-md">
                        {(
                          [
                            { id: 'inherit', label: 'Inherit', val: undefined },
                            { id: 'on', label: 'On', val: 'on' as UnderlineOverride },
                            { id: 'off', label: 'Off', val: 'off' as UnderlineOverride },
                          ] as const
                        ).map((opt) => {
                          const active =
                            opt.val === undefined
                              ? effUnderline.value === null
                              : effUnderline.value === opt.val;
                          return (
                            <button
                              key={opt.id}
                              id={`btn-para-underline-${opt.id}`}
                              type="button"
                              onClick={() => updatePara({ underlineOverride: opt.val })}
                              className={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                                active
                                  ? 'bg-white text-[#111827] shadow-xs'
                                  : 'text-[#4B5563] hover:text-[#111827]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Ink Color */}
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-[#374151]">Ink Color</span>
                        <div className="flex items-center gap-1.5">
                          <span
                            data-para-source="inkColor"
                            className={`px-1.5 py-0.5 text-[10px] font-medium rounded border leading-none ${sourceBadgeClass(
                              effInk.source
                            )}`}
                          >
                            {formatSourceLabel(effInk.source)}
                          </span>
                          <span className="font-mono uppercase text-[#6B7280]">
                            {effInk.value}
                          </span>
                          {effInk.canReset && (
                            <button
                              id="btn-para-ink-reset"
                              type="button"
                              title={`Reset to ${effInk.resetTarget}`}
                              onClick={() => updatePara({ inkColor: undefined })}
                              className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {INK_SWATCHES.map((swatch) => {
                          const active =
                            effInk.value.toLowerCase() === swatch.hex.toLowerCase() &&
                            effInk.canReset;
                          return (
                            <button
                              key={swatch.hex}
                              type="button"
                              title={swatch.name}
                              onClick={() => updatePara({ inkColor: swatch.hex })}
                              className={`w-6 h-6 rounded-full border transition-transform cursor-pointer ${
                                active
                                  ? 'ring-2 ring-offset-1 ring-[#1E3A8A] scale-105 border-white'
                                  : 'border-black/15 hover:scale-105'
                              }`}
                              style={{ backgroundColor: swatch.hex }}
                            />
                          );
                        })}
                        <label className="ml-auto inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-[#374151] border border-[#D1D5DB] rounded-md bg-white hover:border-[#1E3A8A] cursor-pointer">
                          <input
                            type="color"
                            value={effInk.value}
                            onChange={(e) => updatePara({ inkColor: e.target.value })}
                            className="w-3.5 h-3.5 border-0 p-0 bg-transparent cursor-pointer"
                          />
                          <span>Pick</span>
                        </label>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Line Spacing Multiplier (0.5x - 4.0x) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="line-spacing-mult" className="font-medium text-[#374151]">
                    Line Spacing
                  </label>
                  <span className="font-mono tabular-nums text-[#1E3A8A] font-medium">
                    {effectiveSpacing.toFixed(2)}x
                  </span>
                </div>
                <input
                  id="line-spacing-mult"
                  type="range"
                  min={0.5}
                  max={4.0}
                  step={0.05}
                  value={effectiveSpacing}
                  onChange={(e) =>
                    onUpdateLineOverride(activeIndex, {
                      lineSpacingMultiplier: parseFloat(e.target.value),
                    })
                  }
                  className="studio-slider"
                />
              </div>

              {/* Per-Line Character / Line Randomness */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="line-messiness" className="font-medium text-[#374151]">
                    Character Randomness
                  </label>
                  <div className="flex items-center gap-2">
                    {selectedOverride.messiness !== undefined && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateLineOverride(activeIndex, { messiness: undefined })
                        }
                        className="text-[11px] text-[#6B7280] hover:text-[#1E3A8A] cursor-pointer"
                      >
                        Use global
                      </button>
                    )}
                    <span className="font-mono tabular-nums text-[#4B5563]">
                      {Math.round(effectiveMessiness * 100)}%
                      {selectedOverride.messiness === undefined ? ' (global)' : ''}
                    </span>
                  </div>
                </div>
                <input
                  id="line-messiness"
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={effectiveMessiness}
                  onChange={(e) =>
                    onUpdateLineOverride(activeIndex, {
                      messiness: parseFloat(e.target.value),
                    })
                  }
                  className="studio-slider"
                />
              </div>

              {/* Per-Line Pen Pressure Variation */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="line-pressure" className="font-medium text-[#374151]">
                    Pen Pressure Variation
                  </label>
                  <div className="flex items-center gap-2">
                    {selectedOverride.pressureVariation !== undefined && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateLineOverride(activeIndex, {
                            pressureVariation: undefined,
                          })
                        }
                        className="text-[11px] text-[#6B7280] hover:text-[#1E3A8A] cursor-pointer"
                      >
                        Use global
                      </button>
                    )}
                    <span className="font-mono tabular-nums text-[#4B5563]">
                      {Math.round(effectivePressure * 100)}%
                      {selectedOverride.pressureVariation === undefined ? ' (global)' : ''}
                    </span>
                  </div>
                </div>
                <input
                  id="line-pressure"
                  type="range"
                  min={0}
                  max={3}
                  step={0.05}
                  value={effectivePressure}
                  onChange={(e) =>
                    onUpdateLineOverride(activeIndex, {
                      pressureVariation: parseFloat(e.target.value),
                    })
                  }
                  className="studio-slider"
                />
              </div>

              {/* Direction Override */}
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-xs font-medium text-[#374151]">Line Direction</span>
                <div className="flex items-center gap-1 p-0.5 bg-[#EAECEF] rounded-md">
                  {(['auto', 'ltr', 'rtl'] as Array<'auto' | TextDirection>).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => onUpdateLineOverride(activeIndex, { direction: dir })}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded uppercase transition-colors cursor-pointer ${
                        effectiveDirection === dir
                          ? 'bg-white text-[#111827] shadow-xs'
                          : 'text-[#4B5563] hover:text-[#111827]'
                      }`}
                    >
                      {dir}
                    </button>
                  ))}
                </div>
              </div>

              {/* Batch Apply Actions */}
              <div className="pt-2 border-t border-[#E4E6EB] space-y-2">
                <p className="text-[11px] font-medium text-[#6B7280]">
                  Batch-apply this line&apos;s style settings
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onBatchApply('all', selectedOverride)}
                    className="py-1.5 px-2 text-xs font-medium text-[#111827] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] hover:text-[#1E3A8A] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    All Lines
                  </button>
                  <button
                    type="button"
                    onClick={() => onBatchApply('headings', selectedOverride)}
                    className="py-1.5 px-2 text-xs font-medium text-[#111827] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] hover:text-[#1E3A8A] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Headings
                  </button>
                  <button
                    type="button"
                    onClick={() => onBatchApply('normal', selectedOverride)}
                    className="py-1.5 px-2 text-xs font-medium text-[#111827] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] hover:text-[#1E3A8A] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Body Lines
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
