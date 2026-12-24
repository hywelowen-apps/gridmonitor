/**
 * Loads the past year of half-hourly data (and the last day of 5-minute data) into D1.
 *   npm run backfill          local database
 *   npm run backfill:remote   deployed database
 * Safe to re-run: rows are upserted.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAY } from "../src/model.ts";
import {
  fetchCarbon, fetchFuel, fetchNeso, fetchPrice, fetchSolar, type HalfHourRow, mergeRows, NESO_RECENT,
} from "../src/sources.ts";
import { ROLLUP_DAILY, UPSERT_HH, UPSERT_LIVE } from "../src/store.ts";

const target = process.argv[2];
if (target !== "--local" && target !== "--remote") throw new Error("Pass --local or --remote");

const now = Math.floor(Date.now() / 1000);
const start = Math.floor(now / DAY) * DAY - 366 * DAY;

/** Runs jobs a few at a time, retrying each, to stay gentle on free public APIs. */
async function pool<T>(jobs: (() => Promise<T>)[], size = 5): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) {
      const i = next++;
      for (let tries = 1; ; tries++) {
        try { out[i] = await jobs[i]!(); break; } catch (err) {
          if (tries === 4) throw err;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** tries));
        }
      }
    }
  }));
  return out;
}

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

const rows = mergeRows([
  ...fuel.flat().map(({ links: _, ...r }): HalfHourRow => r),
  ...price.flat(), ...carbon.flat(), ...solar.flat(), ...historic, ...recent.rows,
]).filter((r) => r.ts >= start && r.ts <= now + 2 * DAY);

const past = rows.filter((r) => r.ts < now - DAY);
const expected = (now - DAY - start) / 1800;
for (const col of ["wind", "embedded_wind", "solar_pv", "price", "carbon"] as const) {
  const have = past.filter((r) => r[col] !== undefined).length;
  console.log(`  ${col.padEnd(14)} ${((100 * have) / expected).toFixed(1)}% complete`);
}

const inline = (sql: string, data: unknown[]) => {
  const out: string[] = [];
  // D1 caps a statement at 100 KB.
  for (let i = 0; i < data.length; i += 200) {
    out.push(sql.replace("?1", () => `'${JSON.stringify(data.slice(i, i + 200)).replaceAll("'", "''")}'`) + ";");
  }
  return out;
};
const sql = [...inline(UPSERT_HH, rows), ...inline(UPSERT_LIVE, live), ROLLUP_DAILY.replace("?1", String(start)) + ";"];

const dir = mkdtempSync(join(tmpdir(), "gridmonitor-"));
try {
  const file = join(dir, "backfill.sql");
  writeFileSync(file, sql.join("\n"));
  console.log(`Loading ${rows.length} half-hours and ${live.length} five-minute rows...`);
  const run = spawnSync("npx", ["wrangler", "d1", "execute", "DB", target, "--yes", "--file", file], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true });
}
