/**
 * Loads the past year of GB half-hourly data (and the last day of 5-minute data) into D1.
 *   npm run backfill          local database
 *   npm run backfill:remote   deployed database
 * Safe to re-run: rows are upserted.
 */
import { DAY } from "../src/model.ts";
import {
  fetchCarbon, fetchFuel, fetchNeso, fetchPrice, fetchSolar, type HalfHourRow, NESO_RECENT,
} from "../src/sources.ts";
import { mergeByTime, ROLLUP_DAILY, UPSERT_HH, UPSERT_LIVE } from "../src/store.ts";
import { inline, load, pool, target } from "./d1.ts";

const now = Math.floor(Date.now() / 1000);
const start = Math.floor(now / DAY) * DAY - 366 * DAY;

const chunks = (days: number) => {
  const out: [number, number][] = [];
  for (let t = start; t < now; t += days * DAY) out.push([t, Math.min(t + days * DAY, now)]);
  return out;
};

/** NESO publishes one historic file per year; find the ids rather than hard-coding them. */
async function nesoHistory(): Promise<HalfHourRow[]> {
  const res = await fetch("https://api.neso.energy/api/3/action/package_show?id=historic-demand-data");
  if (!res.ok) throw new Error(`NESO catalogue: ${res.status}`);
  const { result } = (await res.json()) as { result: { resources: { id: string; name: string }[] } };
  const years = [...new Set([start, now].map((t) => new Date(t * 1000).getUTCFullYear()))];
  const rows: HalfHourRow[] = [];
  for (const year of years) {
    const file = result.resources.find((r) => r.name.endsWith(` ${year}`));
    if (!file) { console.warn(`No NESO file for ${year}`); continue; }
    const [page] = await pool([() => fetchNeso(file.id, { limit: 20_000 })], 1);
    rows.push(...page!.rows);
  }
  return rows;
}

console.log("Downloading a year of data...");
const [fuel, price, carbon, solar, historic, recent, live] = await Promise.all([
  pool(chunks(7).map(([a, b]) => () => fetchFuel("FUELHH", a, b))),
  pool(chunks(7).map(([a, b]) => () => fetchPrice(a, b))),
  pool(chunks(13).map(([a, b]) => () => fetchCarbon(a, b)), 3),
  pool(chunks(90).map(([a, b]) => () => fetchSolar(a, b)), 2),
  nesoHistory(),
  pool([() => fetchNeso(NESO_RECENT, { limit: 5000 })], 1).then((r) => r[0]!),
  fetchFuel("FUELINST", now - DAY, now),
]);

const rows = mergeByTime([
  ...fuel.flat().map(({ links: _, ...r }): HalfHourRow => r),
  ...price.flat(), ...carbon.flat(), ...solar.flat(), ...historic, ...recent.rows,
]).filter((r) => r.ts >= start && r.ts <= now + 2 * DAY);

const past = rows.filter((r) => r.ts < now - DAY);
const expected = (now - DAY - start) / 1800;
for (const col of ["wind", "embedded_wind", "solar_pv", "price", "carbon"] as const) {
  const have = past.filter((r) => r[col] !== undefined).length;
  console.log(`  ${col.padEnd(14)} ${((100 * have) / expected).toFixed(1)}% complete`);
}

const sql = [...inline(UPSERT_HH, rows), ...inline(UPSERT_LIVE, live), ROLLUP_DAILY.replace("?1", String(start)) + ";"];

console.log(`Loading ${rows.length} half-hours and ${live.length} five-minute rows...`);
load(sql);
