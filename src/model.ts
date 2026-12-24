/** Shared by the Worker, the backfill script and the browser. */
export const SOURCES = ["wind", "gas", "hydro", "solar", "biomass", "nuclear", "imports", "other"] as const;
export type Source = (typeof SOURCES)[number];

export type Point = Record<Source, number | null> & {
  ts: number;
  price: number | null;
  carbon: number | null;
};

export type Range = "day" | "week" | "year";

export interface History {
  range: Range;
  /** Expected spacing between points, in seconds. */
  step: number;
  points: Point[];
}

export interface Live {
  point: Point | null;
  frequency: number | null;
  links: Record<string, number>;
  price: { ts: number; value: number } | null;
  carbon: { ts: number; value: number } | null;
}

export const HALF_HOUR = 1800;
export const DAY = 86400;

export const total = (p: Point): number => SOURCES.reduce((sum, s) => sum + (p[s] ?? 0), 0);
