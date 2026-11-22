import { RotateCcw } from 'lucide-react';
import { INK_SWATCHES } from '../constants/fontsAndPresets';
import type {
  BlockType,
  DocumentLine,
  HandwritingConfig,
  LineOverride,
  TextDirection,
} from '../types/handwriting';

interface LinesPanelProps {
  lines: DocumentLine[];
  overrides: Record<number, LineOverride>;
  selectedLineIndex: number | null;
  config: HandwritingConfig;
  onSelectLine: (index: number) => void;
  onUpdateLineOverride: (index: number, patch: Partial<LineOverride>) => void;
  onResetLineOverride: (index: number) => void;
  onResetAllOverrides: () => void;
  onBatchApply: (
    scope: 'all' | 'headings' | 'normal',
    override: LineOverride
  ) => void;
  onEditRawLine: (index: number, nextRawLine: string) => void;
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
    (ov.fontSizeMultiplier !== undefined && ov.fontSizeMultiplier !== 1) ||
    (ov.lineSpacingMultiplier !== undefined && ov.lineSpacingMultiplier !== 1) ||
    ov.messiness !== undefined ||
    ov.pressureVariation !== undefined ||
    ov.inkColor !== undefined ||
    (ov.direction !== undefined && ov.direction !== 'auto')
  );
}

export function LinesPanel({
  lines,
  overrides,
  selectedLineIndex,
  config,
  onSelectLine,
  onUpdateLineOverride,
  onResetLineOverride,
  onResetAllOverrides,
  onBatchApply,
  onEditRawLine,
}: LinesPanelProps) {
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

  const effectiveSize = selectedOverride.fontSizeMultiplier ?? 1;
  const effectiveSpacing = selectedOverride.lineSpacingMultiplier ?? 1;
  const effectiveMessiness =
    selectedOverride.messiness !== undefined
      ? selectedOverride.messiness
      : config.messiness;
  const effectivePressure =
    selectedOverride.pressureVariation !== undefined
      ? selectedOverride.pressureVariation
      : config.pressureVariation;
  const effectiveInk = selectedOverride.inkColor ?? config.inkColor;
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

              {/* Font Size Multiplier (0.5x - 3.0x) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="line-font-mult" className="font-medium text-[#374151]">
                    Font Size Multiplier
                  </label>
                  <span className="font-mono tabular-nums text-[#1E3A8A] font-medium">
                    {effectiveSize.toFixed(2)}x
                  </span>
                </div>
                <input
                  id="line-font-mult"
                  type="range"
                  min={0.5}
                  max={3.0}
                  step={0.05}
                  value={effectiveSize}
                  onChange={(e) =>
                    onUpdateLineOverride(activeIndex, {
                      fontSizeMultiplier: parseFloat(e.target.value),
                    })
                  }
                  className="studio-slider"
                />
              </div>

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
                  max={1}
                  step={0.02}
                  value={effectivePressure}
                  onChange={(e) =>
                    onUpdateLineOverride(activeIndex, {
                      pressureVariation: parseFloat(e.target.value),
                    })
                  }
                  className="studio-slider"
                />
              </div>

              {/* Per-Line Script Ink Color */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#374151]">Line Ink Color</span>
                  <div className="flex items-center gap-2">
                    {selectedOverride.inkColor && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateLineOverride(activeIndex, { inkColor: undefined })
                        }
                        className="text-[11px] text-[#6B7280] hover:text-[#1E3A8A] cursor-pointer"
                      >
                        Use global
                      </button>
                    )}
                    <span className="font-mono tabular-nums text-[#6B7280] uppercase">
                      {effectiveInk}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {INK_SWATCHES.map((swatch) => {
                    const active =
                      selectedOverride.inkColor?.toLowerCase() ===
                      swatch.hex.toLowerCase();
                    return (
                      <button
                        key={swatch.hex}
                        type="button"
                        title={swatch.name}
                        onClick={() =>
                          onUpdateLineOverride(activeIndex, { inkColor: swatch.hex })
                        }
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
                      value={effectiveInk}
                      onChange={(e) =>
                        onUpdateLineOverride(activeIndex, { inkColor: e.target.value })
                      }
                      className="w-3.5 h-3.5 border-0 p-0 bg-transparent cursor-pointer"
                    />
                    <span>Pick</span>
                  </label>
                </div>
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
