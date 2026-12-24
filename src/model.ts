/** Shared by the Worker, the backfill script and the browser. */
export const SOURCES = [
  "wind", "gas", "hydro", "solar", "biomass", "nuclear", "imports", "coal", "storage", "other",
] as const;
export type Source = (typeof SOURCES)[number];

/** Power in MW. A null source is one the country does not have or does not report. */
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
  /** Cross-border flows in MW by link or neighbour (positive = import). */
  links: Record<string, number>;
  /** When the flows were measured, if not at the same time as `point`. */
  linksAt?: number | null;
  price: { ts: number; value: number } | null;
  carbon: { ts: number; value: number } | null;
}

export const HALF_HOUR = 1800;
export const DAY = 86400;

export const total = (p: Point): number => SOURCES.reduce((sum, s) => sum + (p[s] ?? 0), 0);

// ---- Energy mix --------------------------------------------------------------

export const RENEWABLE = ["wind", "hydro", "solar", "biomass"] as const satisfies Source[];
export const FOSSIL = ["coal", "gas"] as const satisfies Source[];
/** What a country generates itself, in the order the pie is drawn. Excludes imports and storage. */
export const GENERATION = [...RENEWABLE, "nuclear", "other", ...FOSSIL] as const satisfies Source[];

export interface Mix { generation: number; renewable: number; nuclear: number; lowCarbon: number; fossil: number; other: number }

/** MW by class. Small negative readings (a station's own use) count as zero. */
export function mixOf(p: Point): Mix {
  const sum = (list: readonly Source[]) => list.reduce((n, s) => n + Math.max(p[s] ?? 0, 0), 0);
  const renewable = sum(RENEWABLE), nuclear = sum(["nuclear"]);
  return {
    generation: sum(GENERATION), renewable, nuclear, lowCarbon: renewable + nuclear, fossil: sum(FOSSIL), other: sum(["other"]),
  };
}

/** Mean of each field over the points that have it. */
export function average(points: Point[]): Point | null {
  if (!points.length) return null;
  const mean = (key: Source | "price" | "carbon") => {
    const v = points.map((p) => p[key]).filter((x) => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const sources = Object.fromEntries(SOURCES.map((s) => [s, mean(s)])) as Record<Source, number | null>;
  return { ts: points[0]!.ts, ...sources, price: mean("price"), carbon: mean("carbon") };
}

/** gCO2/kWh at the point of generation: the factors used by GB's Carbon Intensity API. */
const CARBON: Partial<Record<Source, number>> = { coal: 937, gas: 394, biomass: 120, other: 300 };

/** Estimated carbon intensity of a country's own generation. */
export function estimateCarbon(p: Point): number | null {
  const { generation } = mixOf(p);
  if (!generation) return null;
  return GENERATION.reduce((sum, s) => sum + Math.max(p[s] ?? 0, 0) * (CARBON[s] ?? 0), 0) / generation;
}
