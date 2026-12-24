import { DAY, HALF_HOUR, type History, type Live, type Point, type Range } from "./model.ts";
import {
  fetchCarbon, fetchFrequency, fetchFuel, fetchNeso, fetchPrice, fetchSolar, mergeRows, NESO_RECENT, type HalfHourRow,
} from "./sources.ts";
import { ROLLUP_DAILY, type StoredRow, toPoints, UPSERT_HH, UPSERT_LIVE } from "./store.ts";

interface Env { DB: D1Database }

const KEEP_LIVE = 3 * DAY;
/** How far back a run will reach to repair a gap. Longer outages need the backfill script. */
const MAX_CATCH_UP = 6 * DAY;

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
  // Re-read a few hours routinely, and two days once a night, to pick up revisions.
  const hour = new Date(now * 1000).getUTCHours();
  const lookBack = hour === 3 ? 2 * DAY : 6 * 3600;
  const from = Math.max(Math.min(last, now - lookBack), now - MAX_CATCH_UP);
  const none: HalfHourRow[] = [];
  const parts = await Promise.all([
    attempt("FUELHH", fetchFuel("FUELHH", from, now).then((rows) => rows.map(({ links: _, ...r }): HalfHourRow => r)), none),
    attempt("price", fetchPrice(from, now), none),
    attempt("PV_Live", fetchSolar(from, now), none),
    attempt("carbon", fetchCarbon(from, now), none),
    // Reaching a day ahead stores the forecast, which covers us if NESO goes down.
    attempt("NESO", fetchNeso(NESO_RECENT, { from, to: now + DAY }).then((r) => r.rows), none),
  ]);
  const rows = mergeRows(parts.flat());
  if (!rows.length) return;
  await db.batch([
    db.prepare(UPSERT_HH).bind(JSON.stringify(rows)),
    db.prepare(ROLLUP_DAILY).bind(from),
  ]);
}

const JOINED = `
SELECT l.ts, l.wind, l.gas, l.hydro, l.biomass, l.nuclear, l.imports, l.other,
       h.embedded_wind, h.solar_pv, h.solar_neso, h.price, h.carbon
FROM live l LEFT JOIN hh h ON h.ts = l.ts / ${HALF_HOUR} * ${HALF_HOUR}`;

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
    .prepare(`SELECT ts, wind, gas, hydro, solar, biomass, nuclear, imports, other, price, carbon
              FROM daily WHERE ts >= ?1 AND ts < ?2 AND n >= 44 ORDER BY ts`)
    .bind(today - 365 * DAY, today).all<Point>();
  return { range, step: DAY, points: results };
}

async function live(db: D1Database, now: number): Promise<Live> {
  const latest = (column: "price" | "carbon") =>
    db.prepare(`SELECT ts, ${column} AS value FROM hh WHERE ts > ?1 AND ${column} IS NOT NULL ORDER BY ts DESC LIMIT 1`).bind(now - DAY);
  const [recent, newest, price, carbon] = await db.batch([
    db.prepare(`${JOINED} WHERE l.ts >= (SELECT MAX(ts) FROM live) - 7200 ORDER BY l.ts`),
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

const isRange = (v: string | null): v is Range => v === "day" || v === "week" || v === "year";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const range = url.searchParams.get("range");
    const isLive = url.pathname === "/api/live";
    if (!isLive && url.pathname !== "/api/history") return Response.json({ error: "Not found" }, { status: 404 });
    if (!isLive && !isRange(range)) return Response.json({ error: "range must be day, week or year" }, { status: 400 });

    // Canonical key, so junk query strings cannot bypass the cache.
    const key = new Request(`${url.origin}${url.pathname}${isLive ? "" : `?range=${range}`}`);
    const cached = await caches.default.match(key);
    if (cached) return cached;

    const now = Math.floor(Date.now() / 1000);
    const body = isLive ? await live(env.DB, now) : await history(env.DB, range as Range, now);
    const response = Response.json(body, {
      headers: { "Cache-Control": `public, max-age=${!isLive && range === "year" ? 900 : 60}` },
    });
    ctx.waitUntil(caches.default.put(key, response.clone()));
    return response;
  },

  async scheduled(event, env) {
    const now = Math.floor(event.scheduledTime / 1000);
    // Half-hourly sources publish a few minutes after each period ends; try twice.
    const halfHourly = [5, 15].includes(new Date(now * 1000).getUTCMinutes() % 30);
    await Promise.all([pollLive(env.DB, now), halfHourly ? pollHalfHourly(env.DB, now) : undefined]);
  },
} satisfies ExportedHandler<Env>;
