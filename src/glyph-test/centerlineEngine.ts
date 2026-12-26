import { getNormalizedMask, parseHexRgb } from './glyphMask';
import type {
  CenterlineManifest,
  EditableStroke,
  GlyphEntry,
  GlyphManifest,
  GlyphStrokeEdit,
  PrecomputedGlyphCenterline,
  ReversedStrokesMap,
  SerializedStroke,
  StrokeEditsMap,
} from './types';

export interface CenterlinePoint {
  x: number;
  y: number;
  s: number;
}

export interface CenterlineStroke {
  points: CenterlinePoint[];
  closed: boolean;
  freeStart: boolean;
  freeEnd: boolean;
  length: number;
  isDot: boolean;
  dotScale: number;
  /** True when user explicitly reversed this stroke's inferred direction */
  reversed?: boolean;
  /** True when this stroke came from a manual stroke edit so point order stays locked during drag/render */
  lockOrientation?: boolean;
  /** Human-readable inferred direction summary (e.g. "top→bottom", "CCW loop") */
  directionLabel?: string;
}

export interface ExtractedCenterline {
  glyphId: string;
  width: number;
  height: number;
  strokes: CenterlineStroke[];
  measuredStrokeWidthPx: number;
  origParts: number;
  origHoles: number;
  prunedSpurs: number;
}

export interface TopologyCounts {
  parts: number;
  holes: number;
}

export interface GlyphTopologyAudit {
  origParts: number;
  origHoles: number;
  redrawParts: number;
  redrawHoles: number;
  flagged: boolean;
  reasons: string[];
}

export interface RasterizedCenterline {
  alpha: Float32Array;
  /** Rule-based ink darkness multiplier per pixel (~0.75–1.25; 1.0 when pressure=0) */
  darkness: Float32Array;
}

export const DEFAULT_CENTERLINE_WIDTH_PX = 7.0;
export const DEFAULT_CENTERLINE_SMOOTHING = 0.45;
export const DEFAULT_CENTERLINE_PRESSURE = 0.5;
export const DEFAULT_STROKE_TO_O_RATIO = 0.115;
export const DEFAULT_TAPER_STRENGTH = 0.35;
export const DEFAULT_TAPER_LENGTH_PCT = 0.12;
export const MAX_TAPER_LENGTH_PX = 18.0;
export const MIN_TAPER_STROKE_LEN_PX = 18.0;
export const MIN_TAPER_TIP_RATIO = 0.4;

const extractedCache = new Map<string, ExtractedCenterline>();
const rawExtractedCache = new Map<string, ExtractedCenterline>();
const renderedCanvasCache = new Map<string, HTMLCanvasElement>();
const inkProfileCache = new Map<string, GlyphInkProfile>();
const MAX_RENDERED_CACHE = 600;

/**
 * Row-by-row horizontal ink hull in normalized sheet-1 pixels.
 * x = 0 is the glyph canvas left edge; y = 0 is the glyph baseline (negative above, positive below).
 */
export interface GlyphInkProfile {
  binPx: number;
  minY: number;
  rows: number;
  left: Float32Array;
  right: Float32Array;
  minInkX: number;
  maxInkX: number;
  hasInk: boolean;
}

const PROFILE_BIN_PX = 2;
const PROFILE_MIN_Y = -160;
const PROFILE_MAX_Y = 100;
const PROFILE_ROWS = Math.ceil((PROFILE_MAX_Y - PROFILE_MIN_Y) / PROFILE_BIN_PX);

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes the mean normalized ink height of the lowercase "o" glyph across
 * all available sheets so a stroke-to-"o"-height ratio maps accurately to px.
 */
export function computeMeanNormalizedOHeight(manifest: GlyphManifest | null): number {
  if (!manifest) return 61.13;
  const oGlyphs = manifest.glyphs.filter((g) => g.char === 'o');
  if (oGlyphs.length === 0) return 61.13;
  let sum = 0;
  for (const g of oGlyphs) {
    const scale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
    sum += g.inkHeight * scale;
  }
  return sum / oGlyphs.length;
}

/**
 * Computes the mean normalized ink width of the lowercase "o" glyph across
 * all available sheets so letter/word gaps stay proportional to "o" width.
 */
export function computeMeanNormalizedOWidth(manifest: GlyphManifest | null): number {
  if (!manifest) return 65.22;
  const oGlyphs = manifest.glyphs.filter((g) => g.char === 'o');
  if (oGlyphs.length === 0) return 65.22;
  let sum = 0;
  for (const g of oGlyphs) {
    const scale = manifest.sheets[g.sheetId]?.commonScaleFactor ?? 1;
    sum += g.inkWidth * scale;
  }
  return sum / oGlyphs.length;
}

export function strokeWidthFromORatio(ratio: number, meanOHeight: number): number {
  const safeRatio = clamp(ratio, 0.04, 0.25);
  return Math.round(clamp(meanOHeight * safeRatio, 2.5, 14.0) * 10) / 10;
}

function gaussianBlur3x3(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        out[i] = src[i];
        continue;
      }
      out[i] =
        (src[i] * 4 +
          (src[i - 1] + src[i + 1] + src[i - w] + src[i + w]) * 2 +
          src[i - w - 1] +
          src[i - w + 1] +
          src[i + w - 1] +
          src[i + w + 1]) /
        16;
    }
  }
  return out;
}

function sampleBilinear(field: Float32Array, w: number, h: number, x: number, y: number): number {
  const cx = Math.max(0, Math.min(w - 1.001, x));
  const cy = Math.max(0, Math.min(h - 1.001, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = y0 * w + x0;
  return (
    (field[i00] * (1 - fx) + field[i00 + 1] * fx) * (1 - fy) +
    (field[i00 + w] * (1 - fx) + field[i00 + w + 1] * fx) * fy
  );
}

/**
 * Counts 8-connected foreground parts (area >= minPartArea) and 4-connected
 * interior background holes (area >= minHoleArea, not touching border).
 */
export function countTopology(
  alpha: Float32Array,
  w: number,
  h: number,
  threshold = 0.45,
  minPartArea = 4,
  minHoleArea = 20
): TopologyCounts {
  const n = w * h;
  const bin = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    bin[i] = alpha[i] >= threshold ? 1 : 0;
  }

  const visF = new Uint8Array(n);
  let parts = 0;
  const queue = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (visF[start] || bin[start] === 0) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visF[start] = 1;
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          const row = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = row + nx;
            if (!visF[ni] && bin[ni] === 1) {
              visF[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }
      if (tail >= minPartArea) parts++;
    }
  }

  const visB = new Uint8Array(n);
  let holes = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (visB[start] || bin[start] === 1) continue;
      let head = 0;
      let tail = 0;
      let touchesBorder = false;
      queue[tail++] = start;
      visB[start] = 1;
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx === 0 || cy === 0 || cx === w - 1 || cy === h - 1) touchesBorder = true;
        if (cx > 0) {
          const ni = cur - 1;
          if (!visB[ni] && bin[ni] === 0) {
            visB[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cx < w - 1) {
          const ni = cur + 1;
          if (!visB[ni] && bin[ni] === 0) {
            visB[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cy > 0) {
          const ni = cur - w;
          if (!visB[ni] && bin[ni] === 0) {
            visB[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cy < h - 1) {
          const ni = cur + w;
          if (!visB[ni] && bin[ni] === 0) {
            visB[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }
      if (!touchesBorder && tail >= minHoleArea) holes++;
    }
  }

  return { parts, holes };
}

function fillTinyHoles(binary: Uint8Array, w: number, h: number, maxArea = 32): number {
  const n = w * h;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let filled = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (visited[start] || binary[start] === 1) continue;

      let head = 0;
      let tail = 0;
      let touchesBorder = false;
      queue[tail++] = start;
      visited[start] = 1;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx === 0 || cy === 0 || cx === w - 1 || cy === h - 1) touchesBorder = true;
        if (cx > 0) {
          const ni = cur - 1;
          if (!visited[ni] && binary[ni] === 0) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cx < w - 1) {
          const ni = cur + 1;
          if (!visited[ni] && binary[ni] === 0) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cy > 0) {
          const ni = cur - w;
          if (!visited[ni] && binary[ni] === 0) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
        if (cy < h - 1) {
          const ni = cur + w;
          if (!visited[ni] && binary[ni] === 0) {
            visited[ni] = 1;
            queue[tail++] = ni;
          }
        }
      }

      if (!touchesBorder && tail <= maxArea) {
        for (let k = 0; k < tail; k++) {
          binary[queue[k]] = 1;
        }
        filled++;
      }
    }
  }
  return filled;
}

interface ForegroundComp {
  pixels: number[];
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
}

function findForegroundComponents(
  binary: Uint8Array,
  alpha: Float32Array,
  w: number,
  h: number,
  minArea = 4
): ForegroundComp[] {
  const n = w * h;
  const vis = new Uint8Array(n);
  const queue = new Int32Array(n);
  const comps: ForegroundComp[] = [];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (vis[start] || binary[start] === 0) continue;

      let head = 0;
      let tail = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumW = 0;
      let sumX = 0;
      let sumY = 0;
      const pixels: number[] = [];

      queue[tail++] = start;
      vis[start] = 1;
      while (head < tail) {
        const cur = queue[head++];
        pixels.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const wt = Math.max(0.2, alpha[cur]);
        sumW += wt;
        sumX += cx * wt;
        sumY += cy * wt;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          const row = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = row + nx;
            if (!vis[ni] && binary[ni] === 1) {
              vis[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }

      if (tail >= minArea) {
        comps.push({
          pixels,
          area: tail,
          minX,
          maxX,
          minY,
          maxY,
          cx: sumW > 0 ? sumX / sumW : (minX + maxX) * 0.5,
          cy: sumW > 0 ? sumY / sumW : (minY + maxY) * 0.5,
        });
      }
    }
  }
  return comps;
}

function zhangSuenThinning(binary: Uint8Array, w: number, h: number): Uint8Array {
  const img = new Uint8Array(binary);
  const toClear = new Int32Array(w * h);

  for (let x = 0; x < w; x++) {
    img[x] = 0;
    img[(h - 1) * w + x] = 0;
  }
  for (let y = 0; y < h; y++) {
    img[y * w] = 0;
    img[y * w + w - 1] = 0;
  }

  let changed = true;
  let guard = 0;
  while (changed && guard < 140) {
    changed = false;
    guard++;

    for (let step = 0; step < 2; step++) {
      let clearCount = 0;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (img[i] === 0) continue;

          const p2 = img[i - w];
          const p3 = img[i - w + 1];
          const p4 = img[i + 1];
          const p5 = img[i + w + 1];
          const p6 = img[i + w];
          const p7 = img[i + w - 1];
          const p8 = img[i - 1];
          const p9 = img[i - w - 1];

          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;

          const A =
            (p2 === 0 && p3 === 1 ? 1 : 0) +
            (p3 === 0 && p4 === 1 ? 1 : 0) +
            (p4 === 0 && p5 === 1 ? 1 : 0) +
            (p5 === 0 && p6 === 1 ? 1 : 0) +
            (p6 === 0 && p7 === 1 ? 1 : 0) +
            (p7 === 0 && p8 === 1 ? 1 : 0) +
            (p8 === 0 && p9 === 1 ? 1 : 0) +
            (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }

          toClear[clearCount++] = i;
        }
      }

      if (clearCount > 0) {
        changed = true;
        for (let k = 0; k < clearCount; k++) {
          img[toClear[k]] = 0;
        }
      }
    }
  }
  return img;
}

const NEIGHBORS_8: ReadonlyArray<[number, number]> = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
];

function getNeighbors(skel: Uint8Array, w: number, h: number, idx: number): number[] {
  const x = idx % w;
  const y = (idx - x) / w;
  const res: number[] = [];
  for (let k = 0; k < 8; k++) {
    const nx = x + NEIGHBORS_8[k][0];
    const ny = y + NEIGHBORS_8[k][1];
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    const nIdx = ny * w + nx;
    if (skel[nIdx] === 1) res.push(nIdx);
  }
  return res;
}

function cleanupSkeletonCorners(skel: Uint8Array, w: number, h: number): void {
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (skel[i] === 0) continue;
        const n = skel[i - w];
        const s = skel[i + w];
        const e = skel[i + 1];
        const wst = skel[i - 1];
        const ne = skel[i - w + 1];
        const nw = skel[i - w - 1];
        const se = skel[i + w + 1];
        const sw = skel[i + w - 1];

        if (n && e && sw === 0 && wst === 0 && s === 0 && ne === 0) {
          skel[i] = 0;
        } else if (n && wst && se === 0 && e === 0 && s === 0 && nw === 0) {
          skel[i] = 0;
        } else if (s && e && nw === 0 && wst === 0 && n === 0 && se === 0) {
          skel[i] = 0;
        } else if (s && wst && ne === 0 && e === 0 && n === 0 && sw === 0) {
          skel[i] = 0;
        }
      }
    }
  }
}

function pruneShortSpurs(skel: Uint8Array, w: number, h: number, maxLenPx: number): number {
  let totalPruned = 0;

  for (let pass = 0; pass < 3; pass++) {
    const endpoints: number[] = [];
    for (let i = 0; i < skel.length; i++) {
      if (skel[i] === 0) continue;
      if (getNeighbors(skel, w, h, i).length === 1) {
        endpoints.push(i);
      }
    }

    let prunedThisPass = 0;
    for (const start of endpoints) {
      if (skel[start] === 0) continue;
      const path: number[] = [start];
      let prev = -1;
      let curr = start;
      let dist = 0;
      let hitJunction = false;

      while (dist <= maxLenPx) {
        const nbrs = getNeighbors(skel, w, h, curr).filter((n) => n !== prev);
        if (nbrs.length === 0) break;
        if (nbrs.length >= 2) {
          hitJunction = true;
          break;
        }
        const next = nbrs[0];
        const x0 = curr % w;
        const y0 = (curr - x0) / w;
        const x1 = next % w;
        const y1 = (next - x1) / w;
        dist += Math.hypot(x1 - x0, y1 - y0);
        path.push(next);
        prev = curr;
        curr = next;

        const currDeg = getNeighbors(skel, w, h, curr).length;
        if (currDeg >= 3) {
          hitJunction = true;
          break;
        }
        if (currDeg === 1) break;
      }

      if (hitJunction && dist <= maxLenPx && path.length > 1) {
        for (let k = 0; k < path.length - 1; k++) {
          skel[path[k]] = 0;
        }
        prunedThisPass++;
        totalPruned++;
      }
    }

    if (prunedThisPass === 0) break;
  }
  return totalPruned;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

interface RawBranch {
  pixels: number[];
  startNode: number;
  endNode: number;
  startIsJunction: boolean;
  endIsJunction: boolean;
  closed: boolean;
}

function traceSkeletonBranches(skel: Uint8Array, w: number, h: number): RawBranch[] {
  const degrees = new Int16Array(w * h);
  const nodes: number[] = [];

  for (let i = 0; i < skel.length; i++) {
    if (skel[i] === 0) continue;
    const deg = getNeighbors(skel, w, h, i).length;
    degrees[i] = deg;
    if (deg !== 2) {
      nodes.push(i);
    }
  }

  const visitedEdges = new Set<string>();
  const visitedPixels = new Uint8Array(w * h);
  const branches: RawBranch[] = [];

  for (const start of nodes) {
    const nbrs = getNeighbors(skel, w, h, start);
    if (nbrs.length === 0) continue;

    for (const firstStep of nbrs) {
      const ek = edgeKey(start, firstStep);
      if (visitedEdges.has(ek)) continue;

      const pixels = [start, firstStep];
      visitedEdges.add(ek);
      visitedPixels[start] = 1;
      visitedPixels[firstStep] = 1;

      let prev = start;
      let curr = firstStep;

      while (degrees[curr] === 2) {
        const nextOptions = getNeighbors(skel, w, h, curr).filter((n) => n !== prev);
        if (nextOptions.length === 0) break;
        const next = nextOptions[0];
        const nextEk = edgeKey(curr, next);
        if (visitedEdges.has(nextEk)) break;
        visitedEdges.add(nextEk);
        visitedPixels[next] = 1;
        pixels.push(next);
        prev = curr;
        curr = next;
      }

      branches.push({
        pixels,
        startNode: start,
        endNode: curr,
        startIsJunction: degrees[start] >= 3,
        endIsJunction: degrees[curr] >= 3,
        closed: start === curr && pixels.length > 3,
      });
    }
  }

  for (let i = 0; i < skel.length; i++) {
    if (skel[i] === 0 || visitedPixels[i] === 1) continue;
    const nbrs = getNeighbors(skel, w, h, i);
    if (nbrs.length === 0) continue;

    const pixels = [i];
    visitedPixels[i] = 1;
    let prev = i;
    let curr = nbrs[0];
    let guard = 0;
    while (curr !== i && guard < 2500) {
      guard++;
      visitedPixels[curr] = 1;
      pixels.push(curr);
      const nextOptions = getNeighbors(skel, w, h, curr).filter((n) => n !== prev);
      if (nextOptions.length === 0) break;
      const next = nextOptions[0];
      if (next === i) {
        pixels.push(i);
        break;
      }
      if (visitedPixels[next] === 1) break;
      prev = curr;
      curr = next;
    }

    if (pixels.length > 3) {
      branches.push({
        pixels,
        startNode: i,
        endNode: i,
        startIsJunction: false,
        endIsJunction: false,
        closed: true,
      });
    }
  }

  return branches;
}

interface Pt {
  x: number;
  y: number;
}

function unitTangentFromStart(pts: Pt[], span = 6): { dx: number; dy: number } {
  const k = Math.min(pts.length - 1, span);
  const dx = pts[k].x - pts[0].x;
  const dy = pts[k].y - pts[0].y;
  const len = Math.hypot(dx, dy) || 1;
  return { dx: dx / len, dy: dy / len };
}

function mergeCollinearBranches(branches: RawBranch[], w: number): Array<{
  pts: Pt[];
  closed: boolean;
  freeStart: boolean;
  freeEnd: boolean;
}> {
  const working = branches.map((b) => {
    const pts = b.pixels.map((idx) => ({ x: idx % w, y: Math.floor(idx / w) }));
    return {
      pts,
      startNode: b.startNode,
      endNode: b.endNode,
      startIsJunction: b.startIsJunction,
      endIsJunction: b.endIsJunction,
      closed: b.closed,
      removed: false,
    };
  });

  const junctionNodes = new Set<number>();
  for (const b of working) {
    if (b.startIsJunction && !b.closed) junctionNodes.add(b.startNode);
    if (b.endIsJunction && !b.closed) junctionNodes.add(b.endNode);
  }

  for (const jNode of junctionNodes) {
    const slots: Array<{ branchIdx: number; atStart: boolean; tx: number; ty: number }> = [];
    for (let bi = 0; bi < working.length; bi++) {
      const b = working[bi];
      if (b.removed || b.closed) continue;
      if (b.startNode === jNode) {
        const t = unitTangentFromStart(b.pts, 6);
        slots.push({ branchIdx: bi, atStart: true, tx: t.dx, ty: t.dy });
      } else if (b.endNode === jNode) {
        const rev = [...b.pts].reverse();
        const t = unitTangentFromStart(rev, 6);
        slots.push({ branchIdx: bi, atStart: false, tx: t.dx, ty: t.dy });
      }
    }

    if (slots.length < 2) continue;
    let bestDot = -0.62;
    let bestPair: [number, number] | null = null;
    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        if (slots[i].branchIdx === slots[j].branchIdx) continue;
        const dot = slots[i].tx * slots[j].tx + slots[i].ty * slots[j].ty;
        if (dot < bestDot) {
          bestDot = dot;
          bestPair = [i, j];
        }
      }
    }

    if (!bestPair) continue;
    const sA = slots[bestPair[0]];
    const sB = slots[bestPair[1]];
    const bA = working[sA.branchIdx];
    const bB = working[sB.branchIdx];

    const ptsA = sA.atStart ? [...bA.pts].reverse() : [...bA.pts];
    const startNodeA = sA.atStart ? bA.endNode : bA.startNode;
    const startIsJunctionA = sA.atStart ? bA.endIsJunction : bA.startIsJunction;

    const ptsB = sB.atStart ? [...bB.pts] : [...bB.pts].reverse();
    const endNodeB = sB.atStart ? bB.endNode : bB.startNode;
    const endIsJunctionB = sB.atStart ? bB.endIsJunction : bB.startIsJunction;

    bA.pts = ptsA.concat(ptsB.slice(1));
    bA.startNode = startNodeA;
    bA.startIsJunction = startIsJunctionA;
    bA.endNode = endNodeB;
    bA.endIsJunction = endIsJunctionB;
    bB.removed = true;
  }

  return working
    .filter((b) => !b.removed && b.pts.length >= 2)
    .map((b) => ({
      pts: b.pts,
      closed: b.closed,
      freeStart: !b.closed && !b.startIsJunction,
      freeEnd: !b.closed && !b.endIsJunction,
    }));
}

function buildArcLengthPoints(pts: Pt[], closed: boolean): { points: CenterlinePoint[]; length: number } {
  const source = closed && pts.length > 2 ? [...pts, pts[0]] : pts;
  const out: CenterlinePoint[] = [];
  let s = 0;
  for (let i = 0; i < source.length; i++) {
    if (i > 0) {
      s += Math.hypot(source[i].x - source[i - 1].x, source[i].y - source[i - 1].y);
    }
    out.push({ x: source[i].x, y: source[i].y, s });
  }
  return { points: out, length: s };
}

function resamplePolyline(
  pts: Pt[],
  closed: boolean,
  freeStart: boolean,
  freeEnd: boolean,
  stepPx = 2.0
): CenterlineStroke {
  const { points: raw, length: totalLen } = buildArcLengthPoints(pts, closed);
  if (totalLen < 0.5 || pts.length < 2) {
    return {
      points: [{ x: pts[0].x, y: pts[0].y, s: 0 }],
      closed: false,
      freeStart,
      freeEnd,
      length: totalLen,
      isDot: true,
      dotScale: 1.08,
    };
  }

  const samples = Math.max(2, Math.round(totalLen / stepPx));
  const out: CenterlinePoint[] = [];
  let seg = 0;
  for (let k = 0; k <= samples; k++) {
    const targetS = (k / samples) * totalLen;
    while (seg < raw.length - 2 && raw[seg + 1].s < targetS) seg++;
    const s0 = raw[seg].s;
    const s1 = raw[seg + 1].s;
    const t = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    const x = raw[seg].x + (raw[seg + 1].x - raw[seg].x) * t;
    const y = raw[seg].y + (raw[seg + 1].y - raw[seg].y) * t;
    out.push({ x, y, s: targetS });
  }

  return {
    points: out,
    closed,
    freeStart,
    freeEnd,
    length: totalLen,
    isDot: false,
    dotScale: 1.0,
  };
}

function buildShortAxisStrokeWithWidth(comp: ForegroundComp, imgW: number): CenterlineStroke {
  const bw = comp.maxX - comp.minX + 1;
  const bh = comp.maxY - comp.minY + 1;
  const maxDim = Math.max(bw, bh);
  const minDim = Math.max(1, Math.min(bw, bh));

  if (maxDim / minDim < 1.35 && maxDim <= 18) {
    return {
      points: [{ x: comp.cx, y: comp.cy, s: 0 }],
      closed: false,
      freeStart: true,
      freeEnd: true,
      length: 0,
      isDot: true,
      dotScale: 1.12,
    };
  }

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < comp.pixels.length; i++) {
    const p = comp.pixels[i];
    const px = p % imgW;
    const py = (p - px) / imgW;
    const dx = px - comp.cx;
    const dy = py - comp.cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);

  let minProj = 0;
  let maxProj = 0;
  for (let i = 0; i < comp.pixels.length; i++) {
    const p = comp.pixels[i];
    const px = p % imgW;
    const py = (p - px) / imgW;
    const proj = (px - comp.cx) * ux + (py - comp.cy) * uy;
    if (proj < minProj) minProj = proj;
    if (proj > maxProj) maxProj = proj;
  }

  const halfTrim = Math.min(minDim * 0.34, Math.max(0.5, (maxProj - minProj) * 0.16));
  const p0 = { x: comp.cx + ux * (minProj + halfTrim), y: comp.cy + uy * (minProj + halfTrim), s: 0 };
  const p1 = { x: comp.cx + ux * (maxProj - halfTrim), y: comp.cy + uy * (maxProj - halfTrim), s: 0 };
  const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (len < 1.2) {
    return {
      points: [{ x: comp.cx, y: comp.cy, s: 0 }],
      closed: false,
      freeStart: true,
      freeEnd: true,
      length: 0,
      isDot: true,
      dotScale: 1.1,
    };
  }
  p1.s = len;
  return {
    points: [p0, p1],
    closed: false,
    freeStart: true,
    freeEnd: true,
    length: len,
    isDot: false,
    dotScale: 1.0,
  };
}

/**
 * Infers natural Latin drawing direction for a stroke:
 * - Open strokes: generally top → bottom, left → right.
 * - Closed loops: starts near top and goes counter-clockwise (so the left
 *   side is a heavier downstroke and right side is a lighter upstroke, matching
 *   natural handwritten o / a / e / g / 0).
 */
export function inferAndOrientStroke(stroke: CenterlineStroke, userReversed = false): CenterlineStroke {
  if (stroke.isDot || stroke.points.length < 2) {
    return { ...stroke, reversed: false, directionLabel: 'dot' };
  }

  // Manual stroke edits keep exact user-edited point ordering (never silently flip during drag)
  if (stroke.lockOrientation) {
    const rawPts = stroke.points.map((p) => ({ x: p.x, y: p.y }));
    const pts =
      stroke.closed &&
      rawPts.length > 3 &&
      Math.hypot(rawPts[0].x - rawPts[rawPts.length - 1].x, rawPts[0].y - rawPts[rawPts.length - 1].y) < 1.5
        ? rawPts.slice(0, -1)
        : rawPts;
    const rebuilt = buildArcLengthPoints(pts, stroke.closed);
    let label = 'stroke';
    if (stroke.closed && pts.length > 2) {
      let signedArea = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        signedArea += a.x * b.y - b.x * a.y;
      }
      label = signedArea > 0 ? 'CW loop' : 'CCW loop';
    } else if (pts.length >= 2) {
      const dx = pts[pts.length - 1].x - pts[0].x;
      const dy = pts[pts.length - 1].y - pts[0].y;
      if (Math.abs(dy) < 8) {
        label = dx >= 0 ? 'left→right' : 'right→left';
      } else if (Math.abs(dx) < 8) {
        label = dy >= 0 ? 'top→bottom' : 'bottom→top';
      } else if (dy > 0) {
        label = dx >= 0 ? 'top-left→bottom-right' : 'top-right→bottom-left';
      } else {
        label = dx >= 0 ? 'bottom-left→top-right' : 'bottom-right→top-left';
      }
    }
    return {
      ...stroke,
      points: rebuilt.points,
      length: rebuilt.length,
      reversed: Boolean(stroke.reversed),
      directionLabel: label,
    };
  }

  let pts = stroke.points.map((p) => ({ x: p.x, y: p.y }));
  let freeStart = stroke.freeStart;
  let freeEnd = stroke.freeEnd;
  let label = '';

  if (stroke.closed && pts.length > 3) {
    // Strip duplicate closing vertex if present before re-indexing
    if (
      pts.length > 3 &&
      Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1.5
    ) {
      pts.pop();
    }

    // Signed shoelace area in canvas coords (+y down):
    // negative = CCW visually on screen (left side moves down, right moves up)
    let signedArea = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      signedArea += a.x * b.y - b.x * a.y;
    }

    // Pick topmost point as loop start
    let topIdx = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].y < pts[topIdx].y - 0.5 || (Math.abs(pts[i].y - pts[topIdx].y) <= 0.5 && pts[i].x < pts[topIdx].x)) {
        topIdx = i;
      }
    }
    pts = pts.slice(topIdx).concat(pts.slice(0, topIdx));

    // Orient CCW visually (signedArea < 0 in y-down coords)
    if (signedArea > 0) {
      pts.reverse();
      // Keep top point at index 0
      pts = [pts[pts.length - 1], ...pts.slice(0, -1)];
    }

    if (userReversed) {
      pts.reverse();
      pts = [pts[pts.length - 1], ...pts.slice(0, -1)];
      label = 'CW loop';
    } else {
      label = 'CCW loop';
    }

    const rebuilt = buildArcLengthPoints(pts, true);
    return {
      ...stroke,
      points: rebuilt.points,
      length: rebuilt.length,
      freeStart: false,
      freeEnd: false,
      reversed: userReversed,
      directionLabel: label,
    };
  }

  // Open stroke: score top→bottom (primary) and left→right (secondary)
  const p0 = pts[0];
  const p1 = pts[pts.length - 1];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const isHorizontal = Math.abs(dy) < 8 && Math.abs(dx) >= 8;
  const isVertical = Math.abs(dx) < 8 && Math.abs(dy) >= 8;

  let shouldFlip = false;
  if (isHorizontal) {
    shouldFlip = dx < 0;
  } else if (isVertical) {
    shouldFlip = dy < 0;
  } else {
    // Prefer starting higher (positive dy) and farther left (positive dx)
    shouldFlip = dy * 1.35 + dx * 0.85 < 0;
  }

  if (shouldFlip) {
    pts.reverse();
    const tmp = freeStart;
    freeStart = freeEnd;
    freeEnd = tmp;
  }

  if (userReversed) {
    pts.reverse();
    const tmp = freeStart;
    freeStart = freeEnd;
    freeEnd = tmp;
  }

  const finalDx = pts[pts.length - 1].x - pts[0].x;
  const finalDy = pts[pts.length - 1].y - pts[0].y;
  if (Math.abs(finalDy) < 8) {
    label = finalDx >= 0 ? 'left→right' : 'right→left';
  } else if (Math.abs(finalDx) < 8) {
    label = finalDy >= 0 ? 'top→bottom' : 'bottom→top';
  } else if (finalDy > 0) {
    label = finalDx >= 0 ? 'top-left→bottom-right' : 'top-right→bottom-left';
  } else {
    label = finalDx >= 0 ? 'bottom-left→top-right' : 'bottom-right→top-left';
  }

  const rebuilt = buildArcLengthPoints(pts, false);
  return {
    ...stroke,
    points: rebuilt.points,
    length: rebuilt.length,
    freeStart,
    freeEnd,
    reversed: userReversed,
    directionLabel: label,
  };
}

/** Applies inferred directions + any user per-stroke reversals to an extracted glyph. */
export function applyStrokeDirections(
  extracted: ExtractedCenterline,
  reversedIndices?: number[]
): ExtractedCenterline {
  const revSet = reversedIndices && reversedIndices.length > 0 ? new Set(reversedIndices) : null;
  const strokes = extracted.strokes.map((s, idx) =>
    inferAndOrientStroke(s, revSet ? revSet.has(idx) : Boolean(s.reversed))
  );
  return { ...extracted, strokes };
}

/**
 * Heals skeleton junction artifacts across all glyphs (including precomputed centerlines):
 * 1. Collapses 1–4.5 px Zhang-Suen junction micro-bridges (!freeStart && !freeEnd) and
 *    tiny dangling junction spurs (<= 4.0 px with one junction end and one free end).
 * 2. Snaps all incident junction endpoints within each cluster to one exact centroid.
 * 3. Continues smoothly through junctions as one unbroken stroke where tangents align
 *    (measured over a wide chord so 1–2 px raster kinks don't break stems in m, n, r, etc.).
 */
export function healCenterlineJunctions(rawStrokes: CenterlineStroke[]): {
  strokes: CenterlineStroke[];
  collapsedBridges: number;
  mergedPairs: number;
} {
  if (rawStrokes.length <= 1) {
    return { strokes: rawStrokes.map((s) => ({ ...s })), collapsedBridges: 0, mergedPairs: 0 };
  }

  // Deep clone working strokes so raw diagnostics stay untouched
  type WorkStroke = {
    pts: Pt[];
    closed: boolean;
    freeStart: boolean;
    freeEnd: boolean;
    isDot: boolean;
    dotScale: number;
    length: number;
    removed: boolean;
  };

  const work: WorkStroke[] = rawStrokes.map((s) => {
    const pts = s.points.map((p) => ({ x: p.x, y: p.y }));
    const { length } = s.isDot || pts.length < 2 ? { length: 0 } : buildArcLengthPoints(pts, s.closed);
    return {
      pts,
      closed: s.closed,
      freeStart: s.freeStart,
      freeEnd: s.freeEnd,
      isDot: s.isDot,
      dotScale: s.dotScale,
      length,
      removed: false,
    };
  });

  // Identify tiny junction micro-bridges & dangling micro-spurs
  let collapsedBridges = 0;
  const clusterSeeds: Array<Pt> = [];
  const bridgeEndPts: Array<Pt> = [];

  for (const ws of work) {
    if (ws.closed || ws.isDot || ws.pts.length < 2) continue;
    const isBridge = !ws.freeStart && !ws.freeEnd && ws.length <= 4.5;
    const isTinySpur = (ws.freeStart !== ws.freeEnd) && ws.length <= 4.0;
    if (isBridge || isTinySpur) {
      for (const p of [ws.pts[0], ws.pts[ws.pts.length - 1]]) {
        bridgeEndPts.push({ x: p.x, y: p.y });
      }
      ws.removed = true;
      collapsedBridges++;
    }
  }

  // Also gather all junction endpoints (including closed-loop junction anchors)
  type EpRef = { si: number; atStart: boolean; x: number; y: number };
  const epRefs: EpRef[] = [];
  for (let si = 0; si < work.length; si++) {
    const ws = work[si];
    if (ws.removed || ws.isDot || ws.pts.length < 2) continue;
    if (ws.closed) {
      epRefs.push({ si, atStart: true, x: ws.pts[0].x, y: ws.pts[0].y });
      continue;
    }
    if (!ws.freeStart) {
      epRefs.push({ si, atStart: true, x: ws.pts[0].x, y: ws.pts[0].y });
    }
    if (!ws.freeEnd) {
      const last = ws.pts[ws.pts.length - 1];
      epRefs.push({ si, atStart: false, x: last.x, y: last.y });
    }
  }

  // Union-find endpoints and bridge endpoints within 3.0 px into exact junction clusters
  const allPts: Pt[] = [
    ...epRefs.map((e) => ({ x: e.x, y: e.y })),
    ...bridgeEndPts,
  ];
  for (const p of allPts) clusterSeeds.push(p);
  const m = clusterSeeds.length;
  const parent = new Int32Array(m);
  for (let i = 0; i < m; i++) parent[i] = i;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const snapRadius = 3.0;
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      if (Math.hypot(clusterSeeds[i].x - clusterSeeds[j].x, clusterSeeds[i].y - clusterSeeds[j].y) <= snapRadius) {
        union(i, j);
      }
    }
  }

  const clusterSums = new Map<number, { sx: number; sy: number; count: number }>();
  for (let i = 0; i < m; i++) {
    const r = find(i);
    const acc = clusterSums.get(r) ?? { sx: 0, sy: 0, count: 0 };
    acc.sx += clusterSeeds[i].x;
    acc.sy += clusterSeeds[i].y;
    acc.count++;
    clusterSums.set(r, acc);
  }

  // Snap each incident junction endpoint (open strokes) to the cluster centroid
  for (let i = 0; i < epRefs.length; i++) {
    const ep = epRefs[i];
    const ws = work[ep.si];
    if (ws.closed) continue;
    const acc = clusterSums.get(find(i));
    if (!acc || acc.count < 2) continue;
    const cx = acc.sx / acc.count;
    const cy = acc.sy / acc.count;
    if (ep.atStart) {
      ws.pts[0] = { x: cx, y: cy };
    } else {
      ws.pts[ws.pts.length - 1] = { x: cx, y: cy };
    }
  }

  // Helper: outward unit tangent pointing AWAY from the endpoint over a chord of ~10 px
  const chordTangent = (pts: Pt[], fromStart: boolean, targetDist = 10.0): { dx: number; dy: number } => {
    const p0 = fromStart ? pts[0] : pts[pts.length - 1];
    let accum = 0;
    let pick = p0;
    if (fromStart) {
      for (let k = 1; k < pts.length; k++) {
        accum += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
        pick = pts[k];
        if (accum >= targetDist) break;
      }
    } else {
      for (let k = pts.length - 2; k >= 0; k--) {
        accum += Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y);
        pick = pts[k];
        if (accum >= targetDist) break;
      }
    }
    const dx = pick.x - p0.x;
    const dy = pick.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    return { dx: dx / len, dy: dy / len };
  };

  // Iteratively merge collinear open stroke pairs meeting at any junction cluster
  let mergedPairs = 0;
  for (let pass = 0; pass < 8; pass++) {
    let didMerge = false;

    const liveEnds: Array<{ si: number; atStart: boolean; x: number; y: number; tx: number; ty: number }> = [];
    for (let si = 0; si < work.length; si++) {
      const ws = work[si];
      if (ws.removed || ws.closed || ws.isDot || ws.pts.length < 2) continue;
      if (!ws.freeStart) {
        const t = chordTangent(ws.pts, true, 10);
        liveEnds.push({ si, atStart: true, x: ws.pts[0].x, y: ws.pts[0].y, tx: t.dx, ty: t.dy });
      }
      if (!ws.freeEnd) {
        const pLast = ws.pts[ws.pts.length - 1];
        const t = chordTangent(ws.pts, false, 10);
        liveEnds.push({ si, atStart: false, x: pLast.x, y: pLast.y, tx: t.dx, ty: t.dy });
      }
    }

    // Group live junction ends that share the same physical junction (<= 3.2 px)
    const used = new Uint8Array(liveEnds.length);
    for (let i = 0; i < liveEnds.length; i++) {
      if (used[i]) continue;
      const group: number[] = [i];
      used[i] = 1;
      for (let q = 0; q < group.length; q++) {
        const cur = liveEnds[group[q]];
        for (let j = 0; j < liveEnds.length; j++) {
          if (used[j]) continue;
          const cand = liveEnds[j];
          if (Math.hypot(cur.x - cand.x, cur.y - cand.y) <= 3.2) {
            used[j] = 1;
            group.push(j);
          }
        }
      }

      if (group.length < 2) continue;

      let bestDot = -0.55; // <= ~56 deg deflection smoothly continues through the junction
      let bestPair: [number, number] | null = null;
      for (let a = 0; a < group.length; a++) {
        const eA = liveEnds[group[a]];
        for (let b = a + 1; b < group.length; b++) {
          const eB = liveEnds[group[b]];
          if (eA.si === eB.si) continue;
          const dot = eA.tx * eB.tx + eA.ty * eB.ty;
          if (dot < bestDot) {
            bestDot = dot;
            bestPair = [group[a], group[b]];
          }
        }
      }

      if (!bestPair) continue;
      const eA = liveEnds[bestPair[0]];
      const eB = liveEnds[bestPair[1]];
      const sA = work[eA.si];
      const sB = work[eB.si];
      if (sA.removed || sB.removed) continue;

      const ptsA = eA.atStart ? [...sA.pts].reverse() : [...sA.pts];
      const freeStartA = eA.atStart ? sA.freeEnd : sA.freeStart;
      const ptsB = eB.atStart ? [...sB.pts] : [...sB.pts].reverse();
      const freeEndB = eB.atStart ? sB.freeEnd : sB.freeStart;

      // Drop duplicate point at junction seam
      const seam = ptsA[ptsA.length - 1];
      const firstB = ptsB[0];
      const tailB = Math.hypot(seam.x - firstB.x, seam.y - firstB.y) < 3.5 ? ptsB.slice(1) : ptsB;
      sA.pts = ptsA.concat(tailB);
      sA.freeStart = freeStartA;
      sA.freeEnd = freeEndB;
      sA.length = buildArcLengthPoints(sA.pts, false).length;
      sB.removed = true;

      mergedPairs++;
      didMerge = true;
      break;
    }

    if (!didMerge) break;
  }

  // Finalize: rebuild arc lengths & check if a junction end still touches another live stroke
  const surviving = work.filter((ws) => !ws.removed);
  const result: CenterlineStroke[] = surviving.map((ws) => {
    if (ws.isDot || ws.pts.length < 2) {
      return {
        points: ws.pts.length > 0 ? [{ x: ws.pts[0].x, y: ws.pts[0].y, s: 0 }] : [],
        closed: false,
        freeStart: true,
        freeEnd: true,
        length: 0,
        isDot: true,
        dotScale: ws.dotScale,
      };
    }
    const rebuilt = buildArcLengthPoints(ws.pts, ws.closed);
    return {
      points: rebuilt.points,
      closed: ws.closed,
      freeStart: ws.closed ? false : ws.freeStart,
      freeEnd: ws.closed ? false : ws.freeEnd,
      length: rebuilt.length,
      isDot: false,
      dotScale: ws.dotScale,
    };
  });

  // If a merged stroke's endpoint was only ever connected to the merged sibling (now 0 other strokes nearby),
  // wait: keep it as a junction if it touches any other stroke body within 5.5 px (e.g. arch meeting stem)
  for (let i = 0; i < result.length; i++) {
    const st = result[i];
    if (st.closed || st.isDot || st.points.length < 2) continue;
    const checkEnd = (isStart: boolean, flag: boolean): boolean => {
      if (flag) return true;
      const p = isStart ? st.points[0] : st.points[st.points.length - 1];
      for (let j = 0; j < result.length; j++) {
        if (j === i) continue;
        const other = result[j];
        for (let k = 0; k < other.points.length; k++) {
          if (Math.hypot(p.x - other.points[k].x, p.y - other.points[k].y) <= 6.0) {
            return false;
          }
        }
      }
      return true;
    };
    st.freeStart = checkEnd(true, st.freeStart);
    st.freeEnd = checkEnd(false, st.freeEnd);
  }

  return { strokes: result, collapsedBridges, mergedPairs };
}

/**
 * Corner-preserving pixel-kink smoother:
 * - Removes ONLY tiny pixel-level staircase jitter.
 * - Measures turn angles across a wider chord (±5 px) so genuine corners
 *   (e.g. e, t, a, z, M, k, 4, 7) stay locked and crisp.
 * - Caps total drift from raw skeleton to <= 0.85 px so loops and the letter's
 *   overall irregular handwritten shape never wash out.
 */
export function smoothPixelKinks(
  stroke: CenterlineStroke,
  smoothing: number
): CenterlineStroke {
  const sAmt = clamp(smoothing, 0, 1);
  if (sAmt <= 0.01 || stroke.isDot || stroke.points.length <= 3) {
    return stroke;
  }

  const pts = stroke.points;
  const n = pts.length;
  const closed = stroke.closed;
  const count = closed && Math.hypot(pts[0].x - pts[n - 1].x, pts[0].y - pts[n - 1].y) < 1.5 ? n - 1 : n;
  if (count <= 3) return stroke;

  const anchorX = new Float32Array(count);
  const anchorY = new Float32Array(count);
  const curX = new Float32Array(count);
  const curY = new Float32Array(count);
  const cornerKeep = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    anchorX[i] = pts[i].x;
    anchorY[i] = pts[i].y;
    curX[i] = pts[i].x;
    curY[i] = pts[i].y;
  }

  // Wider chord span (~5–6 px) detects TRUE corners while ignoring 1px raster steps
  const avgStep = stroke.length / Math.max(1, count - 1);
  const wideSpan = Math.max(2, Math.round(5.5 / Math.max(0.8, avgStep)));

  for (let i = 0; i < count; i++) {
    if (!closed && (i === 0 || i === count - 1)) {
      cornerKeep[i] = 0;
      continue;
    }
    const iPrev = closed ? (i - wideSpan + count) % count : Math.max(0, i - wideSpan);
    const iNext = closed ? (i + wideSpan) % count : Math.min(count - 1, i + wideSpan);
    if (iPrev === i || iNext === i) {
      cornerKeep[i] = 1;
      continue;
    }
    const vx1 = curX[i] - curX[iPrev];
    const vy1 = curY[i] - curY[iPrev];
    const vx2 = curX[iNext] - curX[i];
    const vy2 = curY[iNext] - curY[i];
    const l1 = Math.hypot(vx1, vy1);
    const l2 = Math.hypot(vx2, vy2);
    if (l1 < 0.5 || l2 < 0.5) {
      cornerKeep[i] = 1;
      continue;
    }
    const cosAngle = clamp((vx1 * vx2 + vy1 * vy2) / (l1 * l2), -1, 1);
    const turnDeg = (Math.acos(cosAngle) * 180) / Math.PI;
    // Below 22° = smooth micro-kink candidate; above 52° = locked genuine corner
    cornerKeep[i] = 1 - smoothstep(22, 52, turnDeg);
  }

  const nextX = new Float32Array(count);
  const nextY = new Float32Array(count);
  const iters = Math.max(1, Math.round(sAmt * 4));
  const rate = 0.34 * sAmt;
  const maxDrift = 0.85;

  for (let iter = 0; iter < iters; iter++) {
    for (let i = 0; i < count; i++) {
      if (!closed && (i === 0 || i === count - 1)) {
        nextX[i] = curX[i];
        nextY[i] = curY[i];
        continue;
      }
      const keep = cornerKeep[i];
      if (keep <= 0.001) {
        nextX[i] = curX[i];
        nextY[i] = curY[i];
        continue;
      }
      const iPrev = closed ? (i - 1 + count) % count : i - 1;
      const iNext = closed ? (i + 1) % count : i + 1;
      const avgX = (curX[iPrev] + curX[iNext]) * 0.5;
      const avgY = (curY[iPrev] + curY[iNext]) * 0.5;

      let nx = curX[i] + (avgX - curX[i]) * rate * keep;
      let ny = curY[i] + (avgY - curY[i]) * rate * keep;

      const dx = nx - anchorX[i];
      const dy = ny - anchorY[i];
      const drift = Math.hypot(dx, dy);
      if (drift > maxDrift) {
        nx = anchorX[i] + (dx / drift) * maxDrift;
        ny = anchorY[i] + (dy / drift) * maxDrift;
      }
      nextX[i] = nx;
      nextY[i] = ny;
    }
    curX.set(nextX);
    curY.set(nextY);
  }

  const outPts: Pt[] = [];
  for (let i = 0; i < count; i++) {
    outPts.push({ x: curX[i], y: curY[i] });
  }
  const rebuilt = buildArcLengthPoints(outPts, closed);
  return {
    ...stroke,
    points: rebuilt.points,
    length: rebuilt.length,
  };
}

export function measureStrokeWidthFromAlpha(alpha: Float32Array, w: number, h: number): number {
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    bin[i] = alpha[i] >= 0.45 ? 1 : 0;
  }
  fillTinyHoles(bin, w, h, 32);

  const skel = zhangSuenThinning(bin, w, h);
  cleanupSkeletonCorners(skel, w, h);

  const widths: number[] = [];
  const step = 0.25;
  const maxProbe = 18;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (skel[i] === 0 || alpha[i] < 0.45) continue;

      const nbrs = getNeighbors(skel, w, h, i);
      if (nbrs.length !== 2) continue;

      const x0 = nbrs[0] % w;
      const y0 = (nbrs[0] - x0) / w;
      const x1 = nbrs[1] % w;
      const y1 = (nbrs[1] - x1) / w;
      const tx = x1 - x0;
      const ty = y1 - y0;
      const tLen = Math.hypot(tx, ty);
      if (tLen < 0.5) continue;

      const nx = -ty / tLen;
      const ny = tx / tLen;

      let dPos = 0;
      let prev = alpha[i];
      for (let d = step; d <= maxProbe; d += step) {
        const val = sampleBilinear(alpha, w, h, x + nx * d, y + ny * d);
        if (val < 0.5) {
          const frac = prev > val ? (prev - 0.5) / (prev - val) : 0;
          dPos = d - step + frac * step;
          break;
        }
        prev = val;
      }

      let dNeg = 0;
      prev = alpha[i];
      for (let d = step; d <= maxProbe; d += step) {
        const val = sampleBilinear(alpha, w, h, x - nx * d, y - ny * d);
        if (val < 0.5) {
          const frac = prev > val ? (prev - 0.5) / (prev - val) : 0;
          dNeg = d - step + frac * step;
          break;
        }
        prev = val;
      }

      if (dPos > 0 && dNeg > 0) {
        const total = dPos + dNeg;
        if (total >= 0.8 && total <= 26) {
          widths.push(total);
        }
      }
    }
  }

  if (widths.length === 0) return 0;
  widths.sort((a, b) => a - b);
  return widths[Math.floor(widths.length * 0.5)];
}

export function extractCenterlineFromMask(
  glyphId: string,
  alpha: Float32Array,
  _dt: Float32Array,
  w: number,
  h: number
): ExtractedCenterline {
  const origTopo = countTopology(alpha, w, h, 0.45, 4, 20);
  const smoothAlpha = gaussianBlur3x3(alpha, w, h);

  const binary = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    binary[i] = smoothAlpha[i] >= 0.46 ? 1 : 0;
  }

  fillTinyHoles(binary, w, h, 36);

  const measuredStrokeWidthPx = measureStrokeWidthFromAlpha(alpha, w, h) || 10;
  const comps = findForegroundComponents(binary, alpha, w, h, 4);

  const strokes: CenterlineStroke[] = [];
  let totalPrunedSpurs = 0;

  for (const comp of comps) {
    const bw = comp.maxX - comp.minX + 1;
    const bh = comp.maxY - comp.minY + 1;
    const maxDim = Math.max(bw, bh);
    const minDim = Math.max(1, Math.min(bw, bh));

    if (maxDim <= Math.max(16, measuredStrokeWidthPx * 1.45) && maxDim / minDim < 1.38) {
      strokes.push({
        points: [{ x: comp.cx, y: comp.cy, s: 0 }],
        closed: false,
        freeStart: true,
        freeEnd: true,
        length: 0,
        isDot: true,
        dotScale: 1.12,
      });
      continue;
    }

    if (maxDim <= Math.max(20, measuredStrokeWidthPx * 1.85) && comp.area <= 260) {
      const subBin = new Uint8Array(w * h);
      for (let k = 0; k < comp.pixels.length; k++) subBin[comp.pixels[k]] = 1;
      const skelTest = zhangSuenThinning(subBin, w, h);
      cleanupSkeletonCorners(skelTest, w, h);
      const branchesTest = traceSkeletonBranches(skelTest, w, h);
      const totalSkelLen = branchesTest.reduce((acc, b) => acc + b.pixels.length, 0);

      if (totalSkelLen < 6) {
        strokes.push(buildShortAxisStrokeWithWidth(comp, w));
        continue;
      }

      const maxSpur = Math.max(3.5, Math.min(6.5, measuredStrokeWidthPx * 0.45));
      totalPrunedSpurs += pruneShortSpurs(skelTest, w, h, maxSpur);
      const finalBranches = traceSkeletonBranches(skelTest, w, h);
      const merged = mergeCollinearBranches(finalBranches, w);
      if (merged.length === 0) {
        strokes.push(buildShortAxisStrokeWithWidth(comp, w));
        continue;
      }
      for (const b of merged) {
        strokes.push(resamplePolyline(b.pts, b.closed, b.freeStart, b.freeEnd, 1.5));
      }
      continue;
    }

    const compBin = new Uint8Array(w * h);
    for (let k = 0; k < comp.pixels.length; k++) compBin[comp.pixels[k]] = 1;
    const skel = zhangSuenThinning(compBin, w, h);
    cleanupSkeletonCorners(skel, w, h);

    const maxSpurLen = Math.max(3.5, Math.min(7.0, measuredStrokeWidthPx * 0.52));
    totalPrunedSpurs += pruneShortSpurs(skel, w, h, maxSpurLen);

    const rawBranches = traceSkeletonBranches(skel, w, h);
    const merged = mergeCollinearBranches(rawBranches, w);

    if (merged.length === 0) {
      strokes.push(buildShortAxisStrokeWithWidth(comp, w));
      continue;
    }

    for (const b of merged) {
      strokes.push(resamplePolyline(b.pts, b.closed, b.freeStart, b.freeEnd, 2.0));
    }
  }

  return applyStrokeDirections({
    glyphId,
    width: w,
    height: h,
    strokes,
    measuredStrokeWidthPx,
    origParts: origTopo.parts,
    origHoles: origTopo.holes,
    prunedSpurs: totalPrunedSpurs,
  });
}

export function serializeCenterline(extracted: ExtractedCenterline): PrecomputedGlyphCenterline {
  const strokes: SerializedStroke[] = extracted.strokes.map((s) => {
    const pts: number[] = [];
    for (let i = 0; i < s.points.length; i++) {
      pts.push(round1(s.points[i].x), round1(s.points[i].y));
    }
    const entry: SerializedStroke = {
      pts,
      closed: s.closed,
      freeStart: s.freeStart,
      freeEnd: s.freeEnd,
    };
    if (s.isDot) entry.isDot = true;
    if (Math.abs(s.dotScale - 1.0) > 0.01) entry.dotScale = round1(s.dotScale);
    return entry;
  });

  return {
    width: extracted.width,
    height: extracted.height,
    origWidthPx: round1(extracted.measuredStrokeWidthPx),
    origParts: extracted.origParts,
    origHoles: extracted.origHoles,
    prunedSpurs: extracted.prunedSpurs,
    strokes,
  };
}

export function deserializeCenterline(
  glyphId: string,
  data: PrecomputedGlyphCenterline
): ExtractedCenterline {
  const strokes: CenterlineStroke[] = data.strokes.map((s) => {
    const pts: Pt[] = [];
    for (let i = 0; i < s.pts.length; i += 2) {
      pts.push({ x: s.pts[i], y: s.pts[i + 1] });
    }
    if (s.isDot || pts.length < 2) {
      return {
        points: pts.length > 0 ? [{ x: pts[0].x, y: pts[0].y, s: 0 }] : [],
        closed: false,
        freeStart: true,
        freeEnd: true,
        length: 0,
        isDot: true,
        dotScale: s.dotScale ?? 1.08,
      };
    }
    const { points, length } = buildArcLengthPoints(pts, false);
    return {
      points,
      closed: s.closed,
      freeStart: s.freeStart,
      freeEnd: s.freeEnd,
      length,
      isDot: false,
      dotScale: s.dotScale ?? 1.0,
    };
  });

  return {
    glyphId,
    width: data.width,
    height: data.height,
    strokes,
    measuredStrokeWidthPx: data.origWidthPx,
    origParts: data.origParts,
    origHoles: data.origHoles,
    prunedSpurs: data.prunedSpurs,
  };
}

export function getRawGlyphCenterline(
  glyph: GlyphEntry,
  img: HTMLImageElement | undefined,
  precomputed?: Map<string, PrecomputedGlyphCenterline>
): ExtractedCenterline | null {
  let raw = rawExtractedCache.get(glyph.id);
  if (!raw) {
    const pre = precomputed?.get(glyph.id);
    if (pre) {
      raw = deserializeCenterline(glyph.id, pre);
      rawExtractedCache.set(glyph.id, raw);
    } else if (img && img.complete && img.naturalWidth > 0) {
      const mask = getNormalizedMask(glyph, img);
      raw = extractCenterlineFromMask(glyph.id, mask.alpha, mask.dt, mask.width, mask.height);
      rawExtractedCache.set(glyph.id, raw);
    }
  }
  return raw ?? null;
}

/** Fast deterministic FNV-1a hash of a GlyphStrokeEdit for cache invalidation. */
export function hashStrokeEdit(edit: GlyphStrokeEdit | undefined): string {
  if (!edit || edit.strokes.length === 0) return '';
  const str = JSON.stringify(edit);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Materializes an immutable snapshot of healed+oriented strokes into editable overlay data. */
export function materializeEditableStrokes(
  extracted: ExtractedCenterline,
  reversedIndices?: number[]
): EditableStroke[] {
  const oriented = applyStrokeDirections(extracted, reversedIndices);
  return oriented.strokes.map((s, idx) => {
    const rawPts = s.points;
    const isClosedDup =
      s.closed &&
      rawPts.length > 3 &&
      Math.hypot(
        rawPts[0].x - rawPts[rawPts.length - 1].x,
        rawPts[0].y - rawPts[rawPts.length - 1].y
      ) < 1.5;
    const count = isClosedDup ? rawPts.length - 1 : rawPts.length;
    const pts: number[] = [];
    for (let i = 0; i < count; i++) {
      pts.push(round1(rawPts[i].x), round1(rawPts[i].y));
    }
    const entry: EditableStroke = {
      id: `s${idx}`,
      pts,
      closed: s.closed,
      freeStart: s.closed ? false : s.freeStart,
      freeEnd: s.closed ? false : s.freeEnd,
    };
    if (s.isDot) entry.isDot = true;
    if (Math.abs(s.dotScale - 1.0) > 0.01) entry.dotScale = round1(s.dotScale);
    if (s.reversed) entry.reversed = true;
    return entry;
  });
}

/** Converts an EditableStroke back into a live CenterlineStroke (with orientation locked). */
export function editableStrokeToCenterline(s: EditableStroke): CenterlineStroke {
  const pts: Pt[] = [];
  for (let i = 0; i < s.pts.length; i += 2) {
    pts.push({ x: s.pts[i], y: s.pts[i + 1] });
  }
  if (s.isDot || pts.length < 2) {
    return {
      points: pts.length > 0 ? [{ x: pts[0].x, y: pts[0].y, s: 0 }] : [],
      closed: false,
      freeStart: true,
      freeEnd: true,
      length: 0,
      isDot: true,
      dotScale: s.dotScale ?? 1.08,
      reversed: false,
      lockOrientation: true,
      directionLabel: 'dot',
    };
  }
  const rebuilt = buildArcLengthPoints(pts, s.closed);
  return inferAndOrientStroke({
    points: rebuilt.points,
    closed: s.closed,
    freeStart: s.closed ? false : s.freeStart,
    freeEnd: s.closed ? false : s.freeEnd,
    length: rebuilt.length,
    isDot: false,
    dotScale: s.dotScale ?? 1.0,
    reversed: Boolean(s.reversed),
    lockOrientation: true,
  });
}

/** Builds a renderable ExtractedCenterline from a user stroke edit overlay (skipping deleted segments). */
export function buildExtractedFromStrokeEdit(
  base: ExtractedCenterline,
  edit: GlyphStrokeEdit
): ExtractedCenterline {
  const strokes: CenterlineStroke[] = [];
  for (const s of edit.strokes) {
    if (s.deleted) continue;
    if (s.pts.length < 2) continue;
    strokes.push(editableStrokeToCenterline(s));
  }
  return {
    ...base,
    strokes,
  };
}

/** Reverses an EditableStroke's point order explicitly and swaps freeStart/freeEnd. */
export function reverseEditableStroke(stroke: EditableStroke): EditableStroke {
  if (stroke.isDot || stroke.pts.length < 4) return stroke;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < stroke.pts.length; i += 2) {
    pairs.push([stroke.pts[i], stroke.pts[i + 1]]);
  }
  pairs.reverse();
  const nextPts: number[] = [];
  for (const [x, y] of pairs) {
    nextPts.push(x, y);
  }
  return {
    ...stroke,
    pts: nextPts,
    freeStart: stroke.closed ? false : stroke.freeEnd,
    freeEnd: stroke.closed ? false : stroke.freeStart,
    reversed: !stroke.reversed,
  };
}

/** Distance from point (px, py) to segment (x0, y0)-(x1, y1), plus clamped projection parameter t. */
export function closestPointOnSegment(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { x: number; y: number; t: number; dist: number } {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const vv = vx * vx + vy * vy;
  const t = vv > 1e-6 ? clamp(((px - x0) * vx + (py - y0) * vy) / vv, 0, 1) : 0;
  const cx = x0 + vx * t;
  const cy = y0 + vy * t;
  return { x: cx, y: cy, t, dist: Math.hypot(px - cx, py - cy) };
}

/**
 * Splits an EditableStroke at segment index `segIdx` and fraction `t` in [0, 1].
 * - Open stroke: produces 2 open segments sharing the split point.
 * - Closed loop: opens the loop into 1 open segment starting & ending at the split point
 *   so clicking a second point cleanly cuts out any arc to delete.
 */
export function splitEditableStrokeAt(
  stroke: EditableStroke,
  segIdx: number,
  t: number,
  makeId: (suffix: string) => string
): { result: EditableStroke[]; mode: 'split' | 'opened' | 'noop' } {
  if (stroke.isDot || stroke.pts.length < 4) {
    return { result: [stroke], mode: 'noop' };
  }
  const pairs: Pt[] = [];
  for (let i = 0; i < stroke.pts.length; i += 2) {
    pairs.push({ x: stroke.pts[i], y: stroke.pts[i + 1] });
  }
  const n = pairs.length;
  const segCount = stroke.closed ? n : n - 1;
  if (segCount <= 0) return { result: [stroke], mode: 'noop' };

  const safeSeg = clamp(segIdx, 0, segCount - 1);
  const pA = pairs[safeSeg];
  const pB = pairs[(safeSeg + 1) % n];
  const cut: Pt = {
    x: round1(pA.x + (pB.x - pA.x) * t),
    y: round1(pA.y + (pB.y - pA.y) * t),
  };

  if (stroke.closed) {
    // Open the closed loop at `cut` so the next split cleanly isolates an arc
    const ordered: Pt[] = [cut];
    for (let k = 1; k <= n; k++) {
      const idx = (safeSeg + k) % n;
      const pt = pairs[idx];
      if (Math.hypot(pt.x - ordered[ordered.length - 1].x, pt.y - ordered[ordered.length - 1].y) > 0.3) {
        ordered.push(pt);
      }
    }
    if (Math.hypot(cut.x - ordered[ordered.length - 1].x, cut.y - ordered[ordered.length - 1].y) > 0.3) {
      ordered.push(cut);
    }
    const flat: number[] = [];
    for (const p of ordered) flat.push(round1(p.x), round1(p.y));
    return {
      result: [
        {
          ...stroke,
          pts: flat,
          closed: false,
          freeStart: true,
          freeEnd: true,
        },
      ],
      mode: 'opened',
    };
  }

  // Open stroke -> split into partA and partB
  const partAPts: Pt[] = pairs.slice(0, safeSeg + 1);
  if (Math.hypot(cut.x - partAPts[partAPts.length - 1].x, cut.y - partAPts[partAPts.length - 1].y) > 0.2) {
    partAPts.push(cut);
  }
  const partBPts: Pt[] = [cut];
  for (let i = safeSeg + 1; i < n; i++) {
    if (Math.hypot(pairs[i].x - partBPts[partBPts.length - 1].x, pairs[i].y - partBPts[partBPts.length - 1].y) > 0.2) {
      partBPts.push(pairs[i]);
    }
  }

  if (partAPts.length < 2 || partBPts.length < 2) {
    return { result: [stroke], mode: 'noop' };
  }

  const flatten = (arr: Pt[]) => {
    const out: number[] = [];
    for (const p of arr) out.push(round1(p.x), round1(p.y));
    return out;
  };

  const partA: EditableStroke = {
    id: makeId(`${stroke.id}_a`),
    pts: flatten(partAPts),
    closed: false,
    freeStart: stroke.freeStart,
    freeEnd: true,
    dotScale: stroke.dotScale,
    reversed: stroke.reversed,
  };
  const partB: EditableStroke = {
    id: makeId(`${stroke.id}_b`),
    pts: flatten(partBPts),
    closed: false,
    freeStart: true,
    freeEnd: stroke.freeEnd,
    dotScale: stroke.dotScale,
    reversed: stroke.reversed,
  };

  return { result: [partA, partB], mode: 'split' };
}

/**
 * Re-evaluates freeStart / freeEnd junction flags on non-deleted open strokes
 * based on proximity to any other non-deleted stroke segment.
 */
export function refreshEndpointJunctionFlags(
  strokes: EditableStroke[],
  junctionDistPx = 4.2
): EditableStroke[] {
  const activePairs = strokes.map((s) => {
    const pts: Pt[] = [];
    for (let i = 0; i < s.pts.length; i += 2) pts.push({ x: s.pts[i], y: s.pts[i + 1] });
    return { deleted: Boolean(s.deleted), closed: s.closed, isDot: Boolean(s.isDot), pts };
  });

  const touchesOther = (selfIdx: number, px: number, py: number): boolean => {
    for (let j = 0; j < activePairs.length; j++) {
      if (j === selfIdx) continue;
      const o = activePairs[j];
      if (o.deleted || o.pts.length === 0) continue;
      if (o.isDot || o.pts.length === 1) {
        if (Math.hypot(px - o.pts[0].x, py - o.pts[0].y) <= junctionDistPx) return true;
        continue;
      }
      const segCount = o.closed ? o.pts.length : o.pts.length - 1;
      for (let k = 0; k < segCount; k++) {
        const a = o.pts[k];
        const b = o.pts[(k + 1) % o.pts.length];
        if (closestPointOnSegment(px, py, a.x, a.y, b.x, b.y).dist <= junctionDistPx) {
          return true;
        }
      }
    }
    return false;
  };

  return strokes.map((s, idx) => {
    if (s.deleted || s.closed || s.isDot || s.pts.length < 4) return s;
    const pStartX = s.pts[0];
    const pStartY = s.pts[1];
    const pEndX = s.pts[s.pts.length - 2];
    const pEndY = s.pts[s.pts.length - 1];
    const nextFreeStart = !touchesOther(idx, pStartX, pStartY);
    const nextFreeEnd = !touchesOther(idx, pEndX, pEndY);
    if (nextFreeStart === s.freeStart && nextFreeEnd === s.freeEnd) return s;
    return { ...s, freeStart: nextFreeStart, freeEnd: nextFreeEnd };
  });
}

export function getGlyphCenterline(
  glyph: GlyphEntry,
  img: HTMLImageElement | undefined,
  precomputed?: Map<string, PrecomputedGlyphCenterline>,
  strokeEdits?: StrokeEditsMap
): ExtractedCenterline | null {
  let healed = extractedCache.get(glyph.id);
  if (!healed) {
    const raw = getRawGlyphCenterline(glyph, img, precomputed);
    if (raw) {
      const { strokes, collapsedBridges } = healCenterlineJunctions(raw.strokes);
      healed = applyStrokeDirections({
        ...raw,
        strokes,
        prunedSpurs: raw.prunedSpurs + collapsedBridges,
      });
      extractedCache.set(glyph.id, healed);
    }
  }
  if (!healed) return null;
  const edit = strokeEdits?.[glyph.id];
  if (edit && edit.strokes.length > 0) {
    return buildExtractedFromStrokeEdit(healed, edit);
  }
  return healed;
}

export function buildCenterlineManifestMap(manifest: CenterlineManifest): Map<string, PrecomputedGlyphCenterline> {
  const map = new Map<string, PrecomputedGlyphCenterline>();
  for (const [id, data] of Object.entries(manifest.glyphs)) {
    map.set(id, data);
  }
  return map;
}

/**
 * Evaluates deterministic rule-based pen width and ink darkness along a stroke:
 * - Downstrokes slightly heavier & darker; upstrokes slightly lighter.
 * - Small ink pool at open stroke starts (pen touch-down) and sharp turns.
 * - Taper ONLY on free stroke ends (never joins, closed loops, dots, or very short strokes).
 * - More taper on exits (freeEnd) than starts (freeStart).
 * - 0% taperStrength guarantees strictly zero taper.
 * - Tapered tip width never drops below 40% of base stroke width.
 * NO random noise is applied.
 */
function evaluateStrokeRules(
  stroke: CenterlineStroke,
  baseRadius: number,
  pressureStrength: number,
  taperStrength = DEFAULT_TAPER_STRENGTH,
  taperLengthPct = DEFAULT_TAPER_LENGTH_PCT,
  legacyJointMode = false
): { radii: Float32Array; darkness: Float32Array } {
  const pts = stroke.points;
  const n = pts.length;
  const radii = new Float32Array(n);
  const darkness = new Float32Array(n);
  const P = clamp(pressureStrength, 0, 3);
  const T = clamp(taperStrength, 0, 1);
  const lenPct = clamp(taperLengthPct, 0.03, 0.4);

  if (n === 0) return { radii, darkness };

  const canTaper =
    T > 0.001 && !stroke.closed && !stroke.isDot && stroke.length >= MIN_TAPER_STROKE_LEN_PX;
  const applyExitTaper = canTaper && stroke.freeEnd;
  const applyStartTaper = canTaper && stroke.freeStart;

  if (P <= 0.001 && !applyExitTaper && !applyStartTaper) {
    radii.fill(baseRadius);
    darkness.fill(1.0);
    return { radii, darkness };
  }

  const closed = stroke.closed;
  const count =
    closed && n > 2 && Math.hypot(pts[0].x - pts[n - 1].x, pts[0].y - pts[n - 1].y) < 1.5
      ? n - 1
      : n;
  const avgStep = stroke.length / Math.max(1, count - 1);
  const tanSpan = Math.max(1, Math.round(3.5 / Math.max(0.8, avgStep)));
  const turnSpan = Math.max(2, Math.round(4.8 / Math.max(0.8, avgStep)));

  const rawTurn = new Float32Array(n);
  if (P > 0.001) {
    for (let i = 0; i < n; i++) {
      const iP = closed ? (i - turnSpan + count) % count : Math.max(0, i - turnSpan);
      const iN = closed ? (i + turnSpan) % count : Math.min(n - 1, i + turnSpan);
      if (iP === i || iN === i) continue;
      const vx1 = pts[i].x - pts[iP].x;
      const vy1 = pts[i].y - pts[iP].y;
      const vx2 = pts[iN].x - pts[i].x;
      const vy2 = pts[iN].y - pts[i].y;
      const l1 = Math.hypot(vx1, vy1);
      const l2 = Math.hypot(vx2, vy2);
      if (l1 < 0.8 || l2 < 0.8) continue;
      const cosA = clamp((vx1 * vx2 + vy1 * vy2) / (l1 * l2), -1, 1);
      const angle = Math.acos(cosA); // [0..PI]
      rawTurn[i] = smoothstep(0.42, 1.52, angle);
    }
  }

  // Gently soften turn pool profile across neighbors
  const turnPool = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const iP = closed ? (i - 1 + count) % count : Math.max(0, i - 1);
    const iN = closed ? (i + 1) % count : Math.min(n - 1, i + 1);
    turnPool[i] = rawTurn[iP] * 0.25 + rawTurn[i] * 0.5 + rawTurn[iN] * 0.25;
  }

  const startPoolLen = Math.min(8.5, Math.max(3.5, stroke.length * 0.24));

  // Smooth calm zone near junction endpoints so pressure & width never spike or pinch where strokes meet
  const junctionCalmLen = Math.min(16, Math.max(8, stroke.length * 0.28));

  // Taper lengths are a % of stroke length, capped in normalized source pixels
  const exitTaperLen = Math.min(MAX_TAPER_LENGTH_PX, stroke.length * lenPct);
  const startTaperLen = exitTaperLen * 0.6;

  // Hard floor: tip width NEVER drops below 40% of base stroke width
  const exitTipWidthRatio = Math.max(MIN_TAPER_TIP_RATIO, 1 - 0.6 * T);
  const startTipWidthRatio = Math.max(MIN_TAPER_TIP_RATIO, 1 - 0.24 * T); // ~40% of exit taper
  const exitTipDarkRatio = clamp(1 - 0.28 * T, 0.7, 1.0);
  const startTipDarkRatio = clamp(1 - 0.12 * T, 0.86, 1.0);

  for (let i = 0; i < n; i++) {
    const s = pts[i].s;
    let widthMult = 1.0;
    let darkMult = 1.0;

    // 0. Junction calm factor (1.0 away from junctions, eases smoothly to 0.0 at junction ends)
    let junctionCalm = 1.0;
    if (!legacyJointMode && !closed) {
      if (!stroke.freeStart && s < junctionCalmLen) {
        junctionCalm = Math.min(junctionCalm, smoothstep(0, junctionCalmLen, s));
      }
      if (!stroke.freeEnd && stroke.length - s < junctionCalmLen) {
        junctionCalm = Math.min(junctionCalm, smoothstep(0, junctionCalmLen, stroke.length - s));
      }
    }

    if (P > 0.001) {
      // 1. Downstroke / upstroke rule (+y is downward on canvas)
      const iP = closed ? (i - tanSpan + count) % count : Math.max(0, i - tanSpan);
      const iN = closed ? (i + tanSpan) % count : Math.min(n - 1, i + tanSpan);
      const tx = pts[iN].x - pts[iP].x;
      const ty = pts[iN].y - pts[iP].y;
      const tLen = Math.hypot(tx, ty) || 1;
      const downFactor = ty / tLen; // +1 straight down, -1 straight up

      const pressureDeltaW = P * (downFactor > 0 ? downFactor * 0.24 : downFactor * 0.14);
      const pressureDeltaD = P * (downFactor > 0 ? downFactor * 0.2 : downFactor * -0.1);
      widthMult = 1 + pressureDeltaW * junctionCalm;
      darkMult = 1 + pressureDeltaD * junctionCalm;

      // Pool strength scales linearly up to 100% and eases smoothly above 100% so pools stay organic
      const poolP = P <= 1 ? P : 1 + (P - 1) * 0.55;

      // 2. Small pool at open stroke start (touch-down) — never at junctions
      if (!closed && stroke.freeStart && s <= startPoolLen) {
        const startFactor = Math.exp(-s / (startPoolLen * 0.48));
        widthMult += poolP * 0.16 * startFactor;
        darkMult += poolP * 0.26 * startFactor;
      }

      // 3. Small pool at sharp turns / reversals (calmed to 0 at junctions)
      const tp = turnPool[i] * junctionCalm;
      if (tp > 0.01) {
        widthMult += poolP * 0.16 * tp;
        darkMult += poolP * 0.28 * tp;
      }
    }

    // 4a. Subtle taper on free stroke start (less than exit; never at junctions)
    let taperedHere = false;
    if (applyStartTaper && startTaperLen > 0.5 && s < startTaperLen) {
      const startT = clamp(1 - s / startTaperLen, 0, 1);
      const curve = startT * startT * (2 - startT);
      widthMult = widthMult * (1 - curve) + startTipWidthRatio * curve;
      darkMult = darkMult * (1 - curve * 0.75) + startTipDarkRatio * (curve * 0.75);
      taperedHere = true;
    }

    // 4b. Stronger taper on free stroke exit (never at junctions)
    if (applyExitTaper && exitTaperLen > 0.5) {
      const rem = stroke.length - s;
      if (rem < exitTaperLen) {
        const endT = clamp(1 - rem / exitTaperLen, 0, 1);
        const curve = endT * endT * (2 - endT);
        widthMult = widthMult * (1 - curve) + exitTipWidthRatio * curve;
        darkMult = darkMult * (1 - curve * 0.85) + exitTipDarkRatio * (curve * 0.85);
        taperedHere = true;
      }
    }

    const minAllowedRadius = taperedHere
      ? baseRadius * MIN_TAPER_TIP_RATIO
      : Math.max(0.45, baseRadius * 0.42);
    radii[i] = Math.max(minAllowedRadius, baseRadius * widthMult);
    darkness[i] = clamp(darkMult, 0.38, 1.72);
  }

  return { radii, darkness };
}

/**
 * Extends junction endpoints slightly into the parent stroke along the incoming
 * tangent so rounded T-joints and arches overlap solidly without notches.
 */
function buildJunctionExtendedStroke(
  pts: CenterlinePoint[],
  radii: Float32Array,
  darkness: Float32Array,
  freeStart: boolean,
  freeEnd: boolean,
  closed: boolean,
  baseRadius: number
): { pts: Pt[]; radii: Float32Array; darkness: Float32Array } {
  const n = pts.length;
  if (closed || n < 2 || (freeStart && freeEnd)) {
    return { pts, radii, darkness };
  }

  const extLen = Math.min(3.8, Math.max(1.8, baseRadius * 0.65));
  const outPts: Pt[] = [];
  const outR: number[] = [];
  const outD: number[] = [];

  // Helper: tangent pointing OUTWARD past endpoint using a stable ~6 px chord
  const outwardTangent = (fromStart: boolean): { dx: number; dy: number } => {
    const p0 = fromStart ? pts[0] : pts[n - 1];
    let pick = fromStart ? pts[1] : pts[n - 2];
    let accum = 0;
    if (fromStart) {
      for (let k = 1; k < n; k++) {
        accum += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
        pick = pts[k];
        if (accum >= 6.0) break;
      }
    } else {
      for (let k = n - 2; k >= 0; k--) {
        accum += Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y);
        pick = pts[k];
        if (accum >= 6.0) break;
      }
    }
    const dx = p0.x - pick.x;
    const dy = p0.y - pick.y;
    const len = Math.hypot(dx, dy) || 1;
    return { dx: dx / len, dy: dy / len };
  };

  if (!freeStart) {
    const t = outwardTangent(true);
    outPts.push({ x: pts[0].x + t.dx * extLen, y: pts[0].y + t.dy * extLen });
    outR.push(baseRadius);
    outD.push(1.0);
  }

  for (let i = 0; i < n; i++) {
    outPts.push(pts[i]);
    outR.push(radii[i]);
    outD.push(darkness[i]);
  }

  if (!freeEnd) {
    const t = outwardTangent(false);
    const last = pts[n - 1];
    outPts.push({ x: last.x + t.dx * extLen, y: last.y + t.dy * extLen });
    outR.push(baseRadius);
    outD.push(1.0);
  }

  return {
    pts: outPts,
    radii: Float32Array.from(outR),
    darkness: Float32Array.from(outD),
  };
}

/**
 * Rasterizes extracted centerline strokes into ONE unified alpha mask before
 * applying ink color (zero overlap darkening, zero junction seams).
 * Pass legacyJointMode=true strictly for the Before vs After diagnostic comparison.
 */
export function rasterizeCenterlineWithRules(
  extracted: ExtractedCenterline,
  targetWidthPx: number,
  smoothing: number,
  pressureStrength: number,
  reversedIndices?: number[],
  taperStrength = DEFAULT_TAPER_STRENGTH,
  taperLengthPct = DEFAULT_TAPER_LENGTH_PCT,
  legacyJointMode = false
): RasterizedCenterline {
  const { width: w, height: h } = extracted;
  const oriented = applyStrokeDirections(extracted, reversedIndices);
  const pixelCount = w * h;
  const minSd = new Float32Array(pixelCount);
  const darkMap = new Float32Array(pixelCount);
  minSd.fill(1e6);
  darkMap.fill(1.0);

  // Per-stroke union accumulation so overlapping strokes blend smoothly with ZERO additive darkening
  const darkSum = legacyJointMode ? null : new Float32Array(pixelCount);
  const weightSum = legacyJointMode ? null : new Float32Array(pixelCount);
  const strokeBestSd = legacyJointMode ? null : new Float32Array(pixelCount);
  const strokeBestDark = legacyJointMode ? null : new Float32Array(pixelCount);

  const baseRadius = Math.max(0.75, targetWidthPx * 0.5);
  const P = clamp(pressureStrength, 0, 3);

  for (let si = 0; si < oriented.strokes.length; si++) {
    const rawStroke = oriented.strokes[si];
    const stroke = smoothPixelKinks(rawStroke, smoothing);
    const basePts = stroke.points;
    if (basePts.length === 0) continue;

    if (stroke.isDot || basePts.length === 1) {
      const cx = basePts[0].x;
      const cy = basePts[0].y;
      const dotP = P <= 1 ? P : 1 + (P - 1) * 0.45;
      const r = Math.max(1.0, baseRadius * (stroke.dotScale || 1.1) * (1 + dotP * 0.08));
      const dotDark = 1 + dotP * 0.14;
      const pad = r + 2.0;
      const bx0 = Math.max(0, Math.floor(cx - pad));
      const bx1 = Math.min(w - 1, Math.ceil(cx + pad));
      const by0 = Math.max(0, Math.floor(cy - pad));
      const by1 = Math.min(h - 1, Math.ceil(cy + pad));
      for (let py = by0; py <= by1; py++) {
        const row = py * w;
        const dy = py - cy;
        for (let px = bx0; px <= bx1; px++) {
          const sd = Math.hypot(px - cx, dy) - r;
          const idx = row + px;
          if (sd < minSd[idx]) {
            minSd[idx] = sd;
            if (legacyJointMode) darkMap[idx] = dotDark;
          }
          if (!legacyJointMode && sd < 1.2 && darkSum && weightSum) {
            const wt = Math.max(0.05, 1 - Math.max(0, sd + 1.0) / 2.2);
            darkSum[idx] += dotDark * wt;
            weightSum[idx] += wt;
          }
        }
      }
      continue;
    }

    const rules = evaluateStrokeRules(
      stroke,
      baseRadius,
      P,
      taperStrength,
      taperLengthPct,
      legacyJointMode
    );

    const geom = legacyJointMode
      ? { pts: basePts, radii: rules.radii, darkness: rules.darkness }
      : buildJunctionExtendedStroke(
          basePts,
          rules.radii,
          rules.darkness,
          stroke.freeStart,
          stroke.freeEnd,
          stroke.closed,
          baseRadius
        );

    const pts = geom.pts;
    const radii = geom.radii;
    const darkness = geom.darkness;

    let minBx = w;
    let maxBx = -1;
    let minBy = h;
    let maxBy = -1;

    if (!legacyJointMode && strokeBestSd && strokeBestDark) {
      for (let i = 0; i < pts.length; i++) {
        const pad = radii[i] + 2.0;
        const x0 = Math.floor(pts[i].x - pad);
        const x1 = Math.ceil(pts[i].x + pad);
        const y0 = Math.floor(pts[i].y - pad);
        const y1 = Math.ceil(pts[i].y + pad);
        if (x0 < minBx) minBx = x0;
        if (x1 > maxBx) maxBx = x1;
        if (y0 < minBy) minBy = y0;
        if (y1 > maxBy) maxBy = y1;
      }
      minBx = Math.max(0, minBx);
      maxBx = Math.min(w - 1, maxBx);
      minBy = Math.max(0, minBy);
      maxBy = Math.min(h - 1, maxBy);
      for (let py = minBy; py <= maxBy; py++) {
        const row = py * w;
        for (let px = minBx; px <= maxBx; px++) {
          strokeBestSd[row + px] = 1e6;
        }
      }
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i].x;
      const y0 = pts[i].y;
      const r0 = radii[i];
      const d0 = darkness[i];
      const x1 = pts[i + 1].x;
      const y1 = pts[i + 1].y;
      const r1 = radii[i + 1];
      const d1 = darkness[i + 1];

      const maxR = Math.max(r0, r1) + 2.0;
      const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - maxR));
      const bx1 = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + maxR));
      const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - maxR));
      const by1 = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + maxR));

      const vx = x1 - x0;
      const vy = y1 - y0;
      const vv = vx * vx + vy * vy;

      for (let py = by0; py <= by1; py++) {
        const row = py * w;
        const dy0 = py - y0;
        for (let px = bx0; px <= bx1; px++) {
          const dx0 = px - x0;
          let t = vv > 1e-6 ? (dx0 * vx + dy0 * vy) / vv : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const dist = Math.hypot(px - (x0 + vx * t), py - (y0 + vy * t));
          const sd = dist - (r0 + (r1 - r0) * t);
          const idx = row + px;
          const segDark = d0 + (d1 - d0) * t;
          if (legacyJointMode) {
            if (sd < minSd[idx]) {
              minSd[idx] = sd;
              darkMap[idx] = segDark;
            } else if (sd < 0.25 && minSd[idx] < 0.25 && segDark > darkMap[idx]) {
              darkMap[idx] = Math.min(1.38, darkMap[idx] + (segDark - darkMap[idx]) * 0.45);
            }
          } else {
            if (sd < minSd[idx]) minSd[idx] = sd;
            if (strokeBestSd && strokeBestDark && sd < strokeBestSd[idx]) {
              strokeBestSd[idx] = sd;
              strokeBestDark[idx] = segDark;
            }
          }
        }
      }
    }

    if (!legacyJointMode && darkSum && weightSum && strokeBestSd && strokeBestDark) {
      for (let py = minBy; py <= maxBy; py++) {
        const row = py * w;
        for (let px = minBx; px <= maxBx; px++) {
          const idx = row + px;
          const sSd = strokeBestSd[idx];
          if (sSd >= 1.2) continue;
          const wt = Math.max(0.05, 1 - Math.max(0, sSd + 1.0) / 2.2);
          darkSum[idx] += strokeBestDark[idx] * wt;
          weightSum[idx] += wt;
        }
      }
    }
  }

  // Build ONE unified alpha mask first, and assign seamless non-additive ink darkness
  const alpha = new Float32Array(pixelCount);
  const aaWidth = 1.15;
  for (let i = 0; i < pixelCount; i++) {
    const sd = minSd[i];
    if (sd <= aaWidth * 0.5) {
      const t = 0.5 - sd / aaWidth;
      if (t > 0) {
        alpha[i] = t >= 1 ? 1 : t * t * (3 - 2 * t);
      }
    }
    if (!legacyJointMode && darkSum && weightSum && weightSum[i] > 0) {
      darkMap[i] = darkSum[i] / weightSum[i];
    }
  }
  return { alpha, darkness: darkMap };
}

/** Backwards-friendly helper returning just the alpha mask. */
export function rasterizeCenterlineAlpha(
  extracted: ExtractedCenterline,
  targetWidthPx: number,
  smoothing = DEFAULT_CENTERLINE_SMOOTHING,
  pressureStrength = DEFAULT_CENTERLINE_PRESSURE,
  reversedIndices?: number[],
  taperStrength = DEFAULT_TAPER_STRENGTH,
  taperLengthPct = DEFAULT_TAPER_LENGTH_PCT
): Float32Array {
  return rasterizeCenterlineWithRules(
    extracted,
    targetWidthPx,
    smoothing,
    pressureStrength,
    reversedIndices,
    taperStrength,
    taperLengthPct
  ).alpha;
}

/**
 * Renders the rasterized alpha + rule-based darkness map into a canvas in the
 * chosen ink color (no random noise).
 * - darkMult > 1 (downstrokes, start pools, sharp turns): deeper RGB + solid alpha.
 * - darkMult < 1 (upstrokes, open-end lifts): slightly lighter RGB + softer alpha.
 */
export function renderAlphaWithRuleInk(
  alpha: Float32Array,
  darkness: Float32Array | null,
  w: number,
  h: number,
  inkColor: string
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  const rgb = parseHexRgb(inkColor);
  const imgData = ctx.createImageData(w, h);
  const data = imgData.data;

  // Blend toward warm paper highlight tint on light upstrokes/tapers so lightness reads clearly
  const paperR = 247;
  const paperG = 244;
  const paperB = 236;

  for (let i = 0; i < w * h; i++) {
    const a = alpha[i];
    if (a <= 0.002) continue;

    const dm = darkness ? darkness[i] : 1.0;
    let r = rgb.r;
    let g = rgb.g;
    let b = rgb.b;
    let alphaMult = 1.0;

    if (dm >= 1.0) {
      // Darker / richer ink for downstrokes and pools
      const rich = clamp((dm - 1.0) * 1.15, 0, 0.55);
      r = rgb.r * (1 - rich);
      g = rgb.g * (1 - rich);
      b = rgb.b * (1 - rich);
      alphaMult = Math.min(1.0, 1 + (dm - 1.0) * 0.2);
    } else {
      // Lighter / thinner ink for upstrokes and lifted exit tapers (stays crisp, never smudged)
      const lift = clamp((1.0 - dm) * 0.52, 0, 0.26);
      r = rgb.r + (paperR - rgb.r) * lift;
      g = rgb.g + (paperG - rgb.g) * lift;
      b = rgb.b + (paperB - rgb.b) * lift;
      alphaMult = clamp(1 - (1.0 - dm) * 0.48, 0.72, 1.0);
    }

    const px = i * 4;
    data[px] = Math.max(0, Math.min(255, Math.round(r)));
    data[px + 1] = Math.max(0, Math.min(255, Math.round(g)));
    data[px + 2] = Math.max(0, Math.min(255, Math.round(b)));
    data[px + 3] = Math.max(0, Math.min(255, Math.round(a * alphaMult * 255)));
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function buildInkProfileFromAlpha(
  alpha: Float32Array,
  w: number,
  h: number,
  baselineY: number,
  sheetScaleFactor: number
): GlyphInkProfile {
  const left = new Float32Array(PROFILE_ROWS);
  const right = new Float32Array(PROFILE_ROWS);
  left.fill(Infinity);
  right.fill(-Infinity);

  let minInkX = Infinity;
  let maxInkX = -Infinity;
  let hasInk = false;

  for (let py = 0; py < h; py++) {
    const ny = (py - baselineY) * sheetScaleFactor;
    const bin = Math.floor((ny - PROFILE_MIN_Y) / PROFILE_BIN_PX);
    const inRange = bin >= 0 && bin < PROFILE_ROWS;
    const row = py * w;
    for (let px = 0; px < w; px++) {
      if (alpha[row + px] < 0.22) continue;
      const nx = px * sheetScaleFactor;
      hasInk = true;
      if (nx < minInkX) minInkX = nx;
      if (nx > maxInkX) maxInkX = nx;
      if (inRange) {
        if (nx < left[bin]) left[bin] = nx;
        if (nx > right[bin]) right[bin] = nx;
      }
    }
  }

  if (!hasInk) {
    minInkX = 0;
    maxInkX = Math.max(8, w * sheetScaleFactor * 0.5);
  }

  return {
    binPx: PROFILE_BIN_PX,
    minY: PROFILE_MIN_Y,
    rows: PROFILE_ROWS,
    left,
    right,
    minInkX,
    maxInkX,
    hasInk,
  };
}

/**
 * Returns the cached row-by-row horizontal ink profile for a glyph in normalized
 * sheet-1 pixels, aligned to its effective baselineY.
 */
export function getGlyphInkProfile(
  glyph: GlyphEntry,
  img: HTMLImageElement | undefined,
  effectiveBaselineY: number,
  sheetScaleFactor: number,
  targetWidthPx: number,
  smoothing: number,
  pressureStrength: number,
  precomputed?: Map<string, PrecomputedGlyphCenterline>,
  useOriginal = false,
  reversedStrokes?: ReversedStrokesMap,
  taperStrength = DEFAULT_TAPER_STRENGTH,
  taperLengthPct = DEFAULT_TAPER_LENGTH_PCT,
  strokeEdits?: StrokeEditsMap
): GlyphInkProfile {
  const wRounded = Math.round(clamp(targetWidthPx, 2.0, 16.0) * 10) / 10;
  const sPct = Math.round(clamp(smoothing, 0, 1) * 100);
  const pPct = Math.round(clamp(pressureStrength, 0, 3) * 100);
  const tsPct = Math.round(clamp(taperStrength, 0, 1) * 100);
  const tlPct = Math.round(clamp(taperLengthPct, 0.03, 0.4) * 100);
  const edit = strokeEdits?.[glyph.id];
  const editHash = hashStrokeEdit(edit);
  const revArr = editHash ? undefined : reversedStrokes?.[glyph.id];
  const revKey = revArr && revArr.length > 0 ? [...revArr].sort((a, b) => a - b).join(',') : '';
  const baseKey = Math.round(effectiveBaselineY * 2);
  const modeKey = useOriginal
    ? 'orig'
    : `cl|${wRounded.toFixed(1)}|s${sPct}|p${pPct}|ts${tsPct}|tl${tlPct}|r${revKey}|e${editHash}`;
  const key = `${glyph.id}|b${baseKey}|${modeKey}`;
  const cached = inkProfileCache.get(key);
  if (cached) return cached;

  let profile: GlyphInkProfile;
  if (useOriginal && img && img.complete && img.naturalWidth > 0) {
    const mask = getNormalizedMask(glyph, img);
    profile = buildInkProfileFromAlpha(
      mask.alpha,
      mask.width,
      mask.height,
      effectiveBaselineY,
      sheetScaleFactor
    );
  } else {
    const extracted = getGlyphCenterline(glyph, img, precomputed, strokeEdits);
    if (!extracted) {
      const fallbackMax = Math.max(8, glyph.inkWidth * sheetScaleFactor);
      const left = new Float32Array(PROFILE_ROWS);
      const right = new Float32Array(PROFILE_ROWS);
      left.fill(Infinity);
      right.fill(-Infinity);
      profile = {
        binPx: PROFILE_BIN_PX,
        minY: PROFILE_MIN_Y,
        rows: PROFILE_ROWS,
        left,
        right,
        minInkX: 0,
        maxInkX: fallbackMax,
        hasInk: false,
      };
    } else {
      const { alpha } = rasterizeCenterlineWithRules(
        extracted,
        wRounded,
        sPct / 100,
        pPct / 100,
        revArr,
        tsPct / 100,
        tlPct / 100
      );
      profile = buildInkProfileFromAlpha(
        alpha,
        extracted.width,
        extracted.height,
        effectiveBaselineY,
        sheetScaleFactor
      );
    }
  }

  if (inkProfileCache.size >= MAX_RENDERED_CACHE) {
    inkProfileCache.clear();
  }
  inkProfileCache.set(key, profile);
  return profile;
}

/**
 * Extra minimum gap (in "o"-width units) for letter pairs that can visually
 * merge into a single different letter when placed too close together.
 */
const ANTI_MERGE_PAIR_GAP_O_RATIO: Record<string, number> = {
  // Primary confusable pairs
  rn: 0.16, // can read as "m"
  cl: 0.15, // can read as "d"
  vv: 0.16, // can read as "w"
  VV: 0.14,
  // Secondary confusable pairs
  nn: 0.08,
  ri: 0.09,
  rl: 0.09,
  ci: 0.09,
  cj: 0.09,
  lo: 0.08,
  ii: 0.07,
  il: 0.07,
  li: 0.07,
  ll: 0.07,
  uu: 0.08,
  wv: 0.09,
  vw: 0.09,
  rm: 0.08,
  nm: 0.08,
  mn: 0.08,
};

export function getAntiMergeExtraGapNorm(
  charA: string,
  charB: string,
  meanOWidthNorm: number
): number {
  const ratio = ANTI_MERGE_PAIR_GAP_O_RATIO[charA + charB] ?? 0;
  return ratio * meanOWidthNorm;
}

/**
 * Computes the horizontal drawX step (in normalized sheet-1 px) from glyph A to
 * glyph B so the closest horizontal ink distance across shared Y rows equals
 * desiredGapNorm. Dilates rows by ±1 bin so diagonal neighbors cannot kiss,
 * enforces higher minimum gaps for confusable pairs (rn, cl, vv, etc.), and
 * limits tucking under t, f, and T crossbars.
 */
export function computePairInkAdvanceNorm(
  charA: string,
  profileA: GlyphInkProfile,
  charB: string,
  profileB: GlyphInkProfile,
  desiredGapNorm: number,
  meanOWidthNorm: number,
  minGapNorm = 3.5
): number {
  let maxNeeded = -Infinity;
  let sharedRows = 0;

  for (let b = 0; b < profileB.rows; b++) {
    const bLeft = profileB.left[b];
    if (!Number.isFinite(bLeft)) continue;

    // Dilate A's right edge across ±1 row bin (2 px) to guard close diagonal curves
    let aRight = -Infinity;
    const bStart = Math.max(0, b - 1);
    const bEnd = Math.min(profileA.rows - 1, b + 1);
    for (let k = bStart; k <= bEnd; k++) {
      const r = profileA.right[k];
      if (Number.isFinite(r) && r > aRight) aRight = r;
    }
    if (!Number.isFinite(aRight)) continue;

    sharedRows++;
    const diff = aRight - bLeft;
    if (diff > maxNeeded) maxNeeded = diff;
  }

  // Fallback when glyphs share no vertical ink bands (e.g. apostrophe next to comma)
  if (sharedRows === 0 || !Number.isFinite(maxNeeded)) {
    maxNeeded = profileA.maxInkX - profileB.minInkX;
  }

  const extraAntiMerge = getAntiMergeExtraGapNorm(charA, charB, meanOWidthNorm);
  const effectiveMinGap = minGapNorm + extraAntiMerge;
  const effectiveGap =
    extraAntiMerge > 0
      ? Math.max(effectiveMinGap, desiredGapNorm + extraAntiMerge * 0.65)
      : Math.max(effectiveMinGap, desiredGapNorm);

  let delta = maxNeeded + effectiveGap;

  // Limit tucking under t, f, and T crossbars on the right side
  if (charA === 'T' || charA === 't' || charA === 'f') {
    const maxTuck = charA === 'T' ? meanOWidthNorm * 0.18 : meanOWidthNorm * 0.12;
    const minDeltaForTuck = profileA.maxInkX - maxTuck - profileB.minInkX;
    if (delta < minDeltaForTuck) delta = minDeltaForTuck;
  }

  // Symmetrically limit tucking beneath the left arm of capital T
  if (charB === 'T') {
    const maxTuck = meanOWidthNorm * 0.18;
    const minDeltaForTuck = profileA.maxInkX - (profileB.minInkX + maxTuck);
    if (delta < minDeltaForTuck) delta = minDeltaForTuck;
  }

  return delta;
}

export function getCenterlineGlyphCanvas(
  glyph: GlyphEntry,
  img: HTMLImageElement | undefined,
  targetWidthPx: number,
  smoothing: number,
  pressureStrength: number,
  inkColor: string,
  precomputed?: Map<string, PrecomputedGlyphCenterline>,
  useOriginal = false,
  reversedStrokes?: ReversedStrokesMap,
  taperStrength = DEFAULT_TAPER_STRENGTH,
  taperLengthPct = DEFAULT_TAPER_LENGTH_PCT,
  legacyJointMode = false,
  strokeEdits?: StrokeEditsMap
): HTMLCanvasElement {
  const wRounded = Math.round(clamp(targetWidthPx, 2.0, 16.0) * 10) / 10;
  const sPct = Math.round(clamp(smoothing, 0, 1) * 100);
  const pPct = Math.round(clamp(pressureStrength, 0, 3) * 100);
  const tsPct = Math.round(clamp(taperStrength, 0, 1) * 100);
  const tlPct = Math.round(clamp(taperLengthPct, 0.03, 0.4) * 100);
  const edit = legacyJointMode ? undefined : strokeEdits?.[glyph.id];
  const editHash = hashStrokeEdit(edit);
  const revArr = editHash ? undefined : reversedStrokes?.[glyph.id];
  const revKey = revArr && revArr.length > 0 ? [...revArr].sort((a, b) => a - b).join(',') : '';
  const modeKey = useOriginal
    ? 'orig'
    : `cl|${wRounded.toFixed(1)}|s${sPct}|p${pPct}|ts${tsPct}|tl${tlPct}|r${revKey}|j${legacyJointMode ? '0' : '1'}|e${editHash}`;
  const key = `${glyph.id}|${modeKey}|${inkColor.toLowerCase()}`;
  const cached = renderedCanvasCache.get(key);
  if (cached) return cached;

  let canvas: HTMLCanvasElement;
  if (useOriginal && img && img.complete && img.naturalWidth > 0) {
    const mask = getNormalizedMask(glyph, img);
    canvas = renderAlphaWithRuleInk(mask.alpha, null, mask.width, mask.height, inkColor);
  } else {
    const extracted = legacyJointMode
      ? getRawGlyphCenterline(glyph, img, precomputed)
      : getGlyphCenterline(glyph, img, precomputed, strokeEdits);
    if (!extracted) {
      const empty = document.createElement('canvas');
      empty.width = glyph.width;
      empty.height = glyph.height;
      return empty;
    }
    const { alpha, darkness } = rasterizeCenterlineWithRules(
      extracted,
      wRounded,
      sPct / 100,
      pPct / 100,
      revArr,
      tsPct / 100,
      tlPct / 100,
      legacyJointMode
    );
    canvas = renderAlphaWithRuleInk(alpha, darkness, extracted.width, extracted.height, inkColor);
  }

  if (renderedCanvasCache.size >= MAX_RENDERED_CACHE) {
    renderedCanvasCache.forEach((c) => {
      c.width = 0;
      c.height = 0;
    });
    renderedCanvasCache.clear();
  }
  renderedCanvasCache.set(key, canvas);
  return canvas;
}

export function auditGlyphTopology(
  extracted: ExtractedCenterline,
  redrawAlpha: Float32Array
): GlyphTopologyAudit {
  const redrawTopo = countTopology(redrawAlpha, extracted.width, extracted.height, 0.45, 4, 20);
  const reasons: string[] = [];
  if (extracted.origParts !== redrawTopo.parts) {
    reasons.push(`parts ${extracted.origParts}→${redrawTopo.parts}`);
  }
  if (extracted.origHoles !== redrawTopo.holes) {
    reasons.push(`holes ${extracted.origHoles}→${redrawTopo.holes}`);
  }
  return {
    origParts: extracted.origParts,
    origHoles: extracted.origHoles,
    redrawParts: redrawTopo.parts,
    redrawHoles: redrawTopo.holes,
    flagged: reasons.length > 0,
    reasons,
  };
}
