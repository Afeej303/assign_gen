import { Download, Loader2 } from 'lucide-react';
import { STYLE_PRESETS } from '../constants/fontsAndPresets';

interface TopHeaderProps {
  activePresetId: string | null;
  onSelectPreset: (presetId: string) => void;
  onExportPdf: () => void;
  isExportingPdf: boolean;
  hasPages: boolean;
}

const SHORT_PRESET_LABELS: Record<string, string> = {
  'ballpoint-notebook': 'Fine 0.3mm',
  'pencil-draft': 'Pencil',
  'gel-clean': 'Gel 0.7mm',
  'scanned-vintage': 'Scanned',
  'arabic-manuscript': 'Arabic',
};

export function TopHeader({
  activePresetId,
  onSelectPreset,
  onExportPdf,
  isExportingPdf,
  hasPages,
}: TopHeaderProps) {
  return (
    <header className="h-14 shrink-0 bg-white border-b border-[#E4E6EB] px-4 lg:px-6 flex items-center justify-between gap-4 lg:gap-8">
      {/* Zone 1: Single-line Brand Wordmark */}
      <span className="font-[var(--font-display)] text-base lg:text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
        Scripta Studio
      </span>

      {/* Zone 2: Clean single-line text preset links */}
      <nav
        aria-label="Style presets"
        className="hidden md:flex items-center gap-6 text-sm font-medium text-[#4B5563]"
      >
        {STYLE_PRESETS.map((preset) => {
          const isActive = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectPreset(preset.id)}
              title={preset.subtitle}
              className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]/40 rounded-sm ${
                isActive
                  ? 'text-[#1E3A8A] font-semibold'
                  : 'text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              {SHORT_PRESET_LABELS[preset.id] ?? preset.name}
              {isActive && (
                <span className="absolute left-0 right-0 -bottom-[17px] h-[2px] bg-[#1E3A8A]" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Single Primary Action */}
      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onExportPdf}
          disabled={!hasPages || isExportingPdf}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#1E3A8A] hover:bg-[#1E40AF] active:bg-[#172554] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1E3A8A]"
        >
          {isExportingPdf ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Download className="w-4 h-4" />
          )}
          <span>{isExportingPdf ? 'Building PDF…' : 'Export PDF'}</span>
        </button>
      </div>
    </header>
  );
}
