import { DAY, type Point, type Range, SOURCES } from "../src/model.ts";
import { niceTicks, segments, stack } from "./geometry.ts";

const NS = "http://www.w3.org/2000/svg";
const PAD = { top: 10, right: 8, bottom: 26, left: 40 };

export interface Row { label: string; value: string; color?: string }
export interface Spec {
  height: number;
  range: Range;
  timeZone: string;
  label: string;
  /** "stack" draws the generation mix in GW; otherwise a line of one field. */
  kind: "stack" | "price" | "carbon";
  readout: (p: Point) => Row[];
}

export const svg = (name: string, attrs: Record<string, string | number>) => {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

/** Daily figures are for UTC days; everything else is shown in the country's own time. */
const zone = (step: number, timeZone: string) => (step === DAY ? "UTC" : timeZone);
export const formatTime = (ts: number, step: number, timeZone: string) =>
  new Date(ts * 1000).toLocaleString("en-GB", {
    timeZone: zone(step, timeZone), day: "numeric", month: "short",
    ...(step === DAY ? { year: "numeric" } : { weekday: "short", hour: "2-digit", minute: "2-digit" }),
  });

/** Tick positions at local-time boundaries: every 3 hours, each midnight, or each month. */
function timeTicks(from: number, to: number, step: number, range: Range, timeZone: string): { ts: number; text: string }[] {
  const out: { ts: number; text: string }[] = [];
  const part = (ts: number, o: Intl.DateTimeFormatOptions) =>
    new Date(ts * 1000).toLocaleString("en-GB", { timeZone: zone(step, timeZone), ...o });
  const unit = step === DAY ? DAY : 3600;
  for (let ts = Math.ceil(from / unit) * unit; ts <= to; ts += unit) {
    if (step === DAY) {
      if (part(ts, { day: "numeric" }) === "1") out.push({ ts, text: part(ts, { month: "short" }) });
      continue;
    }
    const hour = Number(part(ts, { hour: "2-digit", hourCycle: "h23" }));
    if (range === "day" && hour % 3 === 0) out.push({ ts, text: `${String(hour).padStart(2, "0")}:00` });
    if (range === "week" && hour === 0) out.push({ ts, text: part(ts, { weekday: "short", day: "numeric" }) });
  }
  return out;
}

export function drawChart(root: HTMLElement, all: Point[], step: number, spec: Spec) {
  const { kind } = spec;
  const points = kind === "stack" ? all : all.filter((p) => p[kind] !== null);
  root.replaceChildren();
  if (points.length < 2) {
    root.textContent = "Not enough data collected yet.";
    return;
  }
  const width = Math.max(root.clientWidth, 260);
  const { height } = spec;
  const el = svg("svg", { viewBox: `0 0 ${width} ${height}`, height, tabindex: 0, role: "img", "aria-label": spec.label });

  const stacked = kind === "stack" ? stack(points) : null;
  const values = kind === "stack" ? [] : points.map((p) => p[kind]!);
  const scale = stacked ? 1000 : 1; // MW -> GW
  const ticks = niceTicks((stacked ? stacked.min : Math.min(0, ...values)) / scale, (stacked ? stacked.max : Math.max(...values)) / scale);
  const lo = ticks[0]!;
  const hi = ticks.at(-1)!;
  const t0 = points[0]!.ts;
  const t1 = points.at(-1)!.ts;
  const x = (ts: number) => PAD.left + ((ts - t0) / (t1 - t0)) * (width - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + ((hi - v / scale) / (hi - lo)) * (height - PAD.top - PAD.bottom);
  const at = (i: number, v: number) => `${x(points[i]!.ts).toFixed(1)},${y(v).toFixed(1)}`;

  for (const t of ticks) {
    el.append(svg("line", { x1: PAD.left, x2: width - PAD.right, y1: y(t * scale), y2: y(t * scale), stroke: "var(--grid)" }));
    const text = svg("text", { x: PAD.left - 8, y: y(t * scale) + 4, "text-anchor": "end" });
    text.textContent = String(t);
    el.append(text);
  }
  let lastLabel = -Infinity;
  for (const t of timeTicks(t0, t1, step, spec.range, spec.timeZone)) {
    if (x(t.ts) - lastLabel < 46 || x(t.ts) > width - 18) continue;
    lastLabel = x(t.ts);
    const text = svg("text", { x: lastLabel, y: height - 6, "text-anchor": "middle" });
    text.textContent = t.text;
    el.append(text);
  }

  const parts = segments(points.map((p) => p.ts), Math.max(step, kind === "stack" ? 0 : 1800));
  if (stacked) {
    for (const bands of [stacked.up, stacked.down]) {
      for (const s of SOURCES) {
        if (bands[s].every(([a, b]) => a === b)) continue;
        const d = parts.map((idx) => {
          const top = idx.map((i) => at(i, bands[s][i]![1]));
          const bottom = idx.map((i) => at(i, bands[s][i]![0])).reverse();
          return `M${[...top, ...bottom].join("L")}Z`;
        }).join("");
        el.append(svg("path", { d, fill: `var(--${s})`, stroke: "var(--surface)", "stroke-width": step === DAY ? 0.4 : 1, "stroke-linejoin": "round" }));
      }
    }
  } else {
    const d = parts.map((idx) => `M${idx.map((i) => at(i, values[i]!)).join("L")}`).join("");
    el.append(svg("path", { d, fill: "none", stroke: "var(--wind)", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  }
  el.append(svg("line", { x1: PAD.left, x2: width - PAD.right, y1: y(0), y2: y(0), stroke: "var(--axis)" }));

  // Hover and keyboard readout.
  const cross = svg("line", { y1: PAD.top, y2: height - PAD.bottom, stroke: "var(--ink)", visibility: "hidden" });
  const dot = svg("circle", { r: 4, fill: "var(--wind)", stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" });
  el.append(cross, dot);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  tip.setAttribute("aria-live", "polite");
  root.append(el, tip);

  let current = points.length - 1;
  const show = (i: number) => {
    current = Math.min(Math.max(i, 0), points.length - 1);
    const p = points[current]!;
    const px = x(p.ts);
    cross.setAttribute("x1", String(px));
    cross.setAttribute("x2", String(px));
    cross.setAttribute("visibility", "visible");
    if (kind !== "stack") {
      dot.setAttribute("cx", String(px));
      dot.setAttribute("cy", String(y(p[kind]!)));
      dot.setAttribute("visibility", "visible");
    }
    const heading = document.createElement("p");
    heading.textContent = formatTime(p.ts, step, spec.timeZone);
    tip.replaceChildren(heading, ...spec.readout(p).map((r) => {
      const row = document.createElement("div");
      const key = document.createElement("i");
      if (r.color) key.style.background = r.color;
      const value = document.createElement("b");
      value.textContent = r.value;
      const label = document.createElement("span");
      label.textContent = r.label;
      row.append(key, value, label);
      return row;
    }));
    tip.hidden = false;
    const left = px + 12 + tip.offsetWidth > width ? px - 12 - tip.offsetWidth : px + 12;
    tip.style.transform = `translate(${Math.max(0, left)}px, ${PAD.top}px)`;
  };
  const hide = () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
  };
  const track = (e: PointerEvent) => {
    const ts = t0 + ((e.clientX - el.getBoundingClientRect().left - PAD.left) / (width - PAD.left - PAD.right)) * (t1 - t0);
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(points[best]!.ts - ts)) best = i; });
    show(best);
  };
  el.addEventListener("pointermove", track);
  el.addEventListener("pointerdown", track);
  // A finger lifting also "leaves", so after a tap keep the readout until the next tap elsewhere.
  el.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") return hide();
    const away = (tap: PointerEvent) => {
      if (el.isConnected && el.contains(tap.target as Node)) return;
      hide();
      document.removeEventListener("pointerdown", away);
    };
    document.addEventListener("pointerdown", away);
  });
  el.addEventListener("focus", () => { if (el.matches(":focus-visible")) show(current); });
  el.addEventListener("blur", hide);
  el.addEventListener("keydown", (e) => {
    const jump = e.shiftKey ? 12 : 1;
    const to = { ArrowLeft: current - jump, ArrowRight: current + jump, Home: 0, End: points.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    show(to);
  });
}
