export interface CanvasInspection {
  label: string;
  width: number;
  height: number;
  ctxOk: boolean;
  sampleCenterRGBA: [number, number, number, number] | null;
  nonWhitePixels: number;
  isEmpty: boolean;
  error?: string;
}

let probeCanvas: HTMLCanvasElement | null = null;
let probeCtx: CanvasRenderingContext2D | null = null;

function getProbeContext(): CanvasRenderingContext2D | null {
  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas');
    probeCanvas.width = 64;
    probeCanvas.height = 64;
    probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
  }
  return probeCtx;
}

/**
 * Releases a temporary offscreen HTMLCanvasElement backing store immediately.
 * NEVER call this on canvases returned to preview or export callers.
 */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Samples a canvas after render to confirm dimensions, a valid 2D context,
 * a center sample pixel, and whether any non-white / non-transparent ink was drawn.
 */
export function inspectCanvasOutput(
  canvas: HTMLCanvasElement | null | undefined,
  label: string,
  options: { expectNonEmpty?: boolean; log?: boolean } = {}
): CanvasInspection {
  const shouldLog = options.log ?? true;
  if (!canvas) {
    const info: CanvasInspection = {
      label,
      width: 0,
      height: 0,
      ctxOk: false,
      sampleCenterRGBA: null,
      nonWhitePixels: 0,
      isEmpty: true,
      error: 'No canvas element was produced.',
    };
    if (shouldLog) console.warn(`[canvas-check:${label}]`, info);
    return info;
  }

  const width = canvas.width;
  const height = canvas.height;
  if (width <= 0 || height <= 0) {
    const info: CanvasInspection = {
      label,
      width,
      height,
      ctxOk: false,
      sampleCenterRGBA: null,
      nonWhitePixels: 0,
      isEmpty: true,
      error: `Canvas has empty dimensions (${width}×${height}).`,
    };
    if (shouldLog) console.warn(`[canvas-check:${label}]`, info);
    return info;
  }

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch (err) {
    const info: CanvasInspection = {
      label,
      width,
      height,
      ctxOk: false,
      sampleCenterRGBA: null,
      nonWhitePixels: 0,
      isEmpty: true,
      error: `getContext('2d') threw: ${err instanceof Error ? err.message : String(err)}`,
    };
    if (shouldLog) console.error(`[canvas-check:${label}]`, info);
    return info;
  }

  if (!ctx) {
    const info: CanvasInspection = {
      label,
      width,
      height,
      ctxOk: false,
      sampleCenterRGBA: null,
      nonWhitePixels: 0,
      isEmpty: true,
      error: `getContext('2d') returned null for ${width}×${height} canvas.`,
    };
    if (shouldLog) console.error(`[canvas-check:${label}]`, info);
    return info;
  }

  try {
    // Downscale onto a single reused 64x64 software canvas so blank detection and pixel sampling are instant
    let nonWhitePixels = 0;
    let sampleCenterRGBA: [number, number, number, number] | null = null;
    const pCtx = getProbeContext();
    if (pCtx && probeCanvas) {
      pCtx.clearRect(0, 0, 64, 64);
      pCtx.fillStyle = '#FFFFFF';
      pCtx.fillRect(0, 0, 64, 64);
      pCtx.drawImage(canvas, 0, 0, 64, 64);
      const data = pCtx.getImageData(0, 0, 64, 64).data;
      const midIdx = (32 * 64 + 32) * 4;
      sampleCenterRGBA = [data[midIdx], data[midIdx + 1], data[midIdx + 2], data[midIdx + 3]];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 248 || data[i + 1] < 248 || data[i + 2] < 248) {
          nonWhitePixels++;
        }
      }
    } else {
      nonWhitePixels = -1;
    }

    const isEmpty = nonWhitePixels === 0;
    const info: CanvasInspection = {
      label,
      width,
      height,
      ctxOk: true,
      sampleCenterRGBA,
      nonWhitePixels,
      isEmpty,
    };
    if (shouldLog) {
      console.info(
        `[canvas-check:${label}] ${width}×${height} ctx=ok centerRGBA=[${sampleCenterRGBA ? sampleCenterRGBA.join(',') : 'null'}] nonWhiteSampled=${nonWhitePixels}${isEmpty && options.expectNonEmpty ? ' (EMPTY!)' : ''}`
      );
    }
    return info;
  } catch (err) {
    const info: CanvasInspection = {
      label,
      width,
      height,
      ctxOk: true,
      sampleCenterRGBA: null,
      nonWhitePixels: 0,
      isEmpty: true,
      error: `Pixel readback failed: ${err instanceof Error ? err.message : String(err)}`,
    };
    if (shouldLog) console.error(`[canvas-check:${label}]`, info);
    return info;
  }
}
