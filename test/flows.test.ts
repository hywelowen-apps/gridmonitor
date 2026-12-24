import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeFlows, netFlows, placeOf, PLACES } from "../src/flows.ts";
import { arrow } from "../web/geometry.ts";
import { POINTS, SHAPES } from "../web/map-data.ts";

test("every name used by the sources is a place on the map", () => {
  const names = ["Albania", "Austria", "Belgium", "Bosnia-Herzegovina", "Bulgaria", "Croatia", "Czech Republic", "Denmark", "Estonia",
    "Finland", "France", "Germany", "Greece", "Hungary", "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg", "Malta", "Moldova",
    "Montenegro", "Netherlands", "North Macedonia", "Norway", "Poland", "Portugal", "Romania", "Russia", "Serbia", "Slovakia",
    "Slovenia", "Spain", "Sweden", "Switzerland", "Turkey", "Ukraine", "United Kingdom",
    "INTFR", "INTIFA2", "INTELEC", "INTNED", "INTNEM", "INTNSL", "INTVKL", "INTIRL", "INTEW", "INTGRNL"];
  for (const name of names) assert.ok(PLACES[placeOf(name) ?? ""], name);
  for (const id of Object.keys(PLACES)) assert.ok(SHAPES[id] && POINTS[id], id);
});

test("a border reported by both sides counts once, using the newer report", () => {
  assert.deepEqual(mergeFlows([
    { code: "fr", at: 100, links: { Germany: -2800 } },
    { code: "de", at: 50, links: { France: 1800 } },
  ]), [{ from: "fr", to: "de", mw: 2800, at: 100 }]);
});

test("a zero gives way to the other side's reading, whichever comes first", () => {
  const be = { code: "be", at: 100, links: { Netherlands: 0 } };
  const nl = { code: "nl", at: 50, links: { Belgium: -154 } };
  const expected = [{ from: "nl", to: "be", mw: 154, at: 50 }];
  assert.deepEqual(mergeFlows([be, nl]), expected);
  assert.deepEqual(mergeFlows([nl, be]), expected);
});

test("Great Britain's links are added up by neighbour", () => {
  const flows = mergeFlows([{ code: "gb", at: 1, links: { INTFR: 1000, INTIFA2: 300, INTELEC: -100, INTNSL: -900, UNKNOWN: 5 } }]);
  assert.deepEqual(flows, [{ from: "fr", to: "gb", mw: 1200, at: 1 }, { from: "gb", to: "no", mw: 900, at: 1 }]);
  assert.deepEqual([...netFlows(flows)].sort(), [["fr", -1200], ["gb", 300], ["no", 900]]);
});

test("arrows point the right way and stay between their ends", () => {
  const xs = [...arrow([0, 0], [100, 0], 4, 10)!.matchAll(/[ML](-?[\d.]+) /g)].map((m) => Number(m[1]));
  assert.equal(Math.max(...xs), 90);
  assert.equal(Math.min(...xs), 10);
  assert.equal(xs.filter((x) => x === 90).length, 1); // the tip
});
