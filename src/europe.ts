import type { Country } from "./countries.ts";
import { DAY, HALF_HOUR, type Source } from "./model.ts";
import { getJson, toUnix } from "./sources.ts";

const ENERGY_CHARTS = "https://www.energy-charts.info/charts/power/data";
const SMARD = "https://www.smard.de/app/chart_data";
const REE = "https://apidatos.ree.es/en/datos/mercados/precios-mercados-tiempo-real";

/** One period for one country. Rows holding only prices or flows have no `other`. */
export type EuRow = { ts: number; price?: number; trade?: number } & Partial<Record<Source, number | null>>;

// ---- Energy-Charts (Fraunhofer ISE) -------------------------------------------

export interface ChartSeries {
  name: { en: string } | { en: string }[];
  data: (number | null)[];
  /** On the first series only: period starts, in milliseconds. */
  xAxisValues?: number[];
}

const FUELS: Record<string, Source> = {
  "Nuclear": "nuclear", "Solar": "solar", "Wind offshore": "wind", "Wind onshore": "wind",
  "Hydro Run-of-River": "hydro", "Hydro water reservoir": "hydro",
  "Biomass": "biomass", "Geothermal": "biomass", "Marine": "biomass", "Other renewables": "biomass",
  "Fossil gas": "gas",
  "Fossil brown coal / lignite": "coal", "Fossil hard coal": "coal", "Fossil coal-derived gas": "coal",
  "Fossil oil": "coal", "Fossil oil shale": "coal", "Fossil peat": "coal",
  "Hydro pumped storage": "storage", "Hydro pumped storage consumption": "storage",
  "Battery": "storage", "Battery Consumption": "storage",
  "Others": "other", "Waste": "other",
};
const TRADE = "Cross border electricity trading";

const nameOf = (s: ChartSeries) => (Array.isArray(s.name) ? s.name[0]!.en : s.name.en).trim();

/** Index of the first time at or after `t`. */
const indexOf = (times: number[], t: number) => {
  const i = times.findIndex((x) => x >= t);
  return i < 0 ? times.length : i;
};

/** Averages values into periods of `step` seconds, keyed by period start. */
function bucket(times: number[], data: (number | null)[], step: number, from: number, to: number): Map<number, number> {
  const out = new Map<number, number>();
  let key = -1, sum = 0, n = 0;
  const end = Math.min(indexOf(times, to), data.length);
  for (let i = indexOf(times, from); i < end; i++) {
    const v = data[i];
    if (v === null || v === undefined) continue;
    const start = Math.floor(times[i]! / step) * step;
    if (start !== key) {
      if (n) out.set(key, sum / n);
      key = start; sum = 0; n = 0;
    }
    sum += v; n++;
  }
  if (n) out.set(key, sum / n);
  return out;
}

/**
 * Turns one chart file into rows. Fuels are reported at different speeds, so a period only
 * counts once every fuel that matters has arrived; otherwise the mix would look wrong.
 * Kept to plain loops: a scheduled run has 10 ms of CPU for everything it does.
 */
export function parsePower(chart: ChartSeries[], from: number, to: number): { rows: EuRow[]; step: number } {
  const times = (chart[0]?.xAxisValues ?? []).map((t) => t / 1000);
  const step = Math.max(HALF_HOUR, (times[1] ?? 0) - (times[0] ?? 0));
  const end = indexOf(times, to);
  const fuels: { source: Source; data: (number | null)[]; last: number; count: number; mean: number }[] = [];
  let trade: ChartSeries | undefined;
  let newest = -1, all = 0;
  for (const s of chart) {
    const name = nameOf(s);
    if (name === TRADE) trade = s;
    const source = FUELS[name];
    if (!source) continue;
    let last = -1, count = 0, size = 0;
    for (let i = 0; i < end; i++) {
      const v = s.data[i];
      if (v === null || v === undefined) continue;
      last = i; count++; size += Math.abs(v);
    }
    if (!count) continue;
    fuels.push({ source, data: s.data, last, count, mean: size / count });
    newest = Math.max(newest, last);
    all += size / count;
  }
  if (!fuels.length) return { rows: [], step };

  const starts = new Set<number>();
  const columns = fuels.map((f) => {
    const values = bucket(times, f.data, step, from, to);
    for (const ts of values.keys()) starts.add(ts);
    // Storage is often left blank when idle, and a fuel silent for half a day may have shut down.
    const essential = f.source !== "storage" && f.mean > 0.03 * all
      && f.count > 0.9 * (f.last + 1) && times[f.last]! > times[newest]! - DAY / 2;
    return { source: f.source, values, essential };
  });
  const trades = trade ? bucket(times, trade.data, step, from, to) : new Map<number, number>();
  const rows: EuRow[] = [];
  for (const ts of [...starts].sort((a, b) => a - b)) {
    if (columns.some((c) => c.essential && !c.values.has(ts))) continue;
    const row: EuRow = { ts, other: 0 };
    const traded = trades.get(ts);
    if (traded !== undefined) row.trade = traded;
    for (const c of columns) row[c.source] = (row[c.source] ?? 0) + (c.values.get(ts) ?? 0);
    rows.push(row);
  }
  return { rows, step };
}

/** Measured cross-border flows: the net total per period, and the latest value per neighbour. */
export function parseFlows(chart: ChartSeries[], step: number, from: number, to: number) {
  const times = (chart[0]?.xAxisValues ?? []).map((t) => t / 1000);
  const sum = chart.find((s) => nameOf(s) === "sum");
  if (!sum) return { rows: [] as EuRow[], links: null };
  let last = sum.data.findLastIndex((v, i) => v !== null && times[i]! < to);
  // Borders report at different times and read exactly 0 until they do, so totals are only right
  // up to the slowest one. A border at 0 for longer than this is taken to be out of use.
  const patience = DAY / 2 / ((times[1] ?? 0) - (times[0] ?? 0) || 1);
  const newest = last;
  for (const border of chart) {
    if (border === sum) continue;
    const seen = border.data.slice(0, newest + 1).findLastIndex((v) => v !== null && v !== 0);
    if (seen >= 0 && newest - seen <= patience) last = Math.min(last, seen);
  }
  const net = sum.data.slice(0, last + 1);
  const rows = [...bucket(times, net, step, from, to)].map(([ts, gw]): EuRow => ({ ts, imports: gw * 1000 }));
  if (last < 0) return { rows, links: null };
  const values = Object.fromEntries(chart.flatMap((s) => {
    const v = s.data[last];
    return s === sum || v === null || v === undefined ? [] : [[nameOf(s), Math.round(v * 1000)]];
  }));
  return { rows, links: { ts: times[last]!, values } };
}

/** Chart files hold one ISO week each, starting on Monday. */
export function isoWeek(ts: number): string {
  const day = Math.floor(ts / DAY);
  const thursday = day - ((day + 3) % 7) + 3;
  const year = new Date(thursday * DAY * 1000).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1) / 1000 / DAY) / 7) + 1;
  return `${year}_${String(week).padStart(2, "0")}`;
}

export const chartUrl = (country: string, file: string) => `${ENERGY_CHARTS}/${country}/${file}.json`;

/** Early on a Monday the new week has no file yet. */
const fetchChart = (country: string, file: string) =>
  getJson<ChartSeries[]>(chartUrl(country, file)).catch((err: unknown) => {
    if (err instanceof Error && err.message.startsWith("404 ")) return [];
    throw err;
  });

/** The weeks a period touches. */
const weeksOf = (from: number, to: number) => [...new Set([from, (from + to) / 2, to].map((t) => isoWeek(t + 3600)))];

export async function fetchPower({ code }: Country, from: number, to: number) {
  const charts = await Promise.all(weeksOf(from, to).map((w) => fetchChart(code, `week_${w}`)));
  const rows: EuRow[] = [];
  let step = HALF_HOUR;
  for (const chart of charts) {
    const parsed = parsePower(chart, from, to);
    if (parsed.rows.length) step = parsed.step;
    rows.push(...parsed.rows);
  }
  return { rows, step };
}

export async function fetchFlows({ code }: Country, step: number, from: number, to: number) {
  const charts = await Promise.all(weeksOf(from, to).map((w) => fetchChart(code, `week_cbpf_saldo_${w}`)));
  const rows: EuRow[] = [];
  let links: { ts: number; values: Record<string, number> } | null = null;
  for (const chart of charts) {
    const parsed = parseFlows(chart, step, from, to);
    rows.push(...parsed.rows);
    links = parsed.links ?? links;
  }
  return { rows, links };
}

// ---- Prices -------------------------------------------------------------------

const berlinDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", dateStyle: "short" });
const berlinHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" });

/** The midnight in Berlin that starts a calendar day, given as days since 1970. */
export function berlinMidnight(day: number): number {
  // Clocks change at 01:00 UTC, so the offset an hour before UTC midnight is the one in force.
  const probe = day * DAY - 3600;
  const offset = (Number(berlinHour.format(probe * 1000)) + 1) % 24;
  return day * DAY - offset * 3600;
}
const berlinDay = (ts: number) => toUnix(`${berlinDate.format(ts * 1000)}T00:00:00Z`) / DAY;
const monday = (day: number) => day - ((day + 3) % 7);

/** SMARD (Bundesnetzagentur) serves hourly prices in files named after Monday's midnight in Berlin. */
async function fetchSmard(series: number, from: number, to: number) {
  const files = [...new Set([from, (from + to) / 2, to].map((t) => berlinMidnight(monday(berlinDay(t)))))];
  const parts = await Promise.all(files.map((start) =>
    getJson<{ series: [number, number | null][] }>(`${SMARD}/${series}/DE/${series}_DE_hour_${start * 1000}.json`)));
  return parts.flatMap((p) => p.series.flatMap(([ms, price]) => (price === null ? [] : [{ ts: ms / 1000, price }])));
}

/** Daily means, in files named after 1 January. Used only to fill in the past year. */
export async function fetchSmardDaily(series: number, year: number) {
  const start = berlinMidnight(Date.UTC(year, 0, 1) / 1000 / DAY);
  const { series: data } = await getJson<{ series: [number, number | null][] }>(`${SMARD}/${series}/DE/${series}_DE_day_${start * 1000}.json`);
  return data.flatMap(([ms, price]) => (price === null ? [] : [{ ts: ms / 1000, price }]));
}

/** Red Eléctrica: indicator 600 is the Spanish spot price. At most about three weeks at a time. */
export async function fetchRee(from: number, to: number) {
  const date = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
  const url = `${REE}?start_date=${date(from)}T00:00&end_date=${date(to)}T23:59&time_trunc=hour`;
  const { included } = await getJson<{ included: { id: string; attributes: { values: { value: number; datetime: string }[] } }[] }>(url);
  const spot = included.find((i) => i.id === "600")?.attributes.values ?? [];
  return spot.map((v) => ({ ts: toUnix(v.datetime), price: v.value }));
}

export const hasPrice = (c: Country) => c.smard !== undefined || c.code === "es";

/** EUR/MWh for each period, from hourly or quarter-hourly prices. */
export async function fetchEuPrice(c: Country, from: number, to: number, step: number): Promise<EuRow[]> {
  const prices = c.smard !== undefined ? await fetchSmard(c.smard, from, to) : c.code === "es" ? await fetchRee(from, to) : [];
  const sums = new Map<number, [sum: number, n: number]>();
  for (const { ts, price } of prices) {
    const key = Math.floor(ts / step) * step;
    const seen = sums.get(key);
    if (seen) { seen[0] += price; seen[1]++; } else sums.set(key, [price, 1]);
  }
  const rows: EuRow[] = [];
  for (let ts = Math.ceil(from / step) * step; ts < to; ts += step) {
    // An hourly price also covers the second half of its hour.
    const hit = sums.get(ts) ?? sums.get(Math.floor(ts / 3600) * 3600);
    if (hit) rows.push({ ts, price: hit[0] / hit[1] });
  }
  return rows;
}
