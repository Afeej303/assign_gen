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
  hasArabic?: boolean;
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
  hasArabic = false,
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
  const showFontOnlyControls = !isMyHandwriting || hasArabic;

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
      {/* Physical Pen Tip Profile (0.3 mm / 0.5 mm / 0.7 mm) & Ink Density */}
      <section className="space-y-2.5">
        {showFontOnlyControls && (
          <>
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
          </>
        )}

        {/* Separated Font Weight & Ink Density */}
        <div className={`grid grid-cols-1 gap-3 ${showFontOnlyControls ? 'pt-1' : ''}`}>
          {showFontOnlyControls && (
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
          )}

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
          <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
            <div className="flex items-start justify-between gap-2 text-[11px] text-blue-950">
              <span>
                Centerline redraw with unified ink color, subtle smooth variation, per-word baseline offset, and varied word gaps. Arabic stays unchanged.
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

            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor="slider-mh-stroke-width" className="font-medium text-slate-800">
                      Stroke Width
                    </label>
                    <span className="font-mono tabular-nums text-slate-700">
                      {(config.myHandwritingStrokeWidth ?? 7).toFixed(1)} px
                    </span>
                  </div>
                  <input
                    id="slider-mh-stroke-width"
                    type="range"
                    min={2.5}
                    max={14}
                    step={0.1}
                    value={config.myHandwritingStrokeWidth ?? 7}
                    onChange={(e) => {
                      const nextW = parseFloat(e.target.value);
                      onUpdateConfig({
                        myHandwritingStrokeWidth: nextW,
                        myHandwritingStrokeToORatio: Math.round((nextW / 61.13) * 1000) / 1000,
                      });
                    }}
                    className="studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor="input-mh-o-ratio" className="font-medium text-slate-800">
                      Stroke / &ldquo;o&rdquo; Ratio
                    </label>
                    <span className="font-mono text-[10px] text-slate-500">
                      o≈61px
                    </span>
                  </div>
                  <input
                    id="input-mh-o-ratio"
                    type="number"
                    min={0.04}
                    max={0.25}
                    step={0.005}
                    value={config.myHandwritingStrokeToORatio ?? 0.115}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (!Number.isFinite(val)) return;
                      const clamped = Math.max(0.04, Math.min(0.25, val));
                      const nextW = Math.round(clamped * 61.13 * 10) / 10;
                      onUpdateConfig({
                        myHandwritingStrokeToORatio: clamped,
                        myHandwritingStrokeWidth: Math.max(2.5, Math.min(14, nextW)),
                      });
                    }}
                    className="w-full rounded-md border border-blue-200 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor="slider-mh-smoothing" className="font-medium text-slate-800">
                      Smoothing
                    </label>
                    <span className="font-mono tabular-nums text-slate-700">
                      {Math.round((config.myHandwritingSmoothing ?? 0.45) * 100)}%
                    </span>
                  </div>
                  <input
                    id="slider-mh-smoothing"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={config.myHandwritingSmoothing ?? 0.45}
                    onChange={(e) =>
                      onUpdateConfig({ myHandwritingSmoothing: parseFloat(e.target.value) })
                    }
                    className="studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <label htmlFor="slider-mh-pressure" className="font-medium text-slate-800">
                      Pressure Strength
                    </label>
                    <span className="font-mono tabular-nums text-slate-700">
                      {Math.round((config.myHandwritingPressureStrength ?? 0.5) * 100)}%
                    </span>
                  </div>
                  <input
                    id="slider-mh-pressure"
                    type="range"
                    min={0}
                    max={3}
                    step={0.05}
                    value={config.myHandwritingPressureStrength ?? 0.5}
                    onChange={(e) =>
                      onUpdateConfig({ myHandwritingPressureStrength: parseFloat(e.target.value) })
                    }
                    className="studio-slider"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="slider-mh-pressure-variance" className="font-medium text-slate-800">
                    Pressure Variance
                  </label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {Math.round((config.pressureVariation ?? 0.44) * 100)}%
                  </span>
                </div>
                <input
                  id="slider-mh-pressure-variance"
                  type="range"
                  min={0}
                  max={3}
                  step={0.05}
                  value={config.pressureVariation ?? 0.44}
                  onChange={(e) =>
                    onUpdateConfig({ pressureVariation: parseFloat(e.target.value) })
                  }
                  className="studio-slider"
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-600">
              Smooths pixel kinks while keeping corners/loops. Pressure (0–300%) strengthens downstrokes &amp; pools; Variance shifts pressure naturally across letters and words.
            </p>

            <div className="grid grid-cols-2 gap-3 pt-0.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="slider-mh-line-slope" className="font-medium text-slate-800">
                    Line Slope
                  </label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {Math.round((config.myHandwritingLineSlope ?? 0.15) * 100)}%
                  </span>
                </div>
                <input
                  id="slider-mh-line-slope"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={config.myHandwritingLineSlope ?? 0.15}
                  onChange={(e) =>
                    onUpdateConfig({ myHandwritingLineSlope: parseFloat(e.target.value) })
                  }
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="slider-mh-line-wave" className="font-medium text-slate-800">
                    Line Wave
                  </label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {Math.round((config.myHandwritingLineWave ?? 0.15) * 100)}%
                  </span>
                </div>
                <input
                  id="slider-mh-line-wave"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={config.myHandwritingLineWave ?? 0.15}
                  onChange={(e) =>
                    onUpdateConfig({ myHandwritingLineWave: parseFloat(e.target.value) })
                  }
                  className="studio-slider"
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-600">
              Per-line seeded slope and slow wave (0% = off). Letters and underlines follow the curve smoothly without colliding with neighbouring lines.
            </p>

            <div className="grid grid-cols-2 gap-3 pt-0.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="slider-mh-taper-strength" className="font-medium text-slate-800">
                    Taper Strength
                  </label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {Math.round((config.myHandwritingTaperStrength ?? 0.35) * 100)}%
                  </span>
                </div>
                <input
                  id="slider-mh-taper-strength"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.myHandwritingTaperStrength ?? 0.35}
                  onChange={(e) =>
                    onUpdateConfig({ myHandwritingTaperStrength: parseFloat(e.target.value) })
                  }
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="slider-mh-taper-length" className="font-medium text-slate-800">
                    Taper Length
                  </label>
                  <span className="font-mono tabular-nums text-slate-700">
                    {Math.round((config.myHandwritingTaperLengthPct ?? 0.12) * 100)}%
                  </span>
                </div>
                <input
                  id="slider-mh-taper-length"
                  type="range"
                  min={0.04}
                  max={0.35}
                  step={0.01}
                  value={config.myHandwritingTaperLengthPct ?? 0.12}
                  onChange={(e) =>
                    onUpdateConfig({ myHandwritingTaperLengthPct: parseFloat(e.target.value) })
                  }
                  className="studio-slider"
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-600">
              Free ends only (more on exits than starts; never joins, dots, or short strokes). Length capped at 18px; tip never drops below 40% width.
            </p>

            <div className="border-t border-blue-200/70 pt-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-800">Spacing Mode</span>
                <div className="inline-flex overflow-hidden rounded-md border border-blue-200 bg-white text-[10px]">
                  <button
                    type="button"
                    id="btn-mh-spacing-ink"
                    onClick={() => onUpdateConfig({ myHandwritingInkSpacing: true })}
                    className={`px-2 py-1 font-medium transition cursor-pointer ${
                      (config.myHandwritingInkSpacing ?? true)
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:bg-blue-50'
                    }`}
                  >
                    Ink distance
                  </button>
                  <button
                    type="button"
                    id="btn-mh-spacing-old"
                    onClick={() => onUpdateConfig({ myHandwritingInkSpacing: false })}
                    className={`px-2 py-1 font-medium transition cursor-pointer ${
                      !(config.myHandwritingInkSpacing ?? true)
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Old metrics
                  </button>
                </div>
              </div>

              {(config.myHandwritingInkSpacing ?? true) ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="slider-mh-letter-gap" className="font-medium text-slate-800">
                          Letter Gap
                        </label>
                        <span className="font-mono tabular-nums text-slate-700">
                          {(config.myHandwritingLetterGap ?? 0.15).toFixed(2)}×o
                        </span>
                      </div>
                      <input
                        id="slider-mh-letter-gap"
                        type="range"
                        min={0.04}
                        max={0.4}
                        step={0.01}
                        value={config.myHandwritingLetterGap ?? 0.15}
                        onChange={(e) =>
                          onUpdateConfig({ myHandwritingLetterGap: parseFloat(e.target.value) })
                        }
                        className="studio-slider"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="slider-mh-letter-var" className="font-medium text-slate-800">
                          Letter Variation
                        </label>
                        <span className="font-mono tabular-nums text-slate-700">
                          ±{Math.round((config.myHandwritingLetterGapVariation ?? 0.2) * 100)}%
                        </span>
                      </div>
                      <input
                        id="slider-mh-letter-var"
                        type="range"
                        min={0}
                        max={0.8}
                        step={0.02}
                        value={config.myHandwritingLetterGapVariation ?? 0.2}
                        onChange={(e) =>
                          onUpdateConfig({
                            myHandwritingLetterGapVariation: parseFloat(e.target.value),
                          })
                        }
                        className="studio-slider"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="slider-mh-word-gap" className="font-medium text-slate-800">
                          Word Gap
                        </label>
                        <span className="font-mono tabular-nums text-slate-700">
                          {(config.myHandwritingWordGapRatio ?? 0.65).toFixed(2)}×o
                        </span>
                      </div>
                      <input
                        id="slider-mh-word-gap"
                        type="range"
                        min={0.35}
                        max={1.4}
                        step={0.02}
                        value={config.myHandwritingWordGapRatio ?? 0.65}
                        onChange={(e) =>
                          onUpdateConfig({ myHandwritingWordGapRatio: parseFloat(e.target.value) })
                        }
                        className="studio-slider"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label htmlFor="slider-mh-gap-var" className="font-medium text-slate-800">
                          Word Variation
                        </label>
                        <span className="font-mono tabular-nums text-slate-700">
                          ±{Math.round((config.myHandwritingWordGapVariation ?? 0.22) * 100)}%
                        </span>
                      </div>
                      <input
                        id="slider-mh-gap-var"
                        type="range"
                        min={0}
                        max={0.8}
                        step={0.02}
                        value={config.myHandwritingWordGapVariation ?? 0.22}
                        onChange={(e) =>
                          onUpdateConfig({
                            myHandwritingWordGapVariation: parseFloat(e.target.value),
                          })
                        }
                        className="studio-slider"
                      />
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-600">
                    Measured row-by-row between ink edges (o≈65px wide). Minimum gap prevents overlap and caps tucking under t, f, and T crossbars.
                  </p>
                </>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="slider-mh-gap-base" className="font-medium text-slate-800">
                        Word Gap Base
                      </label>
                      <span className="font-mono tabular-nums text-slate-700">
                        {config.myHandwritingWordGapBase ?? 44}px
                      </span>
                    </div>
                    <input
                      id="slider-mh-gap-base"
                      type="range"
                      min={16}
                      max={96}
                      step={2}
                      value={config.myHandwritingWordGapBase ?? 44}
                      onChange={(e) =>
                        onUpdateConfig({ myHandwritingWordGapBase: parseInt(e.target.value, 10) })
                      }
                      className="studio-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <label htmlFor="slider-mh-gap-var" className="font-medium text-slate-800">
                        Word Variation
                      </label>
                      <span className="font-mono tabular-nums text-slate-700">
                        ±{Math.round((config.myHandwritingWordGapVariation ?? 0.22) * 100)}%
                      </span>
                    </div>
                    <input
                      id="slider-mh-gap-var"
                      type="range"
                      min={0}
                      max={0.8}
                      step={0.02}
                      value={config.myHandwritingWordGapVariation ?? 0.22}
                      onChange={(e) =>
                        onUpdateConfig({
                          myHandwritingWordGapVariation: parseFloat(e.target.value),
                        })
                      }
                      className="studio-slider"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Ink Medium (hidden for pure My Handwriting since glyphs do not use it) */}
      {showFontOnlyControls && (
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
      )}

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

        {!isMyHandwriting && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-pressure" className="font-medium text-[#374151]">
                Pen Pressure Drift &amp; Variance
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {Math.round(config.pressureVariation * 100)}%
              </span>
            </div>
            <input
              id="slider-pressure"
              type="range"
              min={0}
              max={3}
              step={0.05}
              value={config.pressureVariation}
              onChange={(e) =>
                onUpdateConfig({ pressureVariation: parseFloat(e.target.value) })
              }
              className="studio-slider"
            />
            <p className="text-[11px] text-[#6B7280]">
              Controls pressure drift and letter-to-letter pressure variance across words and lines (0–300%).
            </p>
          </div>
        )}

        {showFontOnlyControls && (
          <>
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
          </>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="slider-edge-wear" className="font-medium text-[#374151]">
              Edge Wear
            </label>
            <span className="font-mono tabular-nums text-[#4B5563]">
              {Math.round(config.edgeWear * 100)}%
            </span>
          </div>
          <input
            id="slider-edge-wear"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={config.edgeWear}
            onChange={(e) =>
              onUpdateConfig({ edgeWear: parseFloat(e.target.value) })
            }
            className="studio-slider"
          />
          <p className="text-[11px] text-[#6B7280]">
            Subtle uneven edge erosion applied at 3× resolution before downscaling without breaking strokes or removing dots.
          </p>
        </div>

        <div className="pt-2 border-t border-[#E5E7EB] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#111827]">Underlines</span>
            <div className="inline-flex rounded-md border border-[#D1D5DB] overflow-hidden bg-white">
              <button
                id="btn-underline-hand"
                type="button"
                onClick={() => onUpdateConfig({ underlineRuler: false })}
                className={`px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  !config.underlineRuler
                    ? 'bg-[#1E3A8A] text-white'
                    : 'text-[#374151] hover:bg-[#F3F4F6]'
                }`}
              >
                Hand-drawn
              </button>
              <button
                id="btn-underline-ruler"
                type="button"
                onClick={() => onUpdateConfig({ underlineRuler: true })}
                className={`px-2.5 py-1 text-[11px] font-medium border-l border-[#D1D5DB] transition-colors cursor-pointer ${
                  config.underlineRuler
                    ? 'bg-[#1E3A8A] text-white'
                    : 'text-[#374151] hover:bg-[#F3F4F6]'
                }`}
              >
                Ruler
              </button>
            </div>
          </div>

          <div className={`space-y-1.5 ${config.underlineRuler ? 'opacity-50' : ''}`}>
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-underline-wobble" className="font-medium text-[#374151]">
                Underline Wobble
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {Math.round(config.underlineWobble * 100)}%
              </span>
            </div>
            <input
              id="slider-underline-wobble"
              type="range"
              min={0}
              max={1}
              step={0.01}
              disabled={config.underlineRuler}
              value={config.underlineWobble}
              onChange={(e) =>
                onUpdateConfig({ underlineWobble: parseFloat(e.target.value) })
              }
              className="studio-slider disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="slider-underline-offset" className="font-medium text-[#374151]">
                Underline Offset
              </label>
              <span className="font-mono tabular-nums text-[#4B5563]">
                {Math.round(config.underlineOffset * 100)}%
              </span>
            </div>
            <input
              id="slider-underline-offset"
              type="range"
              min={0.12}
              max={0.62}
              step={0.01}
              value={config.underlineOffset}
              onChange={(e) =>
                onUpdateConfig({ underlineOffset: parseFloat(e.target.value) })
              }
              className="studio-slider"
            />
            <p className="text-[11px] text-[#6B7280]">
              Distance below baseline as % of font size. Default 42% clears descenders like g, p, and y.
            </p>
          </div>
        </div>

        {!isMyHandwriting && (
          <>
            <label
              className={`flex items-start gap-2.5 pt-1 ${
                isCursiveEnglish ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
              }`}
            >
              <input
                type="checkbox"
                checked={config.glyphVariantMixing}
                disabled={isCursiveEnglish}
                onChange={(e) =>
                  onUpdateConfig({ glyphVariantMixing: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] disabled:cursor-not-allowed cursor-pointer"
              />
              <div>
                <span className="block text-xs font-medium text-[#374151]">
                  Multi-Variant Glyph Mixing
                  {isCursiveEnglish ? (
                    <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                      (print Latin only)
                    </span>
                  ) : null}
                </span>
                <span className="block text-[11px] text-[#6B7280]">
                  {isCursiveEnglish
                    ? 'Disabled for connected cursive fonts to preserve letter joins.'
                    : 'Subtly alternates monoline companion glyphs on repeated lowercase letters.'}
                </span>
              </div>
            </label>

            <label
              className={`flex items-start gap-2.5 pt-1 ${
                isCursiveEnglish ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
              }`}
            >
              <input
                type="checkbox"
                checked={config.latinGlyphWarp}
                disabled={isCursiveEnglish}
                onChange={(e) =>
                  onUpdateConfig({ latinGlyphWarp: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] disabled:cursor-not-allowed cursor-pointer"
              />
              <div>
                <span className="block text-xs font-medium text-[#374151]">
                  Per-Glyph Shape Warp
                  <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                    {isCursiveEnglish ? '(print Latin only)' : '(prototype)'}
                  </span>
                </span>
                <span className="block text-[11px] text-[#6B7280]">
                  {isCursiveEnglish
                    ? 'Disabled for connected cursive fonts to preserve letter joins.'
                    : 'Applies smooth slant, taper, and stem-bow variation to each print Latin glyph. Arabic unchanged.'}
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={config.latinInkTexture}
                onChange={(e) =>
                  onUpdateConfig({ latinInkTexture: e.target.checked })
                }
                className="mt-0.5 w-4 h-4 rounded accent-[#1E3A8A] cursor-pointer"
              />
              <div>
                <span className="block text-xs font-medium text-[#374151]">
                  Ballpoint Ink Texture
                  <span className="ml-1.5 text-[10px] font-normal text-[#6B7280]">
                    (Latin only)
                  </span>
                </span>
                <span className="block text-[11px] text-[#6B7280]">
                  Adds fine ballpoint grain and subtle darkness variation inside Latin letter strokes in the chosen ink color. Arabic unchanged.
                </span>
              </div>
            </label>
          </>
        )}
      </section>
    </div>
  );
}
