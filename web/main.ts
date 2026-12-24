import { type History, type Live, type Point, type Range, SOURCES, type Source, total } from "../src/model.ts";
import { drawChart, formatTime, type Row } from "./chart.ts";

const NAMES: Record<Source, string> = {
  wind: "Wind", gas: "Gas", hydro: "Hydro", solar: "Solar", biomass: "Biomass",
  nuclear: "Nuclear", imports: "Net imports", other: "Storage & other",
};
const LINKS: Record<string, string> = {
  INTFR: "France (IFA)", INTIFA2: "France (IFA2)", INTELEC: "France (ElecLink)", INTNED: "Netherlands (BritNed)",
  INTNEM: "Belgium (Nemo)", INTNSL: "Norway (North Sea Link)", INTVKL: "Denmark (Viking)",
  INTIRL: "Northern Ireland (Moyle)", INTEW: "Ireland (East–West)", INTGRNL: "Ireland (Greenlink)",
};

const $ = (id: string) => document.getElementById(id)!;
const gw = (mw: number | null) => (mw === null ? "–" : (mw / 1000).toFixed(2).replace(/^-(?=0\.00$)/, "").replace("-", "−"));
const pounds = (v: number) => `${v < 0 ? "−" : ""}£${Math.abs(v).toFixed(2)}`;
const clock = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });

function swatch(s: Source) {
  const el = document.createElement("span");
  el.className = "swatch";
  el.style.background = `var(--${s})`;
  return el;
}

function fillTable(id: string, head: string[], rows: (string | Node)[][]) {
  const line = (cells: (string | Node)[], header: boolean) => {
    const tr = document.createElement("tr");
    cells.forEach((c, i) => {
      const cell = document.createElement(header || i === 0 ? "th" : "td");
      cell.scope = header ? "col" : i === 0 ? "row" : "";
      cell.append(c);
      tr.append(cell);
    });
    return tr;
  };
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  thead.append(line(head, true));
  tbody.append(...rows.map((r) => line(r, false)));
  $(id).replaceChildren(thead, tbody);
}

/** `saved` means the service worker could not reach the server and used its last copy. */
async function get<T>(path: string): Promise<{ data: T; saved: boolean }> {
  // no-store because Cloudflare lengthens the browser cache time; the Worker still caches for a minute.
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return { data: (await res.json()) as T, saved: res.headers.has("X-Saved-Copy") };
}

function showLive({ data: d, saved }: { data: Live; saved: boolean }) {
  const p = d.point;
  if (!p) {
    $("updated").textContent = "No data collected yet";
    return;
  }
  const stale = Date.now() / 1000 - p.ts > 1800;
  $("updated").textContent = `${saved ? "⚠ Can’t connect. Last reading" : stale ? "⚠ Data is delayed. Last reading" : "Updated"} ${formatTime(p.ts, 300)}`;
  $("updated").classList.toggle("stale", saved || stale);
  const sum = total(p);
  $("demand").textContent = `${(sum / 1000).toFixed(1)} GW`;
  $("price").textContent = d.price ? `${pounds(d.price.value)}/MWh` : "–";
  $("price-at").textContent = d.price ? `Half-hour from ${clock(d.price.ts)}` : "";
  $("carbon").textContent = d.carbon ? `${Math.round(d.carbon.value)} g/kWh` : "–";
  $("carbon-at").textContent = d.carbon ? `Half-hour from ${clock(d.carbon.ts)}` : "";
  $("frequency").textContent = d.frequency === null ? "–" : `${d.frequency.toFixed(2)} Hz`;

  const sources = [...SOURCES].sort((a, b) => (p[b] ?? 0) - (p[a] ?? 0));
  fillTable("mix", ["Source", "GW", "Share"], sources.map((s) => {
    const name = document.createDocumentFragment();
    name.append(swatch(s), NAMES[s]);
    const v = p[s];
    return [name, gw(v), v === null ? "–" : `${((100 * v) / sum).toFixed(1).replace("-", "−")}%`];
  }));
  const links = Object.entries(d.links).sort((a, b) => b[1] - a[1]);
  fillTable("links", ["Link", "GW", ""], links.map(([code, mw]) =>
    [LINKS[code] ?? code, gw(Math.abs(mw)), mw > 0 ? "Importing" : mw < 0 ? "Exporting" : "Idle"]));
}

let shown: History | null = null;

function render() {
  if (!shown) return;
  const { points, step, range } = shown;
  const one = (v: number | null, label: string, f: (n: number) => string): Row[] =>
    [{ label, value: v === null ? "–" : f(v), color: "var(--wind)" }];
  drawChart($("chart-mix"), points, step, {
    kind: "stack", height: 340, label: `Generation by source over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => [
      { label: "Demand", value: gw(total(p)) },
      ...[...SOURCES].reverse().map((s) => ({ label: NAMES[s], value: gw(p[s]), color: `var(--${s})` })),
    ],
  });
  // Price and carbon are half-hourly, so on the 5-minute series use one point per period.
  const slow = step === 300 ? points.filter((p) => p.ts % 1800 === 0) : points;
  drawChart($("chart-price"), slow, step, {
    kind: "price", height: 200, label: `Price over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => one(p.price, "per MWh", pounds),
  });
  drawChart($("chart-carbon"), slow, step, {
    kind: "carbon", height: 200, label: `Carbon intensity over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => one(p.carbon, "g/kWh", (n) => String(Math.round(n))),
  });
  fillTable("data", ["Time", "Demand", ...SOURCES.map((s) => NAMES[s]), "£/MWh", "g/kWh"], [...points].reverse().map((p) => [
    formatTime(p.ts, step), gw(total(p)), ...SOURCES.map((s) => gw(p[s])),
    p.price === null ? "–" : p.price.toFixed(2).replace("-", "−"), p.carbon === null ? "–" : String(Math.round(p.carbon)),
  ]));
}

const fromHash = (): Range => {
  const h = location.hash.slice(1);
  return h === "week" || h === "year" ? h : "day";
};

let request = 0;
async function loadHistory() {
  const range = fromHash();
  const id = ++request;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-range]")) {
    b.setAttribute("aria-pressed", String(b.dataset.range === range));
  }
  $("charts").classList.add("loading");
  try {
    const { data } = await get<History>(`/api/history?range=${range}`);
    if (id !== request) return; // a newer selection has replaced this one
    shown = data;
    $("charts").hidden = false;
    $("history-note").hidden = true;
    render();
  } catch (err) {
    if (id !== request) return;
    console.error(err);
    // Never leave another range's charts under this button.
    $("charts").hidden = shown?.range !== range;
    $("history-note").textContent = "⚠ Could not load the latest charts. Retrying shortly.";
    $("history-note").hidden = false;
  }
  $("charts").classList.remove("loading");
}

function fail(err: unknown) {
  console.error(err);
  $("updated").textContent = "⚠ Could not load the latest data. Retrying shortly.";
  $("updated").classList.add("stale");
}

const refresh = () => {
  get<Live>("/api/live").then(showLive).catch(fail);
  void loadHistory();
};

for (const s of SOURCES) {
  const item = document.createElement("span");
  item.append(swatch(s), NAMES[s]);
  $("legend").append(item);
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-range]")) {
  b.addEventListener("click", () => { location.hash = b.dataset.range!; });
}
addEventListener("hashchange", () => void loadHistory());
$("copyright-year").textContent = String(new Date().getFullYear());

let width = 0;
new ResizeObserver(() => {
  if ($("charts").clientWidth === width) return;
  width = $("charts").clientWidth;
  render();
}).observe($("charts"));

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 60_000 * 2.5);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
addEventListener("online", refresh);

/** Once the service worker is in charge, loads every range so they are all there when offline. */
const saveForOffline = () => {
  for (const path of ["/api/live", ...["day", "week", "year"].map((r) => `/api/history?range=${r}`)]) get(path).catch(console.error);
};
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  if (navigator.serviceWorker.controller) saveForOffline();
  else navigator.serviceWorker.addEventListener("controllerchange", saveForOffline, { once: true });
  navigator.serviceWorker.register("/sw.js").catch(console.error);
}
