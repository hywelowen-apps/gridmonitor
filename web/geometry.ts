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

/** Outline of an arrow between two points, stopping `inset` short of each. Null if there is no room. */
export function arrow([x0, y0]: [number, number], [x1, y1]: [number, number], width: number, inset: number): string | null {
  const length = Math.hypot(x1 - x0, y1 - y0);
  const ux = (x1 - x0) / length, uy = (y1 - y0) / length;
  const gap = Math.min(inset, length * 0.22);
  const half = width / 2, wing = half + 3.5;
  const head = Math.min(wing * 1.7, (length - 2 * gap) * 0.6);
  if (!(head > 0)) return null;
  // Along the arrow, then to its right.
  const at = (a: number, b: number) => `${(x0 + ux * a - uy * b).toFixed(1)} ${(y0 + uy * a + ux * b).toFixed(1)}`;
  const tip = length - gap, neck = tip - head;
  return `M${[at(gap, -half), at(neck, -half), at(neck, -wing), at(tip, 0), at(neck, wing), at(neck, half), at(gap, half)].join("L")}Z`;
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
