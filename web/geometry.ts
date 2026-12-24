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
