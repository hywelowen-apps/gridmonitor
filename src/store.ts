import { DAY, type Point } from "./model.ts";

const METERED = ["wind", "gas", "hydro", "biomass", "nuclear", "imports", "other"];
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
INSERT OR REPLACE INTO daily (ts, n, wind, gas, hydro, solar, biomass, nuclear, imports, other, price, carbon)
SELECT ts / ${DAY} * ${DAY}, COUNT(*), AVG(wind + COALESCE(embedded_wind, 0)), AVG(gas), AVG(hydro),
       AVG(COALESCE(solar_pv, solar_neso)), AVG(biomass), AVG(nuclear), AVG(imports), AVG(other), AVG(price), AVG(carbon)
FROM hh WHERE ts >= ?1 / ${DAY} * ${DAY} AND wind IS NOT NULL
GROUP BY ts / ${DAY}`;

export interface StoredRow {
  ts: number;
  wind: number; gas: number; hydro: number; biomass: number; nuclear: number; imports: number; other: number;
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
      nuclear: r.nuclear, imports: r.imports, other: r.other, price: r.price, carbon: r.carbon,
    };
  });
}
