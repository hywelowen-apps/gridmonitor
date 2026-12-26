import { findCountry } from "../src/countries.ts";
import { type Flow, type Flows, netFlows, PLACES } from "../src/flows.ts";
import type { Live } from "../src/model.ts";
import { formatTime, svg } from "./chart.ts";
import { arrow, type Box, clampView, type Extent, placeLabel, type View, type XY, zoomView } from "./geometry.ts";
import { HEIGHT, POINTS, REST, SHAPES, WIDTH } from "./map-data.ts";
import { drawMix } from "./mix.ts";
import { $, fillTable, gw, percent } from "./ui.ts";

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
/** Class for the arrow colour: how low-carbon the exporter's own generation is. */
const green = (share: number | undefined) =>
  share === undefined ? "gx" : share < 0.5 ? "g0" : share < 0.7 ? "g1" : share < 0.9 ? "g2" : "g3";
/** Without a selection, only flows this big show their number (MW). */
const BIG = 700, BIG_ON_PHONES = 1500;
/** These always show it, even if it has to overlap something. */
const BIGGEST = 2000;
/** How much the buttons and keys zoom by. */
const STEP = 1.5;
const ukTime = (ts: number) => formatTime(ts, 300, "Europe/London");

export function startMap(get: Get, openCountry: (code: string) => void) {
  const root = $("map"), panel = $("map-panel");
  const el = svg("svg", { role: "group", "aria-label": "Map of electricity flows. Use the arrow keys to move between countries, Enter to select one, and plus and minus to zoom." });
  const lines = svg("g", {}), codes = svg("g", {}), amounts = svg("g", {});
  el.append(svg("path", { class: "rest", d: REST }));

  let flows: Flow[] = [];
  /** Only for countries whose own report is in: any other total could be missing a border. */
  let net = new Map<string, number>();
  let lowCarbon: Record<string, number> = {};
  let picked: string | null = null;
  let unit = 1; // map units per screen pixel
  let width = 0; // of the map on screen, in pixels
  let view: View = { x: 0, y: 0, across: WIDTH };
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
  el.append(...[...IDS].sort((a, b) => Number(SMALL.includes(a)) - Number(SMALL.includes(b))).map((id) => places.get(id)!), lines, codes, amounts);
  root.replaceChildren(el);

  /** The map is one stop for the Tab key; arrow keys move within it. */
  const rove = (id: string) => places.forEach((p, k) => p.setAttribute("tabindex", k === id ? "0" : "-1"));
  rove("gb");
  el.addEventListener("keydown", (e) => {
    const i = IDS.findIndex((id) => places.get(id) === e.target);
    if (i < 0) return;
    const move = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (move) {
      const id = IDS[(i + move + IDS.length) % IDS.length]!;
      places.get(id)!.focus({ preventScroll: true });
      reveal(POINTS[id]!);
    } else if (e.key === "+" || e.key === "=") zoom(STEP);
    else if (e.key === "-") zoom(1 / STEP);
    else if (e.key === "0") home();
    else if (e.key === "Enter" || e.key === " ") {
      pick(picked === IDS[i] ? null : IDS[i]!);
      if (picked) $("panel-title").focus({ preventScroll: true });
    } else return;
    e.preventDefault();
  });
  el.addEventListener("click", () => pick(null));
  // The end of a drag also counts as a click; ignore it before any country sees it.
  el.addEventListener("click", (e) => { if (dragged) { e.stopPropagation(); dragged = false; } }, { capture: true });
  const close = () => {
    const was = picked;
    pick(null);
    if (was) places.get(was)!.focus({ preventScroll: true });
    if (root.getBoundingClientRect().top < 0) showMap(); // closed from further down the panel
  };
  $("panel-close").addEventListener("click", close);
  $("panel-more").addEventListener("click", () => {
    if (!picked) return;
    const code = picked;
    pick(null);
    openCountry(code);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picked) close(); });

  // ---- What is visible

  const isNarrow = () => width < 720;
  /** A phone on its side, where the panel sits beside the map: the same condition as in style.css. */
  const sideways = matchMedia("(max-height: 500px) and (min-width: 600px)");
  const extent = (): Extent => ({ width: WIDTH, height: HEIGHT, widest: isNarrow() && !sideways.matches ? NARROW : WIDTH });
  const tall = () => (view.across * HEIGHT) / extent().widest;

  /** Changes the visible area. `byHand` is false for the views the map chooses itself. */
  function look(next: View, byHand = true) {
    if (!width) return;
    const { widest } = extent();
    view = clampView(next, extent());
    const before = unit;
    unit = view.across / width;
    const zoomed = view.across < widest * 0.999;
    el.setAttribute("viewBox", `${view.x} ${view.y} ${view.across} ${tall()}`);
    // Keeps text and lines the same size on screen however far the map is scaled.
    el.style.setProperty("--unit", String(unit));
    el.classList.toggle("small", unit > 1.5);
    // By default, a finger on the map scrolls the page; once zoomed in by hand, it moves the map.
    el.classList.toggle("movable", zoomed && byHand);
    $("zoom-reset").hidden = !byHand || !(zoomed || view.x > 0);
    $<HTMLButtonElement>("zoom-out").disabled = !zoomed;
    $<HTMLButtonElement>("zoom-in").disabled = zoomView(view, STEP, middle(), extent()).across === view.across;
    if (unit !== before) redrawSoon();
  }

  /** The whole map or, on narrow screens, the selected country and its neighbours. */
  function home() {
    const { widest } = extent();
    const at = isNarrow() && picked ? [...neighbours(picked)].map((id) => POINTS[id]!) : [];
    if (!at.length) return look({ x: 0, y: 0, across: widest }, false);
    const xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const across = Math.min(Math.max(right - left + 90, ((bottom - top + 70) * widest) / HEIGHT, 300), widest);
    look({ x: (left + right - across) / 2, y: (top + bottom - (across * HEIGHT) / widest) / 2, across }, false);
  }

  const middle = (): XY => [view.x + view.across / 2, view.y + tall() / 2];
  const zoom = (factor: number, at = middle()) => look(zoomView(view, factor, at, extent()));
  /** Moves the map if a point is out of sight. */
  function reveal([x, y]: XY) {
    if (x > view.x && x < view.x + view.across && y > view.y && y < view.y + tall()) return;
    look({ ...view, x: x - view.across / 2, y: y - tall() / 2 });
  }

  let waiting = false;
  function redrawSoon() {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; draw(); });
  }

  $("zoom-in").addEventListener("click", () => zoom(STEP));
  $("zoom-out").addEventListener("click", () => zoom(1 / STEP));
  $("zoom-reset").addEventListener("click", () => {
    home();
    $("zoom-in").focus({ preventScroll: true }); // the reset button has just gone
  });
  el.addEventListener("wheel", (e) => {
    const before = view.across;
    const box = el.getBoundingClientRect();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    // Pinching a trackpad arrives as a wheel with ctrl held, in much smaller steps.
    const factor = Math.exp(-Math.min(Math.max(pixels, -200), 200) * (e.ctrlKey ? 0.01 : 0.0018));
    zoom(factor, [view.x + (e.clientX - box.left) * unit, view.y + (e.clientY - box.top) * unit]);
    // Once zoomed right out, let the wheel scroll the page as usual.
    if (view.across !== before || e.ctrlKey) e.preventDefault();
  }, { passive: false });

  let drag: { id: number; x: number; y: number; from: View } | null = null;
  let dragged = false;
  el.addEventListener("pointerdown", (e) => {
    dragged = false;
    if (!e.isPrimary || e.button !== 0) return;
    if (e.pointerType === "touch" && !el.classList.contains("movable")) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view };
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!dragged) {
      if (Math.hypot(dx, dy) < 5) return; // still a click
      dragged = true;
      el.setPointerCapture(e.pointerId);
      el.classList.add("dragging");
    }
    look({ x: drag.from.x - dx * unit, y: drag.from.y - dy * unit, across: view.across });
  });
  const drop = () => { drag = null; el.classList.remove("dragging"); };
  for (const end of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(end, drop);

  /** A place and everywhere it is exchanging power with. */
  const neighbours = (id: string) =>
    new Set([id, ...flows.filter((f) => f.mw >= 5 && (f.from === id || f.to === id)).flatMap((f) => [f.from, f.to])]);

  function draw() {
    el.classList.toggle("picked", picked !== null);
    const linked = picked ? neighbours(picked) : new Set<string>();
    lines.replaceChildren();
    amounts.replaceChildren();
    const small = el.classList.contains("small");
    const scale = Math.min(unit, 1.7); // keep arrows visible when the map is small
    el.style.setProperty("--scale", String(scale));
    places.forEach((p) => p.querySelector(".hit")?.setAttribute("r", String(Math.min(15, 14 * unit))));
    const now = performance.now() / 1000;
    const least = (small ? BIG_ON_PHONES : BIG) * (view.across / extent().widest); // zooming in shows more numbers
    const shown = flows.filter((f) => f.mw >= 5); // less would read 0.00 GW
    const taken: Box[] = IDS.filter((id) => linked.has(id) || (!small && !picked))
      .map((id) => ({ x: POINTS[id]![0], y: POINTS[id]![1], w: 20 * unit, h: 13 * unit }));
    const isOn = (f: Flow) => f.from === picked || f.to === picked;
    const widthOf = (mw: number) => Math.min(1.5 + mw / 450, 9) * scale;
    // Selected flows are drawn last, on top.
    for (const f of [...shown].sort((a, b) => Number(isOn(a)) - Number(isOn(b)))) {
      const a = POINTS[f.from]!, b = POINTS[f.to]!, thick = widthOf(f.mw);
      const { line, barbs } = arrow(a, b, thick, 12 * scale, scale);
      const group = svg("g", { class: `flow ${green(lowCarbon[f.from])}${isOn(f) ? " on" : ""}` });
      const pulse = svg("path", { class: "pulse", d: line, "stroke-width": thick * 0.55 });
      // Bigger flows run a little faster.
      const seconds = 3.4 - Math.min(f.mw / 2000, 1.6);
      pulse.style.animationDuration = `${seconds}s`;
      pulse.style.animationDelay = `${-(now % seconds)}s`; // carry on from where the last drawing was
      group.append(
        svg("path", { class: "line", d: line, "stroke-width": thick }), pulse,
        svg("path", { class: "barbs", d: barbs, "stroke-width": Math.min(1.6 * scale + thick * 0.2, 3.2 * scale) }),
      );
      lines.append(group);
      if (!picked || isOn(f)) taken.push({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, w: thick + 8, h: thick + 8 });
    }
    // Biggest first, so that they get the best positions.
    for (const f of shown) {
      const on = isOn(f);
      if (picked ? !on : f.mw < least) continue;
      const words = picked ? gw(f.mw) : (f.mw / 1000).toFixed(1);
      const size = (picked ? (small ? 13 : 15) : small ? 11 : 13) * unit;
      const w = words.length * size * 0.58 + 9 * unit, h = size * 1.45;
      // On the far side of the arrowhead from the selection, where the lines have spread apart.
      const along = f.to === picked ? [0.3, 0.24, 0.36, 0.18, 0.5] : [0.7, 0.76, 0.64, 0.82, 0.5, 0.36, 0.28];
      const box = placeLabel(POINTS[f.from]!, POINTS[f.to]!, w, h, widthOf(f.mw) + 2 * unit, along, taken, on || f.mw > BIGGEST);
      if (!box) continue;
      taken.push(box);
      const label = svg("g", { class: `amount ${green(lowCarbon[f.from])}`, "font-size": size });
      const text = svg("text", { x: box.x, y: box.y });
      text.textContent = words;
      label.append(svg("rect", { x: box.x - w / 2, y: box.y - h / 2, width: w, height: h, rx: 4 * unit, "stroke-width": 1.5 * unit }), text);
      amounts.append(label);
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

  /** On phones the panel is part of the page, so scroll until the map is at the top with the panel by it. */
  function showMap() {
    if (getComputedStyle(panel).position === "absolute") return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Beside the panel the map is sticky, so its own position does not say where the row starts.
    const top = sideways.matches && picked ? panel : root;
    top.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }

  function pick(id: string | null) {
    const changed = id !== picked;
    picked = id;
    if (changed && isNarrow()) home();
    draw();
    panel.hidden = !id;
    if (id && changed) showMap();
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
      panel.scrollTop = 0; // on large screens it scrolls by itself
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
    home();
    draw(); // numbers are placed according to the size of the map
  }).observe(root);
  draw();

  return {
    /** Closes the panel and zooms out, for when the map is left. */
    reset() { pick(null); home(); },
    async refresh() {
      try {
        const { data, saved } = await get<Flows>("/api/flows");
        flows = data.flows.filter((f) => POINTS[f.from] && POINTS[f.to]);
        lowCarbon = data.lowCarbon ?? {}; // missing from copies saved by an older version
        net = new Map([...netFlows(flows)].filter(([id]) => data.reported.includes(id)));
        const times = flows.map((f) => f.at);
        $("map-note").textContent = !flows.length ? "No flow data collected yet."
          : `${saved ? "⚠ Can’t connect, so these are saved figures. " : ""}Select a country to see its flows and energy mix. Figures are in GW, measured between ${ukTime(Math.min(...times))} and ${ukTime(Math.max(...times))} (UK time).`;
        fillTable($("flow-table"), ["From", "To", "GW", "Exporter’s low-carbon share", "Measured (UK time)"],
          flows.map((f) => [PLACES[f.from]!, PLACES[f.to]!, gw(f.mw), lowCarbon[f.from] === undefined ? "–" : percent(lowCarbon[f.from]!), ukTime(f.at)]));
        draw();
        if (picked) void fillPanel(picked, false);
      } catch (err) {
        console.error(err);
        $("map-note").textContent = "⚠ Could not load the latest flows. Retrying shortly.";
      }
    },
  };
}
