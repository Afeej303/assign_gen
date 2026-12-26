import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  computeMeanNormalizedOWidth,
  computePairInkAdvanceNorm,
  DEFAULT_CENTERLINE_PRESSURE,
  DEFAULT_CENTERLINE_SMOOTHING,
  DEFAULT_TAPER_LENGTH_PCT,
  DEFAULT_TAPER_STRENGTH,
  getCenterlineGlyphCanvas,
  getGlyphInkProfile,
} from '../glyph-test/centerlineEngine';
import type { LoadedGlyphData } from '../glyph-test/types';
import {
  buildVariantMap,
  createGlyphRng,
  getEffectiveMetrics,
  pickNonRepeatingVariant,
} from '../glyph-test/variantPicker';
import type { FacingSheetConfig } from '../types/facingSheet';
import { EXPORT_DPI, LOGICAL_HEIGHT, LOGICAL_WIDTH, PREVIEW_DPI } from './canvasRenderer';
import { releaseCanvas } from './canvasDiagnostics';
import { deterministicSignedUnit, hashLineWordSeed } from './spacingResolver';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfRasterizeResult {
  dataUrl: string;
  pageCount: number;
  width: number;
  height: number;
  isBlank: boolean;
}

export interface FacingSheetRenderBox {
  id: string;
  label: string;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  overflows: boolean;
}

export interface FacingSheetRenderResult {
  canvas: HTMLCanvasElement;
  missingGlyphChars: string[];
  overflowingFields: string[];
  fieldBoxes: FacingSheetRenderBox[];
  signatureBox: { xPct: number; yPct: number; widthPct: number; heightPct: number; overflows: boolean } | null;
  layerErrors: string[];
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = src;
  });
}

export async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

/** Rasterizes page 1 of a PDF file to a crisp PNG data URL locally via pdfjs-dist. */
export async function rasterizePdfFirstPage(file: File): Promise<PdfRasterizeResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const page = await pdf.getPage(1);

  const baseVp = page.getViewport({ scale: 1 });
  const targetWidth = Math.min(2480, Math.max(1240, baseVp.width * 2.5));
  const scale = targetWidth / Math.max(1, baseVp.width);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  // pdfjs-dist v6 recommends passing `canvas` (not both `canvas` and `canvasContext`).
  await page.render({
    canvas,
    viewport,
    background: '#FFFFFF',
  }).promise;

  // Quick check to detect if page 1 rendered completely blank white
  let isBlank = true;
  const checkCtx = canvas.getContext('2d', { willReadFrequently: true });
  if (checkCtx) {
    const stepX = Math.max(1, Math.floor(canvas.width / 80));
    const stepY = Math.max(1, Math.floor(canvas.height / 80));
    const imgData = checkCtx.getImageData(0, 0, canvas.width, canvas.height).data;
    outer: for (let y = 0; y < canvas.height; y += stepY) {
      for (let x = 0; x < canvas.width; x += stepX) {
        const i = (y * canvas.width + x) * 4;
        if (imgData[i] < 248 || imgData[i + 1] < 248 || imgData[i + 2] < 248) {
          isBlank = false;
          break outer;
        }
      }
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  const outWidth = canvas.width;
  const outHeight = canvas.height;
  releaseCanvas(canvas);

  return {
    dataUrl,
    pageCount,
    width: outWidth,
    height: outHeight,
    isBlank,
  };
}

let cachedSigSrc = '';
let cachedSigThreshold = -1;
let cachedSigCanvas: HTMLCanvasElement | null = null;

/**
 * Removes white / near-white background from a signature image with zero distortion
 * or variation. Dark pen strokes stay crisp and opaque.
 * Caps working dimensions at 1200px on the longest side to keep dragging snappy.
 */
export function buildTransparentSignatureCanvas(
  img: HTMLImageElement,
  whiteThreshold: number
): HTMLCanvasElement {
  const roundedThreshold = Math.round(Math.max(0.2, Math.min(0.99, whiteThreshold)) * 1000) / 1000;
  if (
    cachedSigCanvas &&
    cachedSigCanvas.width > 0 &&
    cachedSigSrc === img.src &&
    cachedSigThreshold === roundedThreshold
  ) {
    return cachedSigCanvas;
  }

  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const maxDim = 1200;
  const downscale = Math.max(natW, natH) > maxDim ? maxDim / Math.max(natW, natH) : 1;
  const w = Math.max(1, Math.round(natW * downscale));
  const h = Math.max(1, Math.round(natH * downscale));
  const canvas = cachedSigCanvas ?? document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || natW === 0 || natH === 0) return canvas;

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  const cutoff = Math.max(0.2, Math.min(0.99, whiteThreshold)) * 255;
  const softLow = Math.max(0, cutoff - 42);
  const ramp = Math.max(1, cutoff - softLow);

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const a = d[i + 3];
    if (a === 0) continue;

    // Max channel & luminance keep colored blue/black ink while removing pure/warm white paper
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const minC = Math.min(r, g, b);
    const sat = Math.max(r, g, b) - minC;
    // Slight protection for saturated colored ink (e.g. blue ballpoint)
    const effectiveLum = lum - sat * 0.22;

    if (effectiveLum >= cutoff) {
      d[i + 3] = 0;
    } else if (effectiveLum > softLow) {
      const keep = 1 - (effectiveLum - softLow) / ramp;
      d[i + 3] = Math.round(a * keep);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  cachedSigSrc = img.src;
  cachedSigThreshold = roundedThreshold;
  cachedSigCanvas = canvas;
  return canvas;
}

/**
 * Renders the A4 facing sheet (clean white background + aspect-preserving sheet image
 * + My Handwriting fields + clean signature). No ruled lines or paper/scan effects.
 * Preview (150 DPI) and export (300 DPI) share this exact coordinate pipeline.
 */
export function renderFacingSheetToCanvas(
  config: FacingSheetConfig,
  sheetImg: HTMLImageElement | null,
  signatureImg: HTMLImageElement | null,
  glyphData: LoadedGlyphData | null,
  targetDpi: 150 | 300 = PREVIEW_DPI
): FacingSheetRenderResult {
  const outputScale = targetDpi / PREVIEW_DPI;
  const width = Math.round(LOGICAL_WIDTH * outputScale);
  const height = Math.round(LOGICAL_HEIGHT * outputScale);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      canvas,
      missingGlyphChars: [],
      overflowingFields: [],
      fieldBoxes: [],
      signatureBox: null,
      layerErrors: ['Canvas 2D context is unavailable.'],
    };
  }

  const layerErrors: string[] = [];

  // Clean white page — strictly NO ruled lines, paper grain, shadows, or scan effects
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.scale(outputScale, outputScale);

  // Fit uploaded sheet to A4 without stretching (aspect-preserving contain)
  if (sheetImg && sheetImg.complete && sheetImg.naturalWidth > 0 && sheetImg.naturalHeight > 0) {
    try {
      const srcAspect = sheetImg.naturalWidth / sheetImg.naturalHeight;
      const dstAspect = LOGICAL_WIDTH / LOGICAL_HEIGHT;
      let drawW = LOGICAL_WIDTH;
      let drawH = LOGICAL_HEIGHT;
      let drawX = 0;
      let drawY = 0;
      if (srcAspect > dstAspect) {
        drawH = LOGICAL_WIDTH / srcAspect;
        drawY = (LOGICAL_HEIGHT - drawH) * 0.5;
      } else {
        drawW = LOGICAL_HEIGHT * srcAspect;
        drawX = (LOGICAL_WIDTH - drawW) * 0.5;
      }
      ctx.drawImage(sheetImg, drawX, drawY, drawW, drawH);
    } catch (err) {
      layerErrors.push(
        `Sheet image failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const missingChars = new Set<string>();
  const overflowingFields: string[] = [];
  const fieldBoxes: FacingSheetRenderBox[] = [];

  const { style } = config;
  const strokeWidth = Math.max(2.5, Math.min(14, style.strokeWidth));
  const inkColor = style.inkColor || '#1F3A73';
  const letterGapVar = Math.max(0, Math.min(0.8, style.letterGapVariation));
  const wordGapVar = Math.max(0, Math.min(0.8, style.wordGapVariation));
  const baselineJitter = Math.max(0, Math.min(6, style.baselineJitter));
  const seed = style.seed | 0;

  const variantMap = glyphData?.manifest ? buildVariantMap(glyphData.manifest) : null;
  const meanOWidthNorm = glyphData?.manifest
    ? computeMeanNormalizedOWidth(glyphData.manifest)
    : 61;
  const targetLetterGapNorm = 0.15 * meanOWidthNorm;
  const minLetterGapNorm = Math.max(3.5, targetLetterGapNorm * 0.42);
  const targetWordGapNorm = 0.72 * meanOWidthNorm;
  const minWordGapNorm = Math.max(targetLetterGapNorm * 2.2, meanOWidthNorm * 0.28);

  // Render each field using the existing My Handwriting centerline glyph renderer
  config.fields.forEach((field, fieldIndex) => {
    try {
    const text = field.value ?? '';
    const fieldFontSize = Math.max(14, Math.min(64, field.fontSize ?? style.fontSize));
    const startX = field.xPct * LOGICAL_WIDTH;
    const baseY = field.yPct * LOGICAL_HEIGHT;

    if (!text.trim()) {
      fieldBoxes.push({
        id: field.id,
        label: field.label,
        xPct: field.xPct,
        yPct: field.yPct,
        widthPct: Math.max(0.12, (field.label.length * fieldFontSize * 0.45) / LOGICAL_WIDTH),
        heightPct: (fieldFontSize * 0.95) / LOGICAL_HEIGHT,
        overflows: false,
      });
      return;
    }

    if (!glyphData || !variantMap) {
      // Fallback clean preview while glyphs load
      ctx.save();
      ctx.font = `${fieldFontSize}px sans-serif`;
      ctx.fillStyle = inkColor;
      ctx.fillText(text, startX, baseY);
      const w = ctx.measureText(text).width;
      ctx.restore();
      const overflows =
        startX < 4 ||
        startX + w > LOGICAL_WIDTH - 4 ||
        baseY - fieldFontSize * 0.75 < 4 ||
        baseY + fieldFontSize * 0.25 > LOGICAL_HEIGHT - 4;
      if (overflows) overflowingFields.push(field.label);
      fieldBoxes.push({
        id: field.id,
        label: field.label,
        xPct: field.xPct,
        yPct: field.yPct,
        widthPct: Math.max(0.06, w / LOGICAL_WIDTH),
        heightPct: (fieldFontSize * 0.95) / LOGICAL_HEIGHT,
        overflows,
      });
      return;
    }

    const { manifest, overrides, images, centerlines, fallbackIds, reversedStrokes, strokeEdits } = glyphData;
    const glyphScale = (fieldFontSize * 0.72) / manifest.commonCapHeightPx;
    const lastVariantByChar = new Map<string, number>();
    const fieldSeed = hashLineWordSeed(seed, fieldIndex, 0, 811);
    const rng = createGlyphRng(fieldSeed);

    let cursorNorm = 0;
    let maxRightPx = startX;
    let minLeftPx = startX;
    let minTopPx = baseY - fieldFontSize * 0.72;
    let maxBotPx = baseY + fieldFontSize * 0.16;

    const parts = text.split(/(\s+)/);
    let wordIdx = 0;
    let spaceIdx = 0;

    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        const sJitter =
          deterministicSignedUnit(seed, fieldIndex, spaceIdx++, 0, 2311) * wordGapVar;
        const gapNorm = Math.max(minWordGapNorm, targetWordGapNorm * (1 + sJitter));
        cursorNorm += gapNorm * part.length;
        continue;
      }

      const curWord = wordIdx++;
      const wordOffsetY =
        baselineJitter > 0.001
          ? deterministicSignedUnit(seed, fieldIndex, curWord, 0, 577) * baselineJitter
          : 0;

      const chars = Array.from(part);
      let prevCh: string | null = null;
      let prevProf: ReturnType<typeof getGlyphInkProfile> | null = null;
      let prevDrawXNorm = 0;

      for (let ci = 0; ci < chars.length; ci++) {
        const ch = chars[ci];
        const variants = variantMap.get(ch);
        if (!variants || variants.length === 0) {
          missingChars.add(ch);
          const fallbackW = fieldFontSize * 0.5;
          const penX = startX + cursorNorm * glyphScale;
          ctx.save();
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.strokeRect(penX + 1, baseY - fieldFontSize * 0.65, fallbackW - 2, fieldFontSize * 0.65);
          ctx.setLineDash([]);
          ctx.fillStyle = '#b45309';
          ctx.font = `${Math.max(10, fieldFontSize * 0.45).toFixed(1)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ch, penX + fallbackW * 0.5, baseY - fieldFontSize * 0.32);
          ctx.restore();
          cursorNorm += fallbackW / Math.max(0.01, glyphScale);
          prevCh = null;
          prevProf = null;
          maxRightPx = Math.max(maxRightPx, penX + fallbackW);
          continue;
        }

        const picked = pickNonRepeatingVariant(ch, variantMap, lastVariantByChar, rng);
        if (!picked) {
          missingChars.add(ch);
          const fallbackW = fieldFontSize * 0.5;
          const penX = startX + cursorNorm * glyphScale;
          ctx.save();
          ctx.strokeStyle = '#d97706';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 2]);
          ctx.strokeRect(penX + 1, baseY - fieldFontSize * 0.65, fallbackW - 2, fieldFontSize * 0.65);
          ctx.setLineDash([]);
          ctx.fillStyle = '#b45309';
          ctx.font = `${Math.max(10, fieldFontSize * 0.45).toFixed(1)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ch, penX + fallbackW * 0.5, baseY - fieldFontSize * 0.32);
          ctx.restore();
          cursorNorm += fallbackW / Math.max(0.01, glyphScale);
          prevCh = null;
          prevProf = null;
          maxRightPx = Math.max(maxRightPx, penX + fallbackW);
          continue;
        }
        const sheet = manifest.sheets[picked.sheetId];
        const img = images.get(picked.id);
        if (!sheet || !img || !img.complete || img.naturalWidth === 0) continue;

        const sheetScaleFactor = sheet.commonScaleFactor || 1;
        const targetWidthOnSheet = strokeWidth / sheetScaleFactor;
        const metrics = getEffectiveMetrics(picked, overrides);
        const useOriginal = fallbackIds?.has(picked.id) ?? false;
        const prof = getGlyphInkProfile(
          picked,
          img,
          metrics.baselineY,
          sheetScaleFactor,
          targetWidthOnSheet,
          DEFAULT_CENTERLINE_SMOOTHING,
          DEFAULT_CENTERLINE_PRESSURE,
          centerlines,
          useOriginal,
          reversedStrokes,
          DEFAULT_TAPER_STRENGTH,
          DEFAULT_TAPER_LENGTH_PCT,
          strokeEdits
        );

        let drawXNorm = cursorNorm - prof.minInkX;
        if (prevCh !== null && prevProf !== null) {
          const jitter =
            deterministicSignedUnit(seed, fieldIndex, curWord, ci, 911) * letterGapVar;
          const desiredGapNorm = Math.max(minLetterGapNorm, targetLetterGapNorm * (1 + jitter));
          drawXNorm =
            prevDrawXNorm +
            computePairInkAdvanceNorm(
              prevCh,
              prevProf,
              ch,
              prof,
              desiredGapNorm,
              meanOWidthNorm,
              minLetterGapNorm
            );
        }
        const processed = getCenterlineGlyphCanvas(
          picked,
          img,
          targetWidthOnSheet,
          DEFAULT_CENTERLINE_SMOOTHING,
          DEFAULT_CENTERLINE_PRESSURE,
          inkColor,
          centerlines,
          useOriginal,
          reversedStrokes,
          DEFAULT_TAPER_STRENGTH,
          DEFAULT_TAPER_LENGTH_PCT,
          false,
          strokeEdits
        );

        const sheetScale = sheet.commonScaleFactor * glyphScale;
        const drawX = startX + drawXNorm * glyphScale;
        const charDriftY =
          baselineJitter > 0.001
            ? deterministicSignedUnit(seed, fieldIndex, curWord, ci, 1931) * baselineJitter * 0.35
            : 0;
        const drawY = baseY + wordOffsetY + charDriftY - metrics.baselineY * sheetScale;
        const drawW = picked.width * sheetScale;
        const drawH = picked.height * sheetScale;

        ctx.drawImage(processed, drawX, drawY, drawW, drawH);

        const inkLeftPx = startX + (drawXNorm + prof.minInkX) * glyphScale;
        const inkRightPx = startX + (drawXNorm + prof.maxInkX) * glyphScale;
        if (inkLeftPx < minLeftPx) minLeftPx = inkLeftPx;
        if (inkRightPx > maxRightPx) maxRightPx = inkRightPx;
        if (drawY < minTopPx) minTopPx = drawY;
        if (drawY + drawH > maxBotPx) maxBotPx = drawY + drawH;

        cursorNorm = drawXNorm + prof.maxInkX;
        prevCh = ch;
        prevProf = prof;
        prevDrawXNorm = drawXNorm;
      }
    }

    const overflows =
      minLeftPx < 4 ||
      maxRightPx > LOGICAL_WIDTH - 4 ||
      minTopPx < 4 ||
      maxBotPx > LOGICAL_HEIGHT - 4;
    if (overflows) overflowingFields.push(field.label);

    fieldBoxes.push({
      id: field.id,
      label: field.label,
      xPct: field.xPct,
      yPct: field.yPct,
      widthPct: Math.max(0.06, (maxRightPx - startX) / LOGICAL_WIDTH),
      heightPct: Math.max(0.02, (maxBotPx - minTopPx) / LOGICAL_HEIGHT),
      overflows,
    });
    } catch (err) {
      layerErrors.push(
        `Field "${field.label}" failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  });

  // Render clean signature with white background removed and zero variation
  let signatureBox: FacingSheetRenderResult['signatureBox'] = null;
  if (
    signatureImg &&
    signatureImg.complete &&
    signatureImg.naturalWidth > 0 &&
    signatureImg.naturalHeight > 0
  ) {
    try {
      const cleanedSig = buildTransparentSignatureCanvas(
        signatureImg,
        config.signature.whiteThreshold
      );
      const sigW = Math.max(24, config.signature.widthPct * LOGICAL_WIDTH);
      const aspect = signatureImg.naturalHeight / Math.max(1, signatureImg.naturalWidth);
      const sigH = sigW * aspect;
      const sigX = config.signature.xPct * LOGICAL_WIDTH - sigW * 0.5;
      const sigY = config.signature.yPct * LOGICAL_HEIGHT - sigH * 0.5;
      ctx.drawImage(cleanedSig, sigX, sigY, sigW, sigH);

      const overflows =
        sigX < 0 || sigX + sigW > LOGICAL_WIDTH || sigY < 0 || sigY + sigH > LOGICAL_HEIGHT;
      signatureBox = {
        xPct: sigX / LOGICAL_WIDTH,
        yPct: sigY / LOGICAL_HEIGHT,
        widthPct: sigW / LOGICAL_WIDTH,
        heightPct: sigH / LOGICAL_HEIGHT,
        overflows,
      };
    } catch (err) {
      layerErrors.push(
        `Signature failed to draw: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  ctx.restore();

  return {
    canvas,
    missingGlyphChars: Array.from(missingChars).sort(),
    overflowingFields,
    fieldBoxes,
    signatureBox,
    layerErrors,
  };
}

export { EXPORT_DPI, PREVIEW_DPI };
