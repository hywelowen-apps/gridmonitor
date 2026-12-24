import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeFlows, netFlows, placeOf, PLACES } from "../src/flows.ts";
import { arrow, type Box, clampView, placeLabel, zoomView } from "../web/geometry.ts";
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

test("angled strokes sit half-way along and point towards the importer", () => {
  const { line, barbs } = arrow([0, 0], [100, 0], 4, 10);
  assert.equal(line, "M10.00 0.00L90.00 0.00");
  const [back, tip, back2] = [...barbs.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  assert.equal((back![0] + tip![0]) / 2, 50);
  assert.ok(tip![0] > back![0] && tip![1] === 0);
  assert.equal(back![1], -back2![1]);
});

test("zooming keeps the point under the mouse still, and stays inside the map", () => {
  const extent = { width: 1200, height: 800, widest: 1200 };
  const all = { x: 0, y: 0, across: 1200 };
  const near = zoomView(all, 2, [300, 200], extent);
  assert.deepEqual(near, { x: 150, y: 100, across: 600 }); // still a quarter of the way in
  assert.deepEqual(zoomView(near, 0.5, [300, 200], extent), all);
  assert.equal(zoomView(all, 1000, [0, 0], extent).across, 150);
  assert.deepEqual(clampView({ x: 5000, y: -50, across: 600 }, extent), { x: 600, y: 0, across: 600 });
});

test("numbers avoid each other, and give up only if allowed to", () => {
  const place = (taken: Box[], must: boolean) => placeLabel([0, 0], [100, 0], 20, 10, 4, [0.7, 0.3], taken, must);
  assert.deepEqual(place([], false), { x: 70, y: 0, w: 20, h: 10 });
  assert.equal(place([{ x: 70, y: 0, w: 20, h: 10 }], false)!.x, 30);
  const everywhere = [{ x: 50, y: 0, w: 500, h: 500 }];
  assert.equal(place(everywhere, false), null);
  assert.ok(place(everywhere, true));
});
