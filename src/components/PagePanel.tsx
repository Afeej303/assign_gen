import { RotateCcw } from 'lucide-react';
import { DEFAULT_CONFIG, PAPER_SWATCHES } from '../constants/fontsAndPresets';
import type { HandwritingConfig } from '../types/handwriting';

interface PagePanelProps {
  config: HandwritingConfig;
  onUpdateConfig: (patch: Partial<HandwritingConfig>) => void;
}

interface SliderRowProps {
  id: string;
  label: string;
  value: number;
  displayValue: string;
  min: number;
  max: number;
  step: number;
  onChange: (val: number) => void;
}

function SliderRow({
  id,
  label,
  value,
  displayValue,
  min,
  max,
  step,
  onChange,
}: SliderRowProps) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <label htmlFor={id} className="font-medium text-[#374151]">
          {label}
        </label>
        <span className="font-mono tabular-nums text-[#4B5563]">{displayValue}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="studio-slider"
      />
    </div>
  );
}

export function PagePanel({ config, onUpdateConfig }: PagePanelProps) {
  const resetLayout = () => {
    onUpdateConfig({
      baseFontSize: DEFAULT_CONFIG.baseFontSize,
      baseLineSpacing: DEFAULT_CONFIG.baseLineSpacing,
      normalLineSpacing: DEFAULT_CONFIG.normalLineSpacing,
      headingLineSpacing: DEFAULT_CONFIG.headingLineSpacing,
      blankLineSpacing: DEFAULT_CONFIG.blankLineSpacing,
      marginTop: DEFAULT_CONFIG.marginTop,
      marginBottom: DEFAULT_CONFIG.marginBottom,
      marginX: DEFAULT_CONFIG.marginX,
    });
  };

  return (
    <div className="p-4 space-y-6 overflow-y-auto h-full studio-scroll">
      {/* Global Typography & Spacing */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111827]">Global Spacing &amp; Margins</h2>
          <button
            type="button"
            onClick={resetLayout}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#4B5563] hover:text-[#1E3A8A] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>

        <SliderRow
          id="base-font-size"
          label="Base Font Size"
          value={config.baseFontSize}
          displayValue={`${config.baseFontSize}px`}
          min={20}
          max={60}
          step={1}
          onChange={(v) => onUpdateConfig({ baseFontSize: v })}
        />

        <SliderRow
          id="base-line-spacing"
          label="Base Line Height"
          value={config.baseLineSpacing}
          displayValue={`${config.baseLineSpacing}px`}
          min={30}
          max={96}
          step={1}
          onChange={(v) => onUpdateConfig({ baseLineSpacing: v })}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
          <SliderRow
            id="normal-spacing"
            label="Normal Lines"
            value={config.normalLineSpacing}
            displayValue={`${config.normalLineSpacing.toFixed(2)}x`}
            min={0.6}
            max={2.4}
            step={0.05}
            onChange={(v) => onUpdateConfig({ normalLineSpacing: v })}
          />
          <SliderRow
            id="heading-spacing"
            label="Heading Lines"
            value={config.headingLineSpacing}
            displayValue={`${config.headingLineSpacing.toFixed(2)}x`}
            min={0.8}
            max={2.8}
            step={0.05}
            onChange={(v) => onUpdateConfig({ headingLineSpacing: v })}
          />
          <SliderRow
            id="blank-spacing"
            label="Blank Lines"
            value={config.blankLineSpacing}
            displayValue={`${config.blankLineSpacing.toFixed(2)}x`}
            min={0.3}
            max={2.5}
            step={0.05}
            onChange={(v) => onUpdateConfig({ blankLineSpacing: v })}
          />
          <SliderRow
            id="margin-x"
            label="Side Margins"
            value={config.marginX}
            displayValue={`${config.marginX}px`}
            min={48}
            max={200}
            step={2}
            onChange={(v) => onUpdateConfig({ marginX: v })}
          />
          <SliderRow
            id="margin-top"
            label="Top Margin"
            value={config.marginTop}
            displayValue={`${config.marginTop}px`}
            min={40}
            max={200}
            step={2}
            onChange={(v) => onUpdateConfig({ marginTop: v })}
          />
          <SliderRow
            id="margin-bottom"
            label="Bottom Margin"
            value={config.marginBottom}
            displayValue={`${config.marginBottom}px`}
            min={40}
            max={200}
            step={2}
            onChange={(v) => onUpdateConfig({ marginBottom: v })}
          />
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Paper & Notebook Ruling */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111827]">Paper &amp; Ruling</h2>
          <span className="text-xs font-mono tabular-nums text-[#6B7280] uppercase">
            {config.paperColor}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {PAPER_SWATCHES.map((swatch) => {
            const active = config.paperColor.toLowerCase() === swatch.hex.toLowerCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                title={swatch.name}
                onClick={() => onUpdateConfig({ paperColor: swatch.hex })}
                className={`w-7 h-7 rounded-full border transition-transform cursor-pointer ${
                  active
                    ? 'ring-2 ring-offset-2 ring-[#1E3A8A] scale-105 border-[#9CA3AF]'
                    : 'border-[#CBD5E1] hover:scale-105'
                }`}
                style={{ backgroundColor: swatch.hex }}
              />
            );
          })}

          <label className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#374151] border border-[#D1D5DB] rounded-md bg-white hover:border-[#1E3A8A] cursor-pointer">
            <input
              type="color"
              value={config.paperColor}
              onChange={(e) => onUpdateConfig({ paperColor: e.target.value })}
              className="w-4 h-4 border-0 p-0 bg-transparent cursor-pointer"
            />
            <span>Custom</span>
          </label>
        </div>

        <div className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 text-xs font-medium text-[#374151] cursor-pointer">
              <input
                type="checkbox"
                checked={config.showRuledLines}
                onChange={(e) => onUpdateConfig({ showRuledLines: e.target.checked })}
                className="w-4 h-4 rounded accent-[#1E3A8A] cursor-pointer"
              />
              <span>Notebook Ruled Lines</span>
            </label>
            {config.showRuledLines && (
              <input
                type="color"
                aria-label="Ruled line color"
                value={config.ruleLineColor}
                onChange={(e) => onUpdateConfig({ ruleLineColor: e.target.value })}
                className="w-6 h-6 rounded border border-[#D1D5DB] p-0.5 bg-white cursor-pointer"
              />
            )}
          </div>

          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 text-xs font-medium text-[#374151] cursor-pointer">
              <input
                type="checkbox"
                checked={config.showMarginLine}
                onChange={(e) => onUpdateConfig({ showMarginLine: e.target.checked })}
                className="w-4 h-4 rounded accent-[#1E3A8A] cursor-pointer"
              />
              <span>Vertical Margin Line (LTR Left / RTL Right)</span>
            </label>
            {config.showMarginLine && (
              <input
                type="color"
                aria-label="Margin line color"
                value={config.marginLineColor}
                onChange={(e) => onUpdateConfig({ marginLineColor: e.target.value })}
                className="w-6 h-6 rounded border border-[#D1D5DB] p-0.5 bg-white cursor-pointer"
              />
            )}
          </div>
        </div>

        <div className="space-y-3 pt-2">
          <SliderRow
            id="paper-grain"
            label="Paper Cellulose Grain"
            value={config.paperGrain}
            displayValue={`${Math.round(config.paperGrain * 100)}%`}
            min={0}
            max={1}
            step={0.02}
            onChange={(v) => onUpdateConfig({ paperGrain: v })}
          />
          <SliderRow
            id="spine-lighting"
            label="Spine &amp; Lighting Shadow"
            value={config.spineLighting}
            displayValue={`${Math.round(config.spineLighting * 100)}%`}
            min={0}
            max={1}
            step={0.02}
            onChange={(v) => onUpdateConfig({ spineLighting: v })}
          />
          <SliderRow
            id="bleed-through"
            label="Reverse-Side Bleed-Through"
            value={config.bleedThrough}
            displayValue={`${Math.round(config.bleedThrough * 100)}%`}
            min={0}
            max={1}
            step={0.02}
            onChange={(v) => onUpdateConfig({ bleedThrough: v })}
          />
        </div>
      </section>

      <hr className="border-[#E4E6EB]" />

      {/* Scanned Document Effect & Raster Export */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">Scanned Document Effect</h2>
            <p className="text-[11px] text-[#6B7280]">
              Flatbed optical softness, grain, edge vignette, contrast, and tilt.
            </p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={config.scanEnabled}
              onChange={(e) => onUpdateConfig({ scanEnabled: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-9 h-5 bg-[#D1D5DB] rounded-full peer peer-checked:bg-[#1E3A8A] transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4" />
          </label>
        </div>

        {config.scanEnabled && (
          <div className="space-y-3 pt-1">
            <p className="text-[11px] text-[#6B7280] leading-relaxed">
              Applied to the final composited page after all text is drawn, rendered at higher resolution and downscaled for smooth anti-aliased ink edges.
            </p>
            <SliderRow
              id="scan-noise"
              label="Pixel Grain / Noise"
              value={config.scanNoise}
              displayValue={`${Math.round(config.scanNoise * 100)}%`}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => onUpdateConfig({ scanNoise: v })}
            />
            <SliderRow
              id="scan-lighting"
              label="Uneven Lighting"
              value={config.scanLighting ?? 0.28}
              displayValue={`${Math.round((config.scanLighting ?? 0.28) * 100)}%`}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => onUpdateConfig({ scanLighting: v })}
            />
            <SliderRow
              id="scan-color-shift"
              label="Color Shift / Sensor Cast"
              value={config.scanColorShift ?? 0.26}
              displayValue={`${Math.round((config.scanColorShift ?? 0.26) * 100)}%`}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => onUpdateConfig({ scanColorShift: v })}
            />
            <SliderRow
              id="scan-vignette"
              label="Radial Edge Vignette"
              value={config.scanVignette}
              displayValue={`${Math.round(config.scanVignette * 100)}%`}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => onUpdateConfig({ scanVignette: v })}
            />
            <SliderRow
              id="scan-contrast"
              label="Contrast Boost"
              value={config.scanContrast}
              displayValue={`${Math.round(config.scanContrast * 100)}%`}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => onUpdateConfig({ scanContrast: v })}
            />
            <SliderRow
              id="scan-brightness"
              label="Scan Brightness"
              value={config.scanBrightness ?? -0.06}
              displayValue={`${(config.scanBrightness ?? -0.06) > 0 ? '+' : ''}${Math.round((config.scanBrightness ?? -0.06) * 100)}%`}
              min={-0.3}
              max={0.5}
              step={0.01}
              onChange={(v) => onUpdateConfig({ scanBrightness: v })}
            />
            <SliderRow
              id="scan-rotation"
              label="Whole-Page Scan Tilt"
              value={config.scanRotation}
              displayValue={`±${config.scanRotation.toFixed(2)}°`}
              min={0}
              max={2.5}
              step={0.05}
              onChange={(v) => onUpdateConfig({ scanRotation: v })}
            />
            <SliderRow
              id="scan-blur"
              label="Optical Lens Softness"
              value={config.scanBlur}
              displayValue={`${config.scanBlur.toFixed(2)}px`}
              min={0}
              max={0.35}
              step={0.01}
              onChange={(v) => onUpdateConfig({ scanBlur: v })}
            />
            <SliderRow
              id="pdf-jpeg-quality"
              label="Scan PDF JPEG Quality"
              value={config.pdfJpegQuality}
              displayValue={`${Math.round(config.pdfJpegQuality * 100)}%`}
              min={0.72}
              max={0.92}
              step={0.01}
              onChange={(v) => onUpdateConfig({ pdfJpegQuality: v })}
            />
          </div>
        )}

        {!config.scanEnabled && (
          <p className="text-[11px] text-[#6B7280] leading-relaxed">
            PDF export uses lossless 300 DPI PNG frames when scan simulation is off so fine 0.3 mm pen strokes stay sharp without JPEG artifacts.
          </p>
        )}
      </section>
    </div>
  );
}
