/**
 * Loads the past year of daily data and the past week in detail for the other European countries.
 *   npm run backfill:europe          local database
 *   npm run backfill:europe:remote   deployed database
 * Safe to re-run. Add country codes to load only those: npm run backfill:europe -- fr de
 */
import { EUROPE } from "../src/countries.ts";
import { type ChartSeries, chartUrl, type EuRow, fetchEuPrice, fetchFlows, fetchPower, fetchRee, fetchSmardDaily, hasPrice, parseFlows, parsePower } from "../src/europe.ts";
import { DAY, SOURCES } from "../src/model.ts";
import { getJson } from "../src/sources.ts";
import { mergeByTime, UPSERT_EU, UPSERT_EU_DAILY, UPSERT_EU_STATUS } from "../src/store.ts";
import { inline, load, pool } from "./d1.ts";

const now = Math.floor(Date.now() / 1000);
const today = Math.floor(now / DAY) * DAY;
const start = today - 366 * DAY;
const only = process.argv.slice(3);
const countries = EUROPE.filter((c) => !only.length || only.includes(c.code));

const months: string[] = [];
for (let d = new Date(start * 1000); d.getTime() / 1000 <= now; d.setUTCMonth(d.getUTCMonth() + 1, 1)) {
  months.push(d.toISOString().slice(0, 7).replace("-", "_"));
}

const mean = (values: (number | null | undefined)[]) => {
  const v = values.filter((x) => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const byDay = <T extends { ts: number }>(rows: T[]) => Map.groupBy(rows, (r) => Math.floor(r.ts / DAY) * DAY);

console.log(`Downloading a year of data for ${countries.length} countries...`);
const jobs = countries.map((c) => async () => {
  const daily: Record<string, unknown>[] = [];
  const parts: EuRow[] = [];
  const hours = new Map<number, number>();
  for (const month of months) {
    const [power, flows] = await Promise.all([
      getJson<ChartSeries[]>(chartUrl(c.code, `month_${month}`)),
      getJson<ChartSeries[]>(chartUrl(c.code, `month_cbpf_saldo_${month}`)).catch(() => []),
    ]);
    const { rows, step } = parsePower(power, start, today);
    parts.push(...rows, ...parseFlows(flows, step, start, today).rows);
    for (const [day, list] of byDay(rows)) hours.set(day, (hours.get(day) ?? 0) + (list.length * step) / 3600);
  }
  const prices: { ts: number; price: number }[] = [];
  if (c.smard !== undefined) {
    for (const year of new Set([start, now].map((t) => new Date(t * 1000).getUTCFullYear()))) {
      // Berlin's midnight falls late the evening before in UTC.
      prices.push(...(await fetchSmardDaily(c.smard, year)).map((p) => ({ ...p, ts: p.ts + DAY / 2 })));
    }
  } else if (c.code === "es") {
    for (let t = start; t < now; t += 20 * DAY) prices.push(...(await fetchRee(t, Math.min(t + 19 * DAY, now))));
  }
  const priceDays = byDay(prices);
  for (const [day, list] of byDay(mergeByTime(parts).filter((r) => r.other !== undefined))) {
    daily.push({
      country: c.code, ts: day, hours: hours.get(day) ?? 0, price: mean((priceDays.get(day) ?? []).map((p) => p.price)),
      ...Object.fromEntries(SOURCES.map((s) => [s, mean(list.map((r) => (s === "imports" ? r.imports ?? r.trade : r[s])))])),
    });
  }
  const week = now - 6 * DAY;
  const power = await fetchPower(c, week, now);
  const flows = await fetchFlows(c, power.step, week, now);
  const recentPrices = hasPrice(c) ? await fetchEuPrice(c, week, now, power.step) : [];
  const detail = mergeByTime([...power.rows, ...flows.rows, ...recentPrices]);
  const recent = { step: power.step, links: flows.links };
  const full = daily.filter((d) => (d.hours as number) >= 22).length;
  console.log(`  ${c.name.padEnd(12)} ${full} full days, ${daily.filter((d) => d.price !== null).length} with prices, ${detail.length} recent periods`);
  return { c, daily, detail, recent };
});
const results = await pool(jobs, 4);

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
const sql = results.flatMap(({ c, daily, detail, recent }) => [
  ...inline(UPSERT_EU_DAILY, daily),
  ...inline(UPSERT_EU.replaceAll("?2", quote(c.code)), detail),
  UPSERT_EU_STATUS.replaceAll("?1", quote(c.code)).replaceAll("?2", String(recent.step))
    .replaceAll("?3", () => (recent.links ? quote(JSON.stringify(recent.links.values)) : "NULL")).replaceAll("?4", String(recent.links?.ts ?? "NULL")) + ";",
]);
load(sql);
