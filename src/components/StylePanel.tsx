import React, { useRef, useState } from 'react';
import { Dices, Upload, X } from 'lucide-react';
import {
  ARABIC_FONTS,
  ENGLISH_FONTS,
  INK_SWATCHES,
  MY_HANDWRITING_FONT,
} from '../constants/fontsAndPresets';
import { PEN_PROFILE_LIST } from '../constants/penProfiles';
import { CURSIVE_CONNECTED_FONTS } from '../utils/canvasRenderer';
import type {
  FontWeightPreference,
  HandwritingConfig,
  PenProfileId,
  WritingTool,
} from '../types/handwriting';

interface StylePanelProps {
  config: HandwritingConfig;
  onUpdateConfig: (patch: Partial<HandwritingConfig>) => void;
  onUploadCustomFont: (script: 'english' | 'arabic', file: File) => Promise<void>;
  onClearCustomFont: (script: 'english' | 'arabic') => void;
  onReseed: () => void;
  onOpenGlyphEditor?: () => void;
}

const TOOLS: Array<{ id: WritingTool; label: string; note: string }> = [
  { id: 'ballpoint', label: 'Ballpoint', note: 'Crisp narrow nib, subtle flow' },
  { id: 'pencil', label: 'Pencil', note: 'Dry graphite tooth & soft shade' },
  { id: 'gel', label: 'Gel Ink', note: 'Dark uniform liquid saturation' },
  { id: 'marker', label: 'Marker', note: 'Broad translucent wet stroke' },
];

const WEIGHT_OPTIONS: Array<{ value: FontWeightPreference; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 200, label: '200' },
  { value: 300, label: '300' },
  { value: 400, label: '400' },
  { value: 500, label: '500' },
];

export function StylePanel({
  config,
  onUpdateConfig,
  onUploadCustomFont,
  onClearCustomFont,
  onReseed,
  onOpenGlyphEditor,
}: StylePanelProps) {
  const [fontTab, setFontTab] = useState<'english' | 'arabic'>('english');
  const engFontInputRef = useRef<HTMLInputElement | null>(null);
  const arFontInputRef = useRef<HTMLInputElement | null>(null);

  const visibleFonts = fontTab === 'english' ? ENGLISH_FONTS : ARABIC_FONTS;
  const activeFontFamily =
    fontTab === 'english' ? config.englishFont : config.arabicFont;
  const activeCustomFont =
    fontTab === 'english' ? config.customEnglishFont : config.customArabicFont;
  const isMyHandwriting =
    !config.customEnglishFont && config.englishFont === MY_HANDWRITING_FONT;
  const isCursiveEnglish =
    !config.customEnglishFont && CURSIVE_CONNECTED_FONTS.has(config.englishFont);
  const disableLatinFontFx = isCursiveEnglish || isMyHandwriting;

  const handleFontFile = async (
    script: 'english' | 'arabic',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (file) {
      await onUploadCustomFont(script, file);
    }
    e.target.value = '';
  };

  const handleSelectPenProfile = (profileId: PenProfileId) => {
    const spec = PEN_PROFILE_LIST.find((p) => p.id === profileId);
    if (!spec) return;
    onUpdateConfig({
      penProfile: profileId,
      tool: spec.defaultTool,
    });
  };

  return (
    <div className="p-4 space-y-6 overflow-y-auto h-full studio-scroll">
      {/* Physical Pen Tip Profile (0.3 mm / 0.5 mm / 0.7 mm) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111827]">Pen Tip Profile</h2>
          <span className="text-[11px] font-mono tabular-nums text-[#6B7280]">
            Physical Width
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {PEN_PROFILE_LIST.map((profile) => {
            const active = config.penProfile === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                onClick={() => handleSelectPenProfile(profile.id)}
                title={profile.description}
                className={`text-left p-2.5 rounded-lg border transition-all cursor-pointer ${
                  active
                    ? 'border-[#1E3A8A] bg-[#1E3A8A]/[0.05]'
                    : 'border-[#E4E6EB] bg-white hover:border-[#9CA3AF]'
                }`}
              >
                <div className="text-xs font-semibold text-[#111827] leading-tight">
                  {profile.name}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#1E3A8A] mt-0.5">
                  {profile.nominalWidthLabel}
                </div>
              </button>
            );
          })}
        </div>

        {/* Separated Font Weight & Ink Density */}
        <div className="grid grid-cols-1 gap-3 pt-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#374151]">Font Weight</span>
            <div className="flex items-center gap-0.5 p-0.5 bg-[#F3F4F6] rounded-md">
              {WEIGHT_OPTIONS.map((opt) => (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => onUpdateConfig({ fontWeight: opt.value })}
                  className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded transition-colors cursor-pointer ${
                    config.fontWeight === opt.value
                      ? 'bg-white text-[#111827] shadow-xs font-medium'
                      : 'text-[#4B5563] hover:text-[#111827]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-ink-density" className="font-medium text-[#374151]">
                Ink Density (Darkness)
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {Math.round(config.inkDensity * 100)}%
              </span>
            </div>
            <input
              id="slider-ink-density"
              type="range"
              min={0.65}
              max={1.0}
              step={0.01}
              value={config.inkDensity}
              onChange={(e) =>
                onUpdateConfig({ inkDensity: parseFloat(e.target.value) })
              }
              className="studio-slider"
            />
          </div>
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Handwriting Font Library */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#111827]">Handwriting Font</h2>
          <div className="flex items-center gap-1 p-0.5 bg-[#F3F4F6] rounded-md">
            <button
              type="button"
              onClick={() => setFontTab('english')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                fontTab === 'english'
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              English ({ENGLISH_FONTS.length})
            </button>
            <button
              type="button"
              onClick={() => setFontTab('arabic')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                fontTab === 'arabic'
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              Arabic ({ARABIC_FONTS.length})
            </button>
          </div>
        </div>

        {/* Custom Font Upload Bar */}
        <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-[#E4E6EB] bg-[#FAFAFB]">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#111827] truncate">
              {activeCustomFont
                ? `Custom ${fontTab === 'english' ? 'English' : 'Arabic'}: ${activeCustomFont.name}`
                : `Upload custom ${fontTab === 'english' ? 'English' : 'Arabic'} font`}
            </p>
            <p className="text-[11px] text-[#6B7280]">
              Supports .ttf, .woff, .woff2, .otf
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {activeCustomFont && (
              <button
                type="button"
                onClick={() => onClearCustomFont(fontTab)}
                title="Remove custom font"
                className="p-1.5 text-[#6B7280] hover:text-[#DC2626] rounded hover:bg-[#FEE2E2]/60 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                (fontTab === 'english' ? engFontInputRef : arFontInputRef).current?.click()
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#D1D5DB] hover:border-[#1E3A8A] rounded-md transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload</span>
            </button>
          </div>
          <input
            ref={engFontInputRef}
            type="file"
            accept=".ttf,.woff,.woff2,.otf"
            onChange={(e) => void handleFontFile('english', e)}
            className="hidden"
          />
          <input
            ref={arFontInputRef}
            type="file"
            accept=".ttf,.woff,.woff2,.otf"
            onChange={(e) => void handleFontFile('arabic', e)}
            className="hidden"
          />
        </div>

        {/* Live Font Preview Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[268px] overflow-y-auto pr-1 studio-scroll">
          {visibleFonts.map((font) => {
            const isSelected = !activeCustomFont && activeFontFamily === font.family;
            const previewWeight =
              font.script === 'arabic' && font.supportedWeights?.includes(300)
                ? 300
                : 400;
            return (
              <button
                key={font.family}
                type="button"
                onClick={() => {
                  if (fontTab === 'english') {
                    onUpdateConfig({ englishFont: font.family, customEnglishFont: null });
                  } else {
                    onUpdateConfig({ arabicFont: font.family, customArabicFont: null });
                  }
                }}
                className={`text-left p-2.5 rounded-lg border transition-all cursor-pointer ${
                  isSelected
                    ? 'border-[#1E3A8A] bg-[#1E3A8A]/[0.04]'
                    : 'border-[#E4E6EB] bg-white hover:border-[#9CA3AF]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2 mb-1">
                  <span className="text-xs font-semibold text-[#111827] truncate">
                    {font.name}
                  </span>
                  <span className="text-[11px] text-[#6B7280] truncate">{font.vibe}</span>
                </div>
                {font.family === MY_HANDWRITING_FONT ? (
                  <p className="text-[12px] leading-snug text-[#262b63] truncate">
                    Your 4 scanned pen sheets · no warp, texture, or rotation
                  </p>
                ) : (
                  <p
                    dir={font.script === 'arabic' ? 'rtl' : 'ltr'}
                    style={{
                      fontFamily: `"${font.family}", cursive, serif`,
                      fontWeight: previewWeight,
                      fontFeatureSettings: '"calt" 1, "salt" 1',
                      color: config.inkColor,
                    }}
                    className="text-[18px] leading-snug truncate"
                  >
                    {font.sample}
                  </p>
                )}
              </button>
            );
          })}
        </div>

        {isMyHandwriting && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] text-blue-900">
            <span>
              Latin text uses scanned PNG glyphs with real advance widths, no warp/texture/rotation, and original ink color. Arabic stays unchanged.
            </span>
            {onOpenGlyphEditor && (
              <button
                type="button"
                onClick={onOpenGlyphEditor}
                className="shrink-0 rounded-md border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-50 cursor-pointer"
              >
                Edit glyphs
              </button>
            )}
          </div>
        )}
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Ink Medium & Color */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-[#111827]">Ink Medium</h2>
        <div className="grid grid-cols-2 gap-2">
          {TOOLS.map((tool) => {
            const active = config.tool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onUpdateConfig({ tool: tool.id })}
                className={`text-left p-2.5 rounded-lg border transition-all cursor-pointer ${
                  active
                    ? 'border-[#1E3A8A] bg-[#1E3A8A]/[0.04]'
                    : 'border-[#E4E6EB] bg-white hover:border-[#9CA3AF]'
                }`}
              >
                <div className="text-xs font-semibold text-[#111827]">{tool.label}</div>
                <div className="text-[11px] text-[#6B7280] mt-0.5 leading-snug">
                  {tool.note}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Ink Color */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111827]">Ink Color</h2>
          <span className="text-xs font-mono tabular-nums text-[#6B7280] uppercase">
            {config.inkColor}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {INK_SWATCHES.map((swatch) => {
            const active = config.inkColor.toLowerCase() === swatch.hex.toLowerCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                title={swatch.name}
                onClick={() => onUpdateConfig({ inkColor: swatch.hex })}
                className={`w-7 h-7 rounded-full border transition-transform cursor-pointer ${
                  active
                    ? 'ring-2 ring-offset-2 ring-[#1E3A8A] scale-105 border-white'
                    : 'border-black/15 hover:scale-105'
                }`}
                style={{ backgroundColor: swatch.hex }}
              />
            );
          })}

          <label
            title="Custom ink color"
            className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#374151] border border-[#D1D5DB] rounded-md bg-white hover:border-[#1E3A8A] cursor-pointer"
          >
            <input
              type="color"
              value={config.inkColor}
              onChange={(e) => onUpdateConfig({ inkColor: e.target.value })}
              className="w-4 h-4 border-0 p-0 bg-transparent cursor-pointer"
            />
            <span>Custom</span>
          </label>
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Organic Realism & Stroke Physics */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111827]">Stroke Variation &amp; Realism</h2>
          <button
            type="button"
            onClick={onReseed}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A8A] hover:underline cursor-pointer"
          >
            <Dices className="w-3.5 h-3.5" />
            <span>Randomize</span>
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-messiness" className="font-medium text-[#374151]">
              Natural Irregularity &amp; Drift
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.messiness * 100)}%
            </span>
          </div>
          <input
            id="slider-messiness"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.messiness}
            onChange={(e) => onUpdateConfig({ messiness: parseFloat(e.target.value) })}
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Subtle per-letter scale, rotation, 1D baseline drift, margin variance, and word-level RTL jitter.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-letter-ink" className="font-medium text-[#374151]">
              Letter-to-Letter Ink Variation
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.letterInkVariation * 100)}%
            </span>
          </div>
          <input
            id="slider-letter-ink"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.letterInkVariation}
            onChange={(e) =>
              onUpdateConfig({ letterInkVariation: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Correlated glyph-to-glyph opacity and saturation rhythm across neighboring letters and Arabic clusters.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-pressure" className="font-medium text-[#374151]">
              Pen Pressure Drift
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.pressureVariation * 100)}%
            </span>
          </div>
          <input
            id="slider-pressure"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.pressureVariation}
            onChange={(e) =>
              onUpdateConfig({ pressureVariation: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Slowly changing baseline pressure tendency across words and lines.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-ink-flow" className="font-medium text-[#374151]">
              Subtle Within-Stroke Flow
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.inkFlowVariation * 100)}%
            </span>
          </div>
          <input
            id="slider-ink-flow"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.inkFlowVariation}
            onChange={(e) =>
              onUpdateConfig({ inkFlowVariation: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Restrained secondary tonal smoothness inside continuous strokes without speckles.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-ink-accumulation" className="font-medium text-[#374151]">
              Junction Ink Accumulation
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.inkAccumulation * 100)}%
            </span>
          </div>
          <input
            id="slider-ink-accumulation"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.inkAccumulation}
            onChange={(e) =>
              onUpdateConfig({ inkAccumulation: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Geometry-aware Beer-Lambert darkening at stroke crossings, tight bends, and connected joins.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-terminal-variation" className="font-medium text-[#374151]">
              Stroke Ending Variation
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.terminalVariation * 100)}%
            </span>
          </div>
          <input
            id="slider-terminal-variation"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.terminalVariation}
            onChange={(e) =>
              onUpdateConfig({ terminalVariation: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Subtle pen-down contact richness and pen-lift easing at open stroke beginnings and endings.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-roughness" className="font-medium text-[#374151]">
              Micro Edge Irregularity
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.edgeRoughness * 100)}%
            </span>
          </div>
          <input
            id="slider-roughness"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={config.edgeRoughness}
            onChange={(e) =>
              onUpdateConfig({ edgeRoughness: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Sub-pixel outline perturbation keeping fine loops and Arabic ligatures crisp.
          </p>
        </div>

        <label
          className={`flex items-start gap-2.5 pt-1 ${
            disableLatinFontFx ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            checked={isMyHandwriting ? false : config.glyphVariantMixing}
            disabled={disableLatinFontFx}
            onChange={(e) =>
              onUpdateConfig({ glyphVariantMixing: e.target.checked })
            }
            className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] disabled:cursor-not-allowed cursor-pointer"
          />
          <div>
            <span className="block text-xs font-medium text-[#374151]">
              Multi-Variant Glyph Mixing
              {isMyHandwriting ? (
                <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                  (built into My Handwriting)
                </span>
              ) : isCursiveEnglish ? (
                <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                  (print Latin only)
                </span>
              ) : null}
            </span>
            <span className="block text-[11px] text-[#6B7280]">
              {isMyHandwriting
                ? 'My Handwriting automatically cycles your 4 scanned variants with no consecutive repeats.'
                : isCursiveEnglish
                ? 'Disabled for connected cursive fonts to preserve letter joins.'
                : 'Subtly alternates monoline companion glyphs on repeated lowercase letters.'}
            </span>
          </div>
        </label>

        <label
          className={`flex items-start gap-2.5 pt-1 ${
            disableLatinFontFx ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            checked={isMyHandwriting ? false : config.latinGlyphWarp}
            disabled={disableLatinFontFx}
            onChange={(e) =>
              onUpdateConfig({ latinGlyphWarp: e.target.checked })
            }
            className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] disabled:cursor-not-allowed cursor-pointer"
          />
          <div>
            <span className="block text-xs font-medium text-[#374151]">
              Per-Glyph Shape Warp
              <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                {isMyHandwriting
                  ? '(off for My Handwriting)'
                  : isCursiveEnglish
                  ? '(print Latin only)'
                  : '(prototype)'}
              </span>
            </span>
            <span className="block text-[11px] text-[#6B7280]">
              {isMyHandwriting
                ? 'Disabled so scanned PNG glyphs stay unwarped and upright.'
                : isCursiveEnglish
                ? 'Disabled for connected cursive fonts to preserve letter joins.'
                : 'Applies smooth slant, taper, and stem-bow variation to each print Latin glyph. Arabic unchanged.'}
            </span>
          </div>
        </label>

        <label
          className={`flex items-start gap-2.5 pt-1 ${
            isMyHandwriting ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            checked={isMyHandwriting ? false : config.latinInkTexture}
            disabled={isMyHandwriting}
            onChange={(e) =>
              onUpdateConfig({ latinInkTexture: e.target.checked })
            }
            className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] disabled:cursor-not-allowed cursor-pointer"
          />
          <div>
            <span className="block text-xs font-medium text-[#374151]">
              Ballpoint Ink Texture
              <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                {isMyHandwriting ? '(off for My Handwriting)' : '(Latin only)'}
              </span>
            </span>
            <span className="block text-[11px] text-[#6B7280]">
              {isMyHandwriting
                ? 'Disabled so scanned PNG ink stays exactly as scanned.'
                : 'Adds fine ballpoint grain and subtle darkness variation inside Latin letter strokes in the chosen ink color. Arabic unchanged.'}
            </span>
          </div>
        </label>
      </section>
    </div>
  );
}
