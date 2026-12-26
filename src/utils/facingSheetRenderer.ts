import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { LoadedGlyphData } from '../glyph-test/types';
import type { FacingSheetConfig } from '../types/facingSheet';
import type { HandwritingConfig } from '../types/handwriting';
import {
  EXPORT_DPI,
  PREVIEW_DPI,
  renderFacingSheetComposite,
  type FacingSheetFieldBoxResult,
} from './canvasRenderer';
import { releaseCanvas } from './canvasDiagnostics';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfRasterizeResult {
  dataUrl: string;
  pageCount: number;
  width: number;
  height: number;
  isBlank: boolean;
}

export type FacingSheetRenderBox = FacingSheetFieldBoxResult;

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
 * Renders the A4 facing sheet using the exact same fonts, tuned Style/Page handwriting
 * details, ink texture/deposition, Edge Wear, paper grain, lighting shadows, and scan
 * post-processing as content pages (without notebook ruled or margin lines).
 * Preview (150 DPI) and export (300 DPI) share this exact pipeline.
 */
export function renderFacingSheetToCanvas(
  config: FacingSheetConfig,
  documentConfig: HandwritingConfig,
  sheetImg: HTMLImageElement | null,
  signatureImg: HTMLImageElement | null,
  glyphData: LoadedGlyphData | null,
  targetDpi: 150 | 300 = PREVIEW_DPI
): FacingSheetRenderResult {
  let cleanedSig: HTMLCanvasElement | null = null;
  let sigPlacement: { xPct: number; yPct: number; widthPct: number } | null = null;
  let sigAspect = 1;

  if (
    signatureImg &&
    signatureImg.complete &&
    signatureImg.naturalWidth > 0 &&
    signatureImg.naturalHeight > 0
  ) {
    cleanedSig = buildTransparentSignatureCanvas(signatureImg, config.signature.whiteThreshold);
    sigAspect = signatureImg.naturalHeight / Math.max(1, signatureImg.naturalWidth);
    sigPlacement = {
      xPct: config.signature.xPct,
      yPct: config.signature.yPct,
      widthPct: config.signature.widthPct,
    };
  }

  return renderFacingSheetComposite(
    config.fields,
    documentConfig,
    config.style.seed,
    sheetImg,
    cleanedSig,
    sigPlacement,
    sigAspect,
    glyphData,
    targetDpi
  );
}

export { EXPORT_DPI, PREVIEW_DPI };
