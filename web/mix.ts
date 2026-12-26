import { FOSSIL, GENERATION, mixOf, type Point, RENEWABLE, type Source } from "../src/model.ts";
import { svg } from "./chart.ts";
import { arc } from "./geometry.ts";
import { fillTable, gw, NAMES, percent, swatch } from "./ui.ts";

const GROUP = { low: "Low-carbon", other: "Other", fossil: "Fossil" } as const;

/**
 * Draws how a country's own generation divides up: fuels in the outer ring, and how clean they
 * are in the inner one. Imports are left out because their mix is unknown, and storage because
 * it only returns power generated earlier.
 */
export function drawMix(root: HTMLElement, table: HTMLElement, p: Point | null, when: string) {
  const mix = p && mixOf(p);
  if (!p || !mix?.generation) {
    root.textContent = "No data collected yet.";
    table.replaceChildren();
    return;
  }
  const share = (mw: number) => percent(mw / mix.generation);
  const el = svg("svg", {
    viewBox: "-100 -100 200 200", role: "img",
    "aria-label": `Electricity generated ${when}: ${share(mix.lowCarbon)} low-carbon (${share(mix.renewable)} renewable and ${share(mix.nuclear)} nuclear), ${share(mix.fossil)} fossil fuels.`,
  });
  const middle = document.createElement("p");
  middle.className = "middle";
  const caption = (value: string, label: string, note = "") => {
    const b = document.createElement("b");
    b.textContent = value;
    const lines = [label, note].filter(Boolean).map((text) => {
      const span = document.createElement("span");
      span.textContent = text;
      return span;
    });
    middle.replaceChildren(b, ...lines);
  };
  const rest = () => caption(share(mix.lowCarbon), "low-carbon");

  const slices: SVGElement[] = [];
  const ring = (r0: number, r1: number, parts: { name: string; mw: number; color: string }[]) => {
    let turn = 0;
    for (const { name, mw, color } of parts) {
      if (mw <= 0) continue;
      const end = turn + mw / mix.generation;
      const slice = svg("path", { d: arc(r0, r1, turn, end), fill: color, stroke: "var(--surface)", "stroke-width": 1.5 });
      const show = () => {
        slices.forEach((s) => s.classList.toggle("dim", s !== slice));
        caption(share(mw), name, `${gw(mw)} GW`);
      };
      slice.addEventListener("pointerenter", show);
      slice.addEventListener("pointerdown", show);
      slices.push(slice);
      turn = end;
    }
  };
  const mw = (s: Source) => Math.max(p[s] ?? 0, 0);
  ring(74, 99, GENERATION.map((s) => ({ name: NAMES[s], mw: mw(s), color: `var(--${s})` })));
  ring(55, 72, [
    { name: GROUP.low, mw: mix.lowCarbon, color: "var(--low)" },
    { name: GROUP.other, mw: mix.other, color: "var(--other)" },
    { name: GROUP.fossil, mw: mix.fossil, color: "var(--fossil)" },
  ]);
  el.append(...slices);
  const clear = () => {
    slices.forEach((s) => s.classList.remove("dim"));
    rest();
  };
  // After a tap, keep the reading until the pointer goes elsewhere.
  el.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clear(); });
  el.addEventListener("pointerdown", (e) => { if (e.target === el) clear(); });
  el.addEventListener("pointercancel", clear); // the touch turned out to be the start of a scroll
  rest();
  root.replaceChildren(el, middle);

  const has = (list: readonly Source[]) => list.filter((s) => p[s] !== null).sort((a, b) => mw(b) - mw(a));
  const line = (s: Source) => [label(NAMES[s], s), gw(mw(s)), share(mw(s))];
  const group = (key: keyof typeof GROUP, value: number) => [label(GROUP[key], key), gw(value), share(value)];
  // The sources add up to the total. The groups count the same power again, so they sit apart.
  fillTable(table, ["Source", "GW", "Share"], [
    ...has([...RENEWABLE, "nuclear"]).map(line), ...has(FOSSIL).map(line), line("other"),
    ["Total generated", gw(mix.generation), percent(1)],
  ], ["Of that total", [group("low", mix.lowCarbon), group("fossil", mix.fossil)]]);
  table.querySelector("tbody tr:last-child")?.classList.add("group");
}

function label(name: string, color: string) {
  const out = document.createDocumentFragment();
  out.append(swatch(color), name);
  return out;
}
