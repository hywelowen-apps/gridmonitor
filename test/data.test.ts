import assert from "node:assert/strict";
import { test } from "node:test";
import { type Point } from "../src/model.ts";
import { groupFuel, mergeRows, parsePvLive, settlementToUnix, toUnix } from "../src/sources.ts";
import { type StoredRow, toPoints } from "../src/store.ts";
import { pollWindow } from "../src/window.ts";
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
  assert.deepEqual([row!.wind, row!.gas, row!.imports, row!.other], [10, 6, -2, 2]);
  assert.deepEqual(row!.links, { INTFR: 7, INTNSL: -9 });
});

test("PV_Live end-of-period stamps become period starts", () => {
  assert.deepEqual(parsePvLive([[0, "2026-12-24T09:30:00Z", 296]]), [{ ts: toUnix("2026-12-24T09:00Z"), solar_pv: 296 }]);
});

test("rows from different sources merge", () => {
  assert.deepEqual(mergeRows([{ ts: 2, price: 1 }, { ts: 1, carbon: 3 }, { ts: 2, wind: 4 }]),
    [{ ts: 1, carbon: 3 }, { ts: 2, price: 1, wind: 4 }]);
});

const stored = (ts: number, extra: Partial<StoredRow>): StoredRow => ({
  ts, wind: 100, gas: 0, hydro: 0, biomass: 0, nuclear: 0, imports: 0, other: 0,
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
  ts, wind: 0, gas: 0, hydro: 0, solar: 0, biomass: 0, nuclear: 0, imports: 0, other: 0, price: null, carbon: null, ...extra,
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
  const slices = [2, 3, 4, 5].flatMap((h) => [15, 45].map((m) => {
    const now = toUnix(`2026-12-24T0${h}:${m}Z`);
    return pollWindow(now, now - 2700);
  }));
  assert.equal(slices[0]!.to, toUnix("2026-12-24T02:00Z"));
  assert.equal(slices.at(-1)!.from, toUnix("2026-12-22T02:00Z"));
  slices.slice(1).forEach((s, i) => assert.equal(s.to, slices[i]!.from));
  assert.ok(slices.every((s) => s.to - s.from === 6 * 3600));
});

test("other runs read the latest six hours, or back to the last row after an outage", () => {
  const first = toUnix("2026-12-24T03:05Z"), second = toUnix("2026-12-24T03:15Z");
  assert.deepEqual(pollWindow(first, first - 2700), { from: first - 6 * 3600, to: first });
  assert.deepEqual(pollWindow(second, second - 86400), { from: second - 86400, to: second });
  assert.deepEqual(pollWindow(first, 0), { from: first - 6 * 86400, to: first });
});
