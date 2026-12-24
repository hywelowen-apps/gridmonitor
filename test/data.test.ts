import assert from "node:assert/strict";
import { test } from "node:test";
import { EUROPE } from "../src/countries.ts";
import { berlinMidnight, type ChartSeries, isoWeek, parseFlows, parsePower } from "../src/europe.ts";
import { average, DAY, estimateCarbon, mixOf, type Point } from "../src/model.ts";
import { groupFuel, parsePvLive, settlementToUnix, toUnix } from "../src/sources.ts";
import { mergeByTime, type StoredRow, toPoints } from "../src/store.ts";
import { jobAt, pollWindow } from "../src/window.ts";
import { segments, stack } from "../web/geometry.ts";

test("settlement periods follow London time", () => {
  assert.equal(settlementToUnix("2026-12-24", 20), toUnix("2026-12-24T09:30Z"));
  assert.equal(settlementToUnix("2026-07-01", 1), toUnix("2026-06-30T23:00Z"));
});

test("clock-change days have 46 and 50 periods and join up", () => {
  assert.equal(settlementToUnix("2026-03-29", 46) + 1800, settlementToUnix("2026-03-30", 1));
  assert.equal(settlementToUnix("2026-10-25", 50) + 1800, settlementToUnix("2026-10-26", 1));
});

test("fuel records are grouped, with the latest publication winning", () => {
  const rec = (fuelType: string, generation: number, publishTime = "a") =>
    ({ startTime: "2026-01-01T00:00:00Z", publishTime, fuelType, generation });
  const [row, ...rest] = groupFuel([
    rec("WIND", 10, "b"), rec("WIND", 99, "a"), rec("CCGT", 5), rec("OCGT", 1),
    rec("INTFR", 7), rec("INTNSL", -9), rec("PS", -3), rec("COAL", 1), rec("BRANDNEW", 4),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([row!.wind, row!.gas, row!.imports, row!.coal, row!.storage, row!.other], [10, 6, -2, 1, -3, 4]);
  assert.deepEqual(row!.links, { INTFR: 7, INTNSL: -9 });
});

test("PV_Live end-of-period stamps become period starts", () => {
  assert.deepEqual(parsePvLive([[0, "2026-12-24T09:30:00Z", 296]]), [{ ts: toUnix("2026-12-24T09:00Z"), solar_pv: 296 }]);
});

test("rows from different sources merge", () => {
  assert.deepEqual(mergeByTime([{ ts: 2, price: 1 }, { ts: 1, carbon: 3 }, { ts: 2, wind: 4 }]),
    [{ ts: 1, carbon: 3 }, { ts: 2, price: 1, wind: 4 }]);
});

const stored = (ts: number, extra: Partial<StoredRow>): StoredRow => ({
  ts, wind: 100, gas: 0, hydro: 0, biomass: 0, nuclear: 0, imports: 0, coal: 0, storage: 0, other: 0,
  embedded_wind: null, solar_pv: null, solar_neso: null, price: null, carbon: null, ...extra,
});

test("late estimates are held, then fall back", () => {
  const p = toPoints([
    stored(0, { solar_pv: 50, embedded_wind: 20, solar_neso: 80 }),
    stored(3600, { solar_neso: 90 }),
    stored(9000, { solar_neso: 70 }),
  ]);
  assert.deepEqual(p.map((x) => x.solar), [50, 50, 70]);
  assert.deepEqual(p.map((x) => x.wind), [120, 120, 100]);
});

const point = (ts: number, extra: Partial<Point>): Point => ({
  ts, wind: 0, gas: 0, hydro: 0, solar: 0, biomass: 0, nuclear: 0, imports: 0, coal: 0, storage: 0, other: 0, price: null, carbon: null, ...extra,
});

test("exports stack below zero", () => {
  const s = stack([point(0, { wind: 10, gas: 5, imports: -4, other: -1 })]);
  assert.deepEqual(s.up.gas, [[10, 15]]);
  assert.deepEqual(s.down.imports, [[0, -4]]);
  assert.deepEqual(s.down.other, [[-4, -5]]);
  assert.deepEqual([s.min, s.max], [-5, 15]);
});

test("gaps split the series", () => {
  assert.deepEqual(segments([0, 300, 600, 3000, 3300], 300), [[0, 1, 2], [3, 4]]);
});

test("overnight slices cover the previous two days without gaps", () => {
  const slices = [2, 3, 4, 5].flatMap((h) => [16, 46].map((m) => {
    const now = toUnix(`2026-12-24T0${h}:${m}Z`);
    return pollWindow(now, now - 2700);
  }));
  assert.equal(slices[0]!.to, toUnix("2026-12-24T02:00Z"));
  assert.equal(slices.at(-1)!.from, toUnix("2026-12-22T02:00Z"));
  slices.slice(1).forEach((s, i) => assert.equal(s.to, slices[i]!.from));
  assert.ok(slices.every((s) => s.to - s.from === 6 * 3600));
});

test("other runs read the latest six hours, or back to the last row after an outage", () => {
  const first = toUnix("2026-12-24T03:06Z"), second = toUnix("2026-12-24T03:16Z");
  assert.deepEqual(pollWindow(first, first - 2700), { from: first - 6 * 3600, to: first });
  assert.deepEqual(pollWindow(second, second - 86400), { from: second - 86400, to: second });
  assert.deepEqual(pollWindow(first, 0), { from: first - 6 * 86400, to: first });
});

test("the mix counts nuclear as low-carbon and leaves out imports and storage", () => {
  const p = point(0, { wind: 30, nuclear: 20, gas: 40, other: 10, imports: 500, storage: -50, solar: null, coal: -1 });
  assert.deepEqual(mixOf(p), { generation: 100, renewable: 30, nuclear: 20, lowCarbon: 50, fossil: 40, other: 10 });
  assert.ok(Math.abs(estimateCarbon(p)! - (0.4 * 394 + 0.1 * 300)) < 1e-9);
  assert.equal(estimateCarbon(point(0, {})), null);
});

test("averages skip missing values", () => {
  const p = average([point(0, { wind: 10, solar: null }), point(1, { wind: 20, solar: 4, price: 8 })])!;
  assert.deepEqual([p.wind, p.solar, p.price, p.carbon], [15, 4, 8, null]);
});

const quarter = 900;
const t0 = toUnix("2026-12-21T00:00Z");
const chart = (series: Record<string, (number | null)[]>, step = quarter): ChartSeries[] =>
  Object.entries(series).map(([en, data], i) => ({
    name: [{ en }], data, ...(i ? {} : { xAxisValues: data.map((_, k) => (t0 + k * step) * 1000) }),
  }));

test("European fuels are averaged to half-hours and grouped", () => {
  const { rows, step } = parsePower(chart({
    "Hydro pumped storage consumption": [-4, -6, null, null], "Cross border electricity trading": [1, 3, 5, 5],
    "Wind offshore": [10, 20, 30, 30], "Wind onshore": [100, 100, 100, 100], "Fossil hard coal": [50, 50, 60, 60],
    "Wind onshore forecast": [900, 900, 900, 900], "Load": [999, 999, 999, 999],
  }), t0, t0 + DAY);
  assert.equal(step, 1800);
  assert.deepEqual(rows, [
    { ts: t0, other: 0, trade: 2, storage: -5, wind: 115, coal: 50 },
    { ts: t0 + 1800, other: 0, trade: 5, storage: 0, wind: 130, coal: 60 },
  ]);
});

test("a period waits for its main fuels, but not for minor or closed ones", () => {
  const { rows } = parsePower(chart({
    "Nuclear": [90, 90, 90, 90, 90, 90], "Solar": [50, 50, 50, 50, null, null], "Waste": [1, 1, null, null, null, null],
  }), t0, t0 + DAY);
  assert.deepEqual(rows.map((r) => r.ts - t0), [0, 1800]);
  const shut = [...Array(4).fill(80), ...Array(20).fill(null)] as (number | null)[];
  const hourly = parsePower(chart({ "Nuclear": Array(24).fill(90) as number[], "Fossil hard coal": shut }, 3600), t0, t0 + DAY);
  assert.deepEqual([hourly.rows.length, hourly.step], [24, 3600]);
});

test("flows convert to MW and follow the country's spacing", () => {
  const { rows, links } = parseFlows(chart({ Spain: [1, 1, 1, 2], sum: [1, 2, 3, 4] }), 3600, t0, t0 + DAY);
  assert.deepEqual(rows, [{ ts: t0, imports: 2500 }]);
  assert.deepEqual(links, { ts: t0 + 2700, values: { Spain: 2000 } });
});

test("flows stop at the slowest border, ignoring links that are out of use", () => {
  const { rows, links } = parseFlows(chart({
    Spain: [1, 1, 1, 1, 1, 1], Italy: [2, 2, 2, 2, 0, 0], Norway: [0, 0, 0, 0, 0, 0], sum: [3, 3, 3, 3, 1, 1],
  }), 1800, t0, t0 + DAY);
  assert.deepEqual(rows.map((r) => r.imports), [3000, 3000]);
  assert.deepEqual(links, { ts: t0 + 2700, values: { Spain: 1000, Italy: 2000, Norway: 0 } });
});

test("ISO weeks cross the new year", () => {
  const week = (d: string) => isoWeek(toUnix(`${d}T12:00Z`));
  assert.deepEqual(["2026-12-24", "2025-12-29", "2027-01-03", "2027-01-04"].map(week), ["2026_52", "2026_01", "2026_53", "2027_01"]);
});

test("Berlin midnights are right on clock-change days", () => {
  const at = (d: string) => berlinMidnight(toUnix(`${d}T00:00Z`) / DAY);
  assert.equal(at("2026-12-21") * 1000, 1797807600000);
  assert.equal(at("2026-03-29"), toUnix("2026-03-28T23:00Z"));
  assert.equal(at("2026-03-30"), toUnix("2026-03-29T22:00Z"));
  assert.equal(at("2026-10-25"), toUnix("2026-10-24T22:00Z"));
  assert.equal(at("2026-10-26"), toUnix("2026-10-25T23:00Z"));
});

test("each minute has one job, and every European job comes round in order", () => {
  const start = toUnix("2026-12-24T22:00Z"), count = 2 * EUROPE.length;
  const jobs = Array.from({ length: 180 }, (_, m) => jobAt(start + m * 60, count)); // over midnight
  const minutes = (kind: string) => jobs.slice(0, 60).flatMap((j, m) => (j.kind === kind ? [m] : []));
  assert.deepEqual(minutes("live"), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  assert.deepEqual(minutes("half-hourly"), [6, 16, 36, 46]);
  const turns = jobs.flatMap((j) => (j.kind === "europe" ? [j.turn] : []));
  assert.equal(new Set(turns.slice(0, count)).size, count);
  turns.slice(1).forEach((t, i) => assert.equal(t, (turns[i]! + 1) % count));
});
