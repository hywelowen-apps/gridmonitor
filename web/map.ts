import { findCountry } from "../src/countries.ts";
import { type Flow, type Flows, netFlows, PLACES } from "../src/flows.ts";
import type { Live } from "../src/model.ts";
import { formatTime, svg } from "./chart.ts";
import { arrow } from "./geometry.ts";
import { HEIGHT, POINTS, REST, SHAPES, WIDTH } from "./map-data.ts";
import { drawMix } from "./mix.ts";
import { $, fillTable, gw } from "./ui.ts";

/** Too small to tap reliably, so they get a larger invisible target. */
const SMALL = ["lu", "me", "mk", "mt", "ni", "si"];
/** On narrow screens, leave out the empty east so that countries are bigger. */
const NARROW = 800;
const IDS = Object.keys(PLACES).sort((a, b) => PLACES[a]!.localeCompare(PLACES[b]!));

type Get = <T>(path: string) => Promise<{ data: T; saved: boolean }>;

const shade = (net: number | undefined) =>
  net === undefined ? "b-part"
    : Math.abs(net) < 500 ? "b-even" : `b-${net < 0 ? "out" : "in"}${Math.abs(net) > 3000 ? 2 : 1}`;
const inWords = (net: number) => `${net < 0 ? "Net exports" : "Net imports"} ${gw(Math.abs(net))} GW`;
const ukTime = (ts: number) => formatTime(ts, 300, "Europe/London");

export function startMap(get: Get, openCountry: (code: string) => void) {
  const root = $("map"), panel = $("map-panel");
  const el = svg("svg", { role: "group", "aria-label": "Map of electricity flows. Use the arrow keys to move between countries and Enter to select one." });
  const arrows = svg("g", {}), codes = svg("g", {}), amounts = svg("g", {});
  el.append(svg("path", { class: "rest", d: REST }));

  let flows: Flow[] = [];
  /** Only for countries whose own report is in: any other total could be missing a border. */
  let net = new Map<string, number>();
  let picked: string | null = null;
  let request = 0;

  const places = new Map<string, SVGElement>();
  const labels = new Map<string, SVGElement>();
  for (const id of IDS) {
    const [x, y] = POINTS[id]!;
    const place = svg("g", { class: "place b-part", role: "button", tabindex: -1, "aria-pressed": "false" });
    place.append(svg("title", {}), svg("path", { d: SHAPES[id]! }));
    if (SMALL.includes(id)) place.append(svg("circle", { class: "hit", cx: x, cy: y, r: 15 }));
    place.addEventListener("click", (e) => { e.stopPropagation(); pick(picked === id ? null : id); });
    place.addEventListener("focus", () => rove(id));
    places.set(id, place);
    const code = svg("text", { class: "code", x, y });
    code.textContent = id.toUpperCase();
    labels.set(id, code);
    codes.append(code);
  }
  // Small countries go last, so that their targets lie on top of their neighbours.
  el.append(...[...IDS].sort((a, b) => Number(SMALL.includes(a)) - Number(SMALL.includes(b))).map((id) => places.get(id)!), arrows, codes, amounts);
  root.replaceChildren(el);

  /** The map is one stop for the Tab key; arrow keys move within it. */
  const rove = (id: string) => places.forEach((p, k) => p.setAttribute("tabindex", k === id ? "0" : "-1"));
  rove("gb");
  el.addEventListener("keydown", (e) => {
    const i = IDS.findIndex((id) => places.get(id) === e.target);
    if (i < 0) return;
    const move = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (move) places.get(IDS[(i + move + IDS.length) % IDS.length]!)!.focus();
    else if (e.key === "Enter" || e.key === " ") {
      pick(picked === IDS[i] ? null : IDS[i]!);
      if (picked) $("panel-title").focus({ preventScroll: true });
    } else return;
    e.preventDefault();
  });
  el.addEventListener("click", () => pick(null));
  const close = () => {
    const was = picked;
    pick(null);
    if (was) places.get(was)!.focus({ preventScroll: true });
  };
  $("panel-close").addEventListener("click", close);
  $("panel-more").addEventListener("click", () => {
    if (!picked) return;
    const code = picked;
    pick(null);
    openCountry(code);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picked) close(); });

  let width = 0;
  /** Sets the visible area. On narrow screens, a selection zooms in on it and its neighbours. */
  function frame(linked: Iterable<string> = picked ? neighbours(picked) : []) {
    if (!width) return;
    const narrow = width < 720;
    let x = 0, y = 0, across = narrow ? NARROW : WIDTH;
    const at = [...linked].map((id) => POINTS[id]!);
    if (narrow && at.length) {
      const xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
      const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
      across = Math.min(Math.max(right - left + 90, (bottom - top + 70) * NARROW / HEIGHT, 300), NARROW);
      const tall = across * HEIGHT / NARROW;
      x = Math.min(Math.max((left + right - across) / 2, 0), WIDTH - across);
      y = Math.min(Math.max((top + bottom - tall) / 2, 0), HEIGHT - tall);
    }
    el.setAttribute("viewBox", `${x} ${y} ${across} ${narrow ? across * HEIGHT / NARROW : HEIGHT}`);
    // Keeps text the same size on screen however far the map is scaled.
    el.style.setProperty("--unit", String(across / width));
    el.classList.toggle("small", narrow);
  }
  /** A place and everywhere it is exchanging power with. */
  const neighbours = (id: string) =>
    new Set([id, ...flows.filter((f) => f.mw >= 5 && (f.from === id || f.to === id)).flatMap((f) => [f.from, f.to])]);

  function draw() {
    el.classList.toggle("picked", picked !== null);
    const linked = picked ? neighbours(picked) : new Set<string>();
    frame(linked);
    arrows.replaceChildren();
    amounts.replaceChildren();
    for (const { from, to, mw } of flows) {
      if (mw < 5) continue; // would show as 0.00 GW
      const on = from === picked || to === picked;
      const a = POINTS[from]!, b = POINTS[to]!;
      const d = arrow(a, b, Math.min(1.5 + mw / 400, 12), 13);
      if (!d) continue;
      const shape = svg("path", { d, class: on ? "arrow on" : "arrow" });
      if (!on) { arrows.prepend(shape); continue; }
      arrows.append(shape);
      // Nearer the neighbour, where the arrows have spread apart.
      const along = from === picked ? 0.64 : 0.36;
      const amount = svg("text", { class: "amount", x: a[0] + (b[0] - a[0]) * along, y: a[1] + (b[1] - a[1]) * along });
      amount.textContent = gw(mw);
      amounts.append(amount);
    }
    for (const [id, place] of places) {
      const n = net.get(id);
      place.setAttribute("class", `place ${shade(n)}${id === picked ? " on" : ""}`);
      place.setAttribute("aria-pressed", String(id === picked));
      const text = `${PLACES[id]}: ${n === undefined ? "not all borders known" : inWords(n)}`;
      place.setAttribute("aria-label", text);
      place.querySelector("title")!.textContent = text;
      labels.get(id)!.classList.toggle("on", linked.has(id));
    }
  }

  function pick(id: string | null) {
    const changed = id !== picked;
    picked = id;
    draw();
    panel.hidden = !id;
    // On phones the panel covers the bottom of the screen, so bring the map above it.
    if (id && changed && getComputedStyle(panel).position === "fixed") root.scrollIntoView({ block: "start" });
    if (id) void fillPanel(id, changed);
  }

  async function fillPanel(id: string, changed: boolean) {
    const mine = ++request;
    const n = net.get(id);
    $("panel-title").textContent = PLACES[id]!;
    $("panel-net").textContent = n === undefined
      ? "Its own flow figures are not available, so this shows only what its neighbours report." : inWords(n);
    const country = findCountry(id);
    $("panel-more").hidden = !country;
    $("panel-more").textContent = `See all figures for ${PLACES[id]}`;
    if (changed) {
      $("panel-mix").hidden = true; // never leave one country's mix under another's name
      panel.scrollTop = 0;
      $("panel-note").textContent = country ? "Loading energy mix…" : "No energy mix is available for this country.";
    }
    if (!country) return;
    try {
      const { data } = await get<Live>(`/api/live?country=${id}`);
      if (mine !== request) return;
      $("panel-mix").hidden = !data.point;
      $("panel-note").textContent = data.point ? "" : "No energy mix has been collected yet.";
      if (!data.point) return;
      $("panel-at").textContent = formatTime(data.point.ts, 300, country.timeZone);
      drawMix($("panel-pie"), $("panel-table"), data.point, "now");
    } catch (err) {
      console.error(err);
      if (mine === request && $("panel-mix").hidden) $("panel-note").textContent = "⚠ Could not load the energy mix.";
    }
  }

  new ResizeObserver(() => {
    if (!root.clientWidth || root.clientWidth === width) return;
    width = root.clientWidth;
    frame();
  }).observe(root);
  draw();

  return {
    async refresh() {
      try {
        const { data, saved } = await get<Flows>("/api/flows");
        flows = data.flows.filter((f) => POINTS[f.from] && POINTS[f.to]);
        net = new Map([...netFlows(flows)].filter(([id]) => data.reported.includes(id)));
        const times = flows.map((f) => f.at);
        $("map-note").textContent = !flows.length ? "No flow data collected yet."
          : `${saved ? "⚠ Can’t connect, so these are saved figures. " : ""}Select a country to see its energy mix. Flows in GW, measured between ${ukTime(Math.min(...times))} and ${ukTime(Math.max(...times))} (UK time).`;
        fillTable($("flow-table"), ["From", "To", "GW", "Measured (UK time)"],
          flows.map((f) => [PLACES[f.from]!, PLACES[f.to]!, gw(f.mw), ukTime(f.at)]));
        draw();
        if (picked) void fillPanel(picked, false);
      } catch (err) {
        console.error(err);
        $("map-note").textContent = "⚠ Could not load the latest flows. Retrying shortly.";
      }
    },
  };
}
