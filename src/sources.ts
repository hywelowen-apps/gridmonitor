import { HALF_HOUR } from "./model.ts";

const ELEXON = "https://data.elexon.co.uk/bmrs/api/v1";
const NESO = "https://api.neso.energy/api/3/action/datastore_search";
/** NESO "Daily Demand Update": recent weeks plus a forecast of the days ahead. */
export const NESO_RECENT = "177f6fa4-ae49-4182-81ea-0c6b35f26ca6";

export interface MeteredRow {
  ts: number;
  wind: number; gas: number; hydro: number; biomass: number;
  nuclear: number; imports: number; other: number;
  links: Record<string, number>;
}
export interface HalfHourRow {
  ts: number;
  wind?: number; gas?: number; hydro?: number; biomass?: number;
  nuclear?: number; imports?: number; other?: number;
  embedded_wind?: number; solar_pv?: number; solar_neso?: number;
  price?: number; carbon?: number;
}

export const toUnix = (iso: string): number => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Bad timestamp: ${iso}`);
  return ms / 1000;
};
/** Minute precision: the Carbon Intensity API rejects seconds. */
export const toIso = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 16) + "Z";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": "gridmonitor", Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json() as Promise<T>;
}

// ---- Elexon: metered generation -------------------------------------------

export interface FuelRecord { startTime: string; publishTime: string; fuelType: string; generation: number }

const FUEL_GROUP: Record<string, "wind" | "gas" | "hydro" | "biomass" | "nuclear"> = {
  WIND: "wind", CCGT: "gas", OCGT: "gas", NPSHYD: "hydro", BIOMASS: "biomass", NUCLEAR: "nuclear",
};

/** Folds fuel records into one row per period. Unlisted fuels (storage, coal, oil...) go to "other". */
export function groupFuel(records: FuelRecord[]): MeteredRow[] {
  const latest = new Map<string, FuelRecord>();
  for (const r of records) {
    const key = `${r.startTime}|${r.fuelType}`;
    const seen = latest.get(key);
    if (!seen || r.publishTime > seen.publishTime) latest.set(key, r);
  }
  const rows = new Map<number, MeteredRow>();
  for (const r of latest.values()) {
    const ts = toUnix(r.startTime);
    let row = rows.get(ts);
    if (!row) {
      row = { ts, wind: 0, gas: 0, hydro: 0, biomass: 0, nuclear: 0, imports: 0, other: 0, links: {} };
      rows.set(ts, row);
    }
    if (r.fuelType.startsWith("INT")) {
      row.imports += r.generation;
      row.links[r.fuelType] = r.generation;
    } else {
      row[FUEL_GROUP[r.fuelType] ?? "other"] += r.generation;
    }
  }
  return [...rows.values()].sort((a, b) => a.ts - b.ts);
}

/** FUELINST = 5-minute, FUELHH = half-hourly. Bounds are publish times, i.e. period ends. */
export async function fetchFuel(dataset: "FUELINST" | "FUELHH", from: number, to: number) {
  const url = `${ELEXON}/datasets/${dataset}?format=json&publishDateTimeFrom=${toIso(from)}&publishDateTimeTo=${toIso(to)}`;
  return groupFuel((await getJson<{ data: FuelRecord[] }>(url)).data);
}

export async function fetchFrequency(from: number, to: number) {
  const url = `${ELEXON}/system/frequency?format=json&from=${toIso(from)}&to=${toIso(to)}`;
  const { data } = await getJson<{ data: { measurementTime: string; frequency: number }[] }>(url);
  return data.map((d) => ({ ts: toUnix(d.measurementTime), hz: d.frequency })).sort((a, b) => a.ts - b.ts);
}

/** N2EX always reports zero here, so only the APX index is meaningful. */
export async function fetchPrice(from: number, to: number): Promise<HalfHourRow[]> {
  const url = `${ELEXON}/balancing/pricing/market-index?format=json&dataProviders=APXMIDP&from=${toIso(from)}&to=${toIso(to)}`;
  const { data } = await getJson<{ data: { startTime: string; price: number; volume: number }[] }>(url);
  return data.filter((d) => d.volume > 0).map((d) => ({ ts: toUnix(d.startTime), price: d.price }));
}

// ---- Sheffield Solar -------------------------------------------------------

/** PV_Live stamps each half-hour with its END; we store starts. */
export const parsePvLive = (data: [number, string, number | null][]): HalfHourRow[] =>
  data.flatMap(([, end, mw]) => (mw === null ? [] : [{ ts: toUnix(end) - HALF_HOUR, solar_pv: mw }]));

export async function fetchSolar(from: number, to: number) {
  const iso = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 19) + "Z";
  const url = `https://api.solar.sheffield.ac.uk/pvlive/api/v4/gsp/0?start=${iso(from + HALF_HOUR)}&end=${iso(to + HALF_HOUR)}`;
  return parsePvLive((await getJson<{ data: [number, string, number | null][] }>(url)).data);
}

// ---- Carbon Intensity API --------------------------------------------------

export async function fetchCarbon(from: number, to: number): Promise<HalfHourRow[]> {
  const url = `https://api.carbonintensity.org.uk/intensity/${toIso(from)}/${toIso(to)}`;
  const { data } = await getJson<{ data: { from: string; intensity: { actual: number | null } }[] }>(url);
  return data.flatMap((d) => (d.intensity.actual === null ? [] : [{ ts: toUnix(d.from), carbon: d.intensity.actual }]));
}

// ---- NESO: embedded wind and solar ------------------------------------------

const londonHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" });
const londonDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", dateStyle: "short" });

/** Settlement periods count half-hours from LOCAL midnight (46 or 50 on clock-change days). */
export function settlementToUnix(date: string, period: number): number {
  const utcMidnight = toUnix(`${date.slice(0, 10)}T00:00:00Z`);
  const isBst = Number(londonHour.format(utcMidnight * 1000)) === 1;
  return utcMidnight - (isBst ? 3600 : 0) + (period - 1) * HALF_HOUR;
}

export interface NesoRecord {
  SETTLEMENT_DATE: string; SETTLEMENT_PERIOD: number;
  EMBEDDED_WIND_GENERATION: number; EMBEDDED_SOLAR_GENERATION: number;
}
export const parseNeso = (records: NesoRecord[]): HalfHourRow[] =>
  records.map((r) => ({
    ts: settlementToUnix(r.SETTLEMENT_DATE, Number(r.SETTLEMENT_PERIOD)),
    embedded_wind: Number(r.EMBEDDED_WIND_GENERATION),
    solar_neso: Number(r.EMBEDDED_SOLAR_GENERATION),
  }));

export async function fetchNeso(resource: string, opts: { from?: number; to?: number; limit?: number }) {
  const q = new URLSearchParams({
    resource_id: resource,
    // _id is unused, but the API returns 409 without it.
    fields: "_id,SETTLEMENT_DATE,SETTLEMENT_PERIOD,EMBEDDED_WIND_GENERATION,EMBEDDED_SOLAR_GENERATION",
    limit: String(opts.limit ?? 1000),
    sort: "_id asc",
  });
  if (opts.from !== undefined && opts.to !== undefined) {
    const dates = new Set<string>();
    for (let t = opts.from; t < opts.to + 86400; t += 86400) dates.add(londonDate.format(Math.min(t, opts.to) * 1000));
    q.set("filters", JSON.stringify({ SETTLEMENT_DATE: [...dates] }));
  }
  const { result } = await getJson<{ result: { records: NesoRecord[]; total: number } }>(`${NESO}?${q}`);
  return { rows: parseNeso(result.records), total: result.total };
}

/** Merges partial rows for the same period from different sources. */
export function mergeRows(rows: HalfHourRow[]): HalfHourRow[] {
  const out = new Map<number, HalfHourRow>();
  for (const r of rows) out.set(r.ts, { ...out.get(r.ts), ...r });
  return [...out.values()].sort((a, b) => a.ts - b.ts);
}
