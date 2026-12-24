import { type Point, SOURCES, type Source } from "../src/model.ts";

type Band = [from: number, to: number];
export interface Stack { up: Record<Source, Band[]>; down: Record<Source, Band[]>; min: number; max: number }

/** Positive values stack up from zero; negative ones (exports, charging) stack down. */
export function stack(points: Point[]): Stack {
  const empty = () => Object.fromEntries(SOURCES.map((s) => [s, [] as Band[]])) as Record<Source, Band[]>;
  const out: Stack = { up: empty(), down: empty(), min: 0, max: 0 };
  for (const p of points) {
    let hi = 0;
    let lo = 0;
    for (const s of SOURCES) {
      const v = p[s] ?? 0;
      out.up[s].push([hi, (hi += Math.max(v, 0))]);
      out.down[s].push([lo, (lo += Math.min(v, 0))]);
    }
    out.max = Math.max(out.max, hi);
    out.min = Math.min(out.min, lo);
  }
  return out;
}

/** Splits indices wherever data is missing, so gaps are not drawn as if measured. */
export function segments(ts: number[], step: number): number[][] {
  const out: number[][] = [];
  ts.forEach((t, i) => {
    if (i === 0 || t - ts[i - 1]! > step * 2.5) out.push([]);
    out.at(-1)!.push(i);
  });
  return out;
}

export function niceTicks(min: number, max: number, count = 5): number[] {
  const raw = (max - min || 1) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let k = Math.floor(min / step); k * step < max + step * 0.999; k++) ticks.push(k * step);
  return ticks;
}

export type XY = [x: number, y: number];

/**
 * A line from one point towards another, `inset` short of each, and the angled strokes that show its
 * direction: they meet inside the line at its middle, so only the parts beyond its edges stand out.
 */
export function arrow(from: XY, to: XY, width: number, inset: number, scale = 1): { line: string; barbs: string } {
  const [x0, y0] = from;
  const length = Math.hypot(to[0] - x0, to[1] - y0) || 1;
  const ux = (to[0] - x0) / length, uy = (to[1] - y0) / length;
  const gap = Math.min(inset, length * 0.22);
  const wing = width / 2 + 5 * scale;
  const reach = Math.min(wing * 0.55, length * 0.25); // half the depth of the angle
  // Along the arrow, then to its right.
  const at = (a: number, b: number) => `${(x0 + ux * a - uy * b).toFixed(2)} ${(y0 + uy * a + ux * b).toFixed(2)}`;
  const mid = length / 2;
  return {
    line: `M${at(gap, 0)}L${at(length - gap, 0)}`,
    barbs: `M${[at(mid - reach, -wing), at(mid + reach, 0), at(mid - reach, wing)].join("L")}`,
  };
}

/** The visible part of the map: its top left corner and width, in map units. */
export interface View { x: number; y: number; across: number }
/** `widest` is the width when zoomed right out, which also sets the shape of the visible area. */
export interface Extent { width: number; height: number; widest: number }
const MAX_ZOOM = 8;

/** Keeps a view inside the map. */
export function clampView({ x, y, across }: View, { width, height, widest }: Extent): View {
  const w = Math.min(Math.max(across, widest / MAX_ZOOM), widest);
  const h = (w * height) / widest;
  return { x: Math.min(Math.max(x, 0), width - w), y: Math.min(Math.max(y, 0), height - h), across: w };
}

/** Magnifies by `factor`, keeping the map point `at` where it is on screen. */
export function zoomView(v: View, factor: number, at: XY, extent: Extent): View {
  const { across } = clampView({ ...v, across: v.across / factor }, extent);
  const k = across / v.across;
  return clampView({ x: at[0] - (at[0] - v.x) * k, y: at[1] - (at[1] - v.y) * k, across }, extent);
}

/** A box given by its centre and size. */
export interface Box { x: number; y: number; w: number; h: number }
const overlaps = (a: Box, b: Box) => Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;

/**
 * Finds a clear spot for a label of size w by h on or beside a line, trying each position along it
 * in turn. If everything is taken, returns the least crowded spot when `must`, otherwise null.
 */
export function placeLabel(from: XY, to: XY, w: number, h: number, thickness: number, along: number[], taken: Box[], must: boolean): Box | null {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length, ny = dx / length;
  const aside = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + thickness / 2;
  let best: Box | null = null, fewest = Infinity;
  for (const side of [0, aside, -aside, aside * 1.6, -aside * 1.6]) {
    for (const t of along) {
      const box = { x: from[0] + dx * t + nx * side, y: from[1] + dy * t + ny * side, w, h };
      const hits = taken.filter((b) => overlaps(box, b)).length;
      if (!hits) return box;
      if (hits < fewest) { best = box; fewest = hits; }
    }
  }
  return must ? best : null;
}

/** Path for a slice of a ring. Angles are fractions of a turn, clockwise from the top. */
export function arc(r0: number, r1: number, from: number, to: number): string {
  const at = (r: number, turn: number) => {
    const a = (turn - 0.25) * 2 * Math.PI;
    return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
  };
  // A full circle has no distinct start and end, so draw it as two halves.
  if (to - from > 0.9999) return arc(r0, r1, from, from + 0.5) + arc(r0, r1, from + 0.5, from + 0.9999);
  const big = to - from > 0.5 ? 1 : 0;
  return `M${at(r1, from)}A${r1} ${r1} 0 ${big} 1 ${at(r1, to)}L${at(r0, to)}A${r0} ${r0} 0 ${big} 0 ${at(r0, from)}Z`;
}
