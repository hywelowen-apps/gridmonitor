import { type Country, EUROPE, findCountry, GB } from "./countries.ts";
import { type EuRow, fetchEuPrice, fetchFlows, fetchPower, hasPrice } from "./europe.ts";
import { type Flows, mergeFlows, type Report } from "./flows.ts";
import { DAY, HALF_HOUR, type History, type Live, mixOf, type Point, type Range } from "./model.ts";
import {
  fetchCarbon, fetchFrequency, fetchFuel, fetchNeso, fetchPrice, fetchSolar, NESO_RECENT, type HalfHourRow,
} from "./sources.ts";
import {
  type EuStoredRow, mergeByTime, NET_IMPORTS, ROLLUP_DAILY, ROLLUP_EU, type StoredRow, toEuPoints, toPoints, UPSERT_EU, UPSERT_EU_STATUS,
  UPSERT_HH, UPSERT_LIVE,
} from "./store.ts";
import { jobAt, pollWindow } from "./window.ts";

interface Env { DB: D1Database }

const KEEP_LIVE = 3 * DAY;
const KEEP_EU = 14 * DAY;

/** Resolves to `fallback` on failure so one broken source cannot block the others. */
async function attempt<T>(name: string, work: Promise<T>, fallback: T): Promise<T> {
  try {
    return await work;
  } catch (err) {
    console.error(`source failed: ${name}`, err);
    return fallback;
  }
}

async function pollLive(db: D1Database, now: number) {
  const last = (await db.prepare("SELECT MAX(ts) AS ts FROM live").first<{ ts: number | null }>())?.ts ?? 0;
  const from = Math.max(Math.min(last, now - HALF_HOUR), now - DAY);
  const [fuel, freq] = await Promise.all([
    attempt("FUELINST", fetchFuel("FUELINST", from, now + 60), []),
    attempt("frequency", fetchFrequency(now - HALF_HOUR, now), []),
  ]);
  if (!fuel.length) return;
  const rows = fuel.map((r) => ({
    ...r,
    frequency: freq.findLast((f) => f.ts >= r.ts && f.ts < r.ts + 300)?.hz ?? null,
  }));
  await db.batch([
    db.prepare(UPSERT_LIVE).bind(JSON.stringify(rows)),
    db.prepare("DELETE FROM live WHERE ts < ?1").bind(now - KEEP_LIVE),
  ]);
}

async function pollHalfHourly(db: D1Database, now: number) {
  const last = (await db.prepare("SELECT MAX(ts) AS ts FROM hh WHERE wind IS NOT NULL").first<{ ts: number | null }>())?.ts ?? 0;
  const { from, to } = pollWindow(now, last);
  const none: HalfHourRow[] = [];
  const parts = await Promise.all([
    attempt("FUELHH", fetchFuel("FUELHH", from, to).then((rows) => rows.map(({ links: _, ...r }): HalfHourRow => r)), none),
    attempt("price", fetchPrice(from, to), none),
    attempt("PV_Live", fetchSolar(from, to), none),
    attempt("carbon", fetchCarbon(from, to), none),
    // Routine runs reach a day ahead to store the forecast, which covers us if NESO goes down.
    attempt("NESO", fetchNeso(NESO_RECENT, { from, to: to === now ? now + DAY : to }).then((r) => r.rows), none),
  ]);
  const rows = mergeByTime(parts.flat());
  if (!rows.length) return;
  await db.batch([
    db.prepare(UPSERT_HH).bind(JSON.stringify(rows)),
    db.prepare(ROLLUP_DAILY).bind(from),
  ]);
}

/** Updates one country's generation, or its flows and prices: together they can exceed 10 ms of CPU. */
async function pollEurope(db: D1Database, country: Country, part: "power" | "flows", now: number) {
  const { code } = country;
  const [newest, status] = await db.batch([
    db.prepare("SELECT ts FROM eu WHERE country = ?1 AND other IS NOT NULL ORDER BY ts DESC LIMIT 1").bind(code),
    db.prepare("SELECT step, links_at FROM eu_status WHERE country = ?1").bind(code),
  ]);
  const saved = status?.results[0] as { step: number; links_at: number | null } | undefined;
  const last = part === "power" ? (newest?.results[0] as { ts: number } | undefined)?.ts : saved?.links_at;
  // Overnight, look back further for revisions. Longer outages need the backfill script.
  const overnight = [2, 3].includes(new Date(now * 1000).getUTCHours());
  const from = Math.max(Math.min(last ?? 0, now - (overnight ? 2 * DAY : DAY / 2)), now - 6 * DAY);

  let rows: EuRow[], step = saved?.step ?? HALF_HOUR, links: { ts: number; values: Record<string, number> } | null = null;
  if (part === "power") {
    ({ rows, step } = await fetchPower(country, from, now));
  } else {
    const [flows, prices] = await Promise.all([
      attempt(`flows ${code}`, fetchFlows(country, step, from, now), { rows: [], links: null }),
      hasPrice(country) ? attempt(`price ${code}`, fetchEuPrice(country, from, now, step), []) : [],
    ]);
    rows = mergeByTime([...flows.rows, ...prices]);
    links = flows.links;
  }
  if (!rows.length) return;
  await db.batch([
    db.prepare(UPSERT_EU).bind(JSON.stringify(rows), code),
    db.prepare(ROLLUP_EU).bind(code, from, step),
    db.prepare(UPSERT_EU_STATUS).bind(code, step, links ? JSON.stringify(links.values) : null, links?.ts ?? null),
    db.prepare("DELETE FROM eu WHERE country = ?1 AND ts < ?2").bind(code, now - KEEP_EU),
  ]);
}

const JOINED = `
SELECT l.ts, l.wind, l.gas, l.hydro, l.biomass, l.nuclear, l.imports, l.coal, l.storage, l.other,
       h.embedded_wind, h.solar_pv, h.solar_neso, h.price, h.carbon
FROM live l LEFT JOIN hh h ON h.ts = l.ts / ${HALF_HOUR} * ${HALF_HOUR}`;

/** The last two hours, so that late estimates can be carried forward to the newest reading. */
const RECENT = `${JOINED} WHERE l.ts >= (SELECT MAX(ts) FROM live) - 7200 ORDER BY l.ts`;

async function history(db: D1Database, range: Range, now: number): Promise<History> {
  if (range === "day") {
    const { results } = await db.prepare(`${JOINED} WHERE l.ts >= ?1 ORDER BY l.ts`).bind(now - DAY).all<StoredRow>();
    return { range, step: 300, points: toPoints(results) };
  }
  if (range === "week") {
    const { results } = await db
      .prepare("SELECT * FROM hh WHERE ts >= ?1 AND wind IS NOT NULL ORDER BY ts").bind(now - 7 * DAY).all<StoredRow>();
    return { range, step: HALF_HOUR, points: toPoints(results) };
  }
  // Whole days only: a part-finished or patchy day would give a misleading mean.
  const today = Math.floor(now / DAY) * DAY;
  const { results } = await db
    .prepare(`SELECT ts, wind, gas, hydro, solar, biomass, nuclear, imports, coal, storage, other, price, carbon
              FROM daily WHERE ts >= ?1 AND ts < ?2 AND n >= 44 ORDER BY ts`)
    .bind(today - 365 * DAY, today).all<Point>();
  return { range, step: DAY, points: results };
}

async function live(db: D1Database, now: number): Promise<Live> {
  const latest = (column: "price" | "carbon") =>
    db.prepare(`SELECT ts, ${column} AS value FROM hh WHERE ts > ?1 AND ${column} IS NOT NULL ORDER BY ts DESC LIMIT 1`).bind(now - DAY);
  const [recent, newest, price, carbon] = await db.batch([
    db.prepare(RECENT),
    db.prepare("SELECT links, (SELECT frequency FROM live WHERE frequency IS NOT NULL ORDER BY ts DESC LIMIT 1) AS frequency FROM live ORDER BY ts DESC LIMIT 1"),
    latest("price"),
    latest("carbon"),
  ]);
  const head = newest?.results[0] as { links: string | null; frequency: number | null } | undefined;
  return {
    point: toPoints((recent?.results ?? []) as StoredRow[]).at(-1) ?? null,
    frequency: head?.frequency ?? null,
    links: head?.links ? JSON.parse(head.links) : {},
    price: (price?.results[0] as Live["price"]) ?? null,
    carbon: (carbon?.results[0] as Live["carbon"]) ?? null,
  };
}

const EU_SELECT = (imports: string) =>
  `SELECT ts, wind, gas, hydro, solar, biomass, nuclear, ${imports} AS imports, coal, storage, other, price`;
/** Newest period with generation: these countries report hours late, so ranges end there, not now. */
const EU_NEWEST = "(SELECT MAX(ts) FROM eu WHERE country = ?1 AND other IS NOT NULL)";

async function euHistory(db: D1Database, country: string, range: Range, now: number): Promise<History> {
  if (range === "year") {
    const today = Math.floor(now / DAY) * DAY;
    const { results } = await db.prepare(`${EU_SELECT("imports")} FROM eu_daily WHERE country = ?1 AND ts >= ?2 AND ts < ?3 AND hours >= 22 ORDER BY ts`)
      .bind(country, today - 365 * DAY, today).all<EuStoredRow>();
    return { range, step: DAY, points: toEuPoints(results) };
  }
  const [rows, status] = await db.batch([
    db.prepare(`${EU_SELECT(NET_IMPORTS)} FROM eu WHERE country = ?1 AND ts > ${EU_NEWEST} - ?2 AND other IS NOT NULL ORDER BY ts`)
      .bind(country, range === "day" ? DAY : 7 * DAY),
    db.prepare("SELECT step FROM eu_status WHERE country = ?1").bind(country),
  ]);
  const step = (status?.results[0] as { step: number } | undefined)?.step ?? HALF_HOUR;
  return { range, step, points: toEuPoints((rows?.results ?? []) as EuStoredRow[]) };
}

async function euLive(db: D1Database, country: string, now: number): Promise<Live> {
  const [newest, status, price] = await db.batch([
    db.prepare(`${EU_SELECT(NET_IMPORTS)} FROM eu WHERE country = ?1 AND ts = ${EU_NEWEST}`).bind(country),
    db.prepare("SELECT links, links_at FROM eu_status WHERE country = ?1").bind(country),
    db.prepare("SELECT ts, price AS value FROM eu WHERE country = ?1 AND ts > ?2 AND price IS NOT NULL ORDER BY ts DESC LIMIT 1").bind(country, now - DAY),
  ]);
  const point = toEuPoints((newest?.results ?? []) as EuStoredRow[])[0] ?? null;
  const flows = status?.results[0] as { links: string; links_at: number | null } | undefined;
  return {
    point,
    frequency: null,
    links: flows ? JSON.parse(flows.links) : {},
    linksAt: flows?.links_at ?? null,
    price: (price?.results[0] as Live["price"]) ?? null,
    carbon: point && point.carbon !== null ? { ts: point.ts, value: point.carbon } : null,
  };
}

/** Every border's latest flow. A country silent for a day is left out rather than shown as current. */
async function flows(db: D1Database, now: number): Promise<Flows> {
  const [eu, gb, euMix, gbMix] = await db.batch([
    db.prepare("SELECT country AS code, links, links_at AS at FROM eu_status WHERE links_at > ?1").bind(now - DAY),
    db.prepare("SELECT 'gb' AS code, links, ts AS at FROM live WHERE links IS NOT NULL AND ts > ?1 ORDER BY ts DESC LIMIT 1").bind(now - DAY),
    // Looks up each country's newest row by key; a GROUP BY would read the whole table.
    db.prepare(`SELECT eu.* FROM eu_status s JOIN eu ON eu.country = s.country
                AND eu.ts = (SELECT ts FROM eu WHERE country = s.country AND other IS NOT NULL ORDER BY ts DESC LIMIT 1)
                WHERE eu.ts > ?1`).bind(now - DAY),
    db.prepare(RECENT),
  ]);
  const lowCarbon: Record<string, number> = {};
  const addMix = (code: string, p: Point | undefined) => {
    const mix = p && p.ts > now - DAY ? mixOf(p) : null;
    if (mix?.generation) lowCarbon[code] = Math.round((mix.lowCarbon / mix.generation) * 1000) / 1000;
  };
  for (const r of (euMix?.results ?? []) as (EuStoredRow & { country: string })[]) addMix(r.country, toEuPoints([r])[0]);
  addMix(GB.code, toPoints((gbMix?.results ?? []) as StoredRow[]).at(-1));
  const rows = [...(eu?.results ?? []), ...(gb?.results ?? [])] as { code: string; links: string; at: number }[];
  return {
    flows: mergeFlows(rows.map((r): Report => ({ ...r, links: JSON.parse(r.links) }))),
    reported: rows.map((r) => r.code),
    lowCarbon,
  };
}

const isRange = (v: string | null): v is Range => v === "day" || v === "week" || v === "year";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const range = url.searchParams.get("range");
    const isLive = url.pathname === "/api/live";
    const isFlows = url.pathname === "/api/flows";
    if (!isLive && !isFlows && url.pathname !== "/api/history") return Response.json({ error: "Not found" }, { status: 404 });
    if (!isLive && !isFlows && !isRange(range)) return Response.json({ error: "range must be day, week or year" }, { status: 400 });

    const country = findCountry(url.searchParams.get("country") ?? GB.code);
    if (!country) return Response.json({ error: "Unknown country" }, { status: 400 });
    const { code } = country;

    // Canonical key, so junk query strings cannot bypass the cache.
    const key = new Request(isFlows ? `${url.origin}${url.pathname}` : `${url.origin}${url.pathname}?country=${code}${isLive ? "" : `&range=${range}`}`);
    const cached = await caches.default.match(key);
    if (cached) return cached;

    const now = Math.floor(Date.now() / 1000);
    const body = isFlows ? await flows(env.DB, now) : code === GB.code
      ? await (isLive ? live(env.DB, now) : history(env.DB, range as Range, now))
      : await (isLive ? euLive(env.DB, code, now) : euHistory(env.DB, code, range as Range, now));
    const response = Response.json(body, {
      headers: { "Cache-Control": `public, max-age=${!isLive && !isFlows && range === "year" ? 900 : 60}` },
    });
    ctx.waitUntil(caches.default.put(key, response.clone()));
    return response;
  },

  async scheduled(event, env) {
    const now = Math.floor(event.scheduledTime / 1000);
    const count = EUROPE.length;
    const job = jobAt(now, 2 * count);
    if (job.kind === "live") await pollLive(env.DB, now);
    else if (job.kind === "half-hourly") await pollHalfHourly(env.DB, now);
    else await pollEurope(env.DB, EUROPE[job.turn % count]!, job.turn < count ? "power" : "flows", now);
  },
} satisfies ExportedHandler<Env>;
