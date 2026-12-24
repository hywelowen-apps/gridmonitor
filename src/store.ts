import { DAY, estimateCarbon, type Point, SOURCES } from "./model.ts";

const METERED = ["wind", "gas", "hydro", "biomass", "nuclear", "imports", "coal", "storage", "other"];
const HH_COLUMNS = [...METERED, "embedded_wind", "solar_pv", "solar_neso", "price", "carbon"];

/**
 * One statement upserts a whole JSON array, which keeps well inside D1's
 * per-invocation query limit. COALESCE means a source that failed or has no
 * value yet never erases data we already hold.
 */
const upsert = (table: string, columns: string[]) => `
INSERT INTO ${table} (ts, ${columns.join(", ")})
SELECT value->>'ts', ${columns.map((c) => `value->>'${c}'`).join(", ")} FROM json_each(?1) WHERE true
ON CONFLICT (ts) DO UPDATE SET ${columns.map((c) => `${c} = COALESCE(excluded.${c}, ${table}.${c})`).join(", ")}`;

export const UPSERT_LIVE = upsert("live", [...METERED, "frequency", "links"]);
export const UPSERT_HH = upsert("hh", HH_COLUMNS);

/** ?1 = unix time; recomputes every UTC day from the one containing it. */
export const ROLLUP_DAILY = `
INSERT OR REPLACE INTO daily (ts, n, wind, gas, hydro, solar, biomass, nuclear, imports, coal, storage, other, price, carbon)
SELECT ts / ${DAY} * ${DAY}, COUNT(*), AVG(wind + COALESCE(embedded_wind, 0)), AVG(gas), AVG(hydro),
       AVG(COALESCE(solar_pv, solar_neso)), AVG(biomass), AVG(nuclear), AVG(imports), AVG(coal), AVG(storage), AVG(other), AVG(price), AVG(carbon)
FROM hh WHERE ts >= ?1 / ${DAY} * ${DAY} AND wind IS NOT NULL
GROUP BY ts / ${DAY}`;

export interface StoredRow {
  ts: number;
  wind: number; gas: number; hydro: number; biomass: number; nuclear: number; imports: number;
  coal: number | null; storage: number | null; other: number;
  embedded_wind: number | null; solar_pv: number | null; solar_neso: number | null;
  price: number | null; carbon: number | null;
}

/** Estimates arrive later than metered data, so carry the last one forward this long. */
const HOLD = 2 * 3600;

/** Adds the embedded wind and solar estimates to metered rows (which must be in time order). */
export function toPoints(rows: StoredRow[]): Point[] {
  let solar: { ts: number; v: number } | null = null;
  let embedded: { ts: number; v: number } | null = null;
  return rows.map((r) => {
    if (r.solar_pv !== null) solar = { ts: r.ts, v: r.solar_pv };
    if (r.embedded_wind !== null) embedded = { ts: r.ts, v: r.embedded_wind };
    const heldSolar = solar && r.ts - solar.ts <= HOLD ? solar.v : r.solar_neso;
    const heldWind = embedded && r.ts - embedded.ts <= HOLD ? embedded.v : 0;
    return {
      ts: r.ts, wind: r.wind + heldWind, gas: r.gas, hydro: r.hydro, solar: heldSolar, biomass: r.biomass,
      nuclear: r.nuclear, imports: r.imports, coal: r.coal, storage: r.storage, other: r.other, price: r.price, carbon: r.carbon,
    };
  });
}

// ---- Other European countries -------------------------------------------------

const EU_COLUMNS = [...SOURCES, "price"];
const list = EU_COLUMNS.join(", ");
const EU_STORED = [...EU_COLUMNS, "trade"];
/** Measured flows where they have arrived, otherwise scheduled trade. */
export const NET_IMPORTS = "COALESCE(imports, trade)";

/** ?1 = rows as JSON, ?2 = country. Unchanged rows are skipped, as D1 limits daily writes. */
export const UPSERT_EU = `
INSERT INTO eu (country, ts, ${EU_STORED.join(", ")})
SELECT ?2, value->>'ts', ${EU_STORED.map((c) => `value->>'${c}'`).join(", ")} FROM json_each(?1) WHERE true
ON CONFLICT (country, ts) DO UPDATE SET ${EU_STORED.map((c) => `${c} = COALESCE(excluded.${c}, eu.${c})`).join(", ")}
WHERE ${EU_STORED.map((c) => `COALESCE(excluded.${c}, eu.${c}) IS NOT eu.${c}`).join(" OR ")}`;

/** ?1 = country, ?2 = unix time, ?3 = data spacing; recomputes every UTC day from the one containing it. */
export const ROLLUP_EU = `
INSERT OR REPLACE INTO eu_daily (country, ts, hours, ${list})
SELECT country, ts / ${DAY} * ${DAY}, COUNT(*) * ?3 / 3600.0, ${EU_COLUMNS.map((c) => `AVG(${c === "imports" ? NET_IMPORTS : c})`).join(", ")}
FROM eu WHERE country = ?1 AND ts >= ?2 / ${DAY} * ${DAY} AND other IS NOT NULL
GROUP BY ts / ${DAY}`;

export const UPSERT_EU_DAILY = `
INSERT OR REPLACE INTO eu_daily (country, ts, hours, ${list})
SELECT value->>'country', value->>'ts', value->>'hours', ${EU_COLUMNS.map((c) => `value->>'${c}'`).join(", ")} FROM json_each(?1)`;

/** ?1 = country, ?2 = spacing, ?3 = links as JSON and ?4 = their time, or NULL to keep the last ones. */
export const UPSERT_EU_STATUS = `
INSERT INTO eu_status (country, step, links, links_at) VALUES (?1, ?2, COALESCE(?3, '{}'), ?4)
ON CONFLICT (country) DO UPDATE SET step = excluded.step, links = COALESCE(?3, links), links_at = COALESCE(?4, links_at)`;

export type EuStoredRow = Omit<Point, "carbon">;

export const toEuPoints = (rows: EuStoredRow[]): Point[] =>
  rows.map((r) => {
    const p: Point = { ...r, carbon: null };
    return { ...p, carbon: estimateCarbon(p) };
  });

/** Merges partial rows for the same period; later rows win. */
export function mergeByTime<T extends { ts: number }>(rows: T[]): T[] {
  const out = new Map<number, T>();
  for (const r of rows) out.set(r.ts, { ...out.get(r.ts), ...r });
  return [...out.values()].sort((a, b) => a.ts - b.ts);
}
