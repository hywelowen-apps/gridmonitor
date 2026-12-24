import { type Country, EUROPE, findCountry, GB } from "../src/countries.ts";
import { average, type History, type Live, type Range, SOURCES, total } from "../src/model.ts";
import { drawChart, formatTime, type Row } from "./chart.ts";
import { startMap } from "./map.ts";
import { drawMix } from "./mix.ts";
import { startTheme } from "./theme.ts";
import { $, fillTable, gw, money, NAMES, swatch } from "./ui.ts";

const LINKS: Record<string, string> = {
  "Czech Republic": "Czechia",
  INTFR: "France (IFA)", INTIFA2: "France (IFA2)", INTELEC: "France (ElecLink)", INTNED: "Netherlands (BritNed)",
  INTNEM: "Belgium (Nemo)", INTNSL: "Norway (North Sea Link)", INTVKL: "Denmark (Viking)",
  INTIRL: "Northern Ireland (Moyle)", INTEW: "Ireland (East–West)", INTGRNL: "Ireland (Greenlink)",
};

/** The page address holds what is shown: a country such as #fr/week, or #europe for the map. */
const onEurope = () => location.hash === "#europe";
function fromHash(): { country: Country; range: Range } {
  const parts = location.hash.slice(1).split("/");
  const range = parts.find((p): p is Range => p === "day" || p === "week" || p === "year") ?? "day";
  return { country: findCountry(parts[0]) ?? GB, range };
}
let { country, range } = fromHash();
const symbol = () => (country === GB ? "£" : "€");

/** `saved` means the service worker could not reach the server and used its last copy. */
async function get<T>(path: string): Promise<{ data: T; saved: boolean }> {
  // no-store because Cloudflare lengthens the browser cache time; the Worker still caches for a minute.
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return { data: (await res.json()) as T, saved: res.headers.has("X-Saved-Copy") };
}

/** Shows either the country or the map. */
function showView() {
  const europe = onEurope();
  document.title = `${europe ? "Power flows" : country.name} – European Electricity Grid Monitor`;
  $("europe-view").hidden = !europe;
  $("country-view").hidden = europe;
  for (const el of document.querySelectorAll<HTMLElement>("[data-view]")) el.hidden = (el.dataset.view === "europe") !== europe;
  $("to-country").textContent = `← ${country.name}`;
  $<HTMLAnchorElement>("to-country").href = `#${country.code}/${range}`;
}

function showCountry() {
  $("now").hidden = $("history").hidden = true; // never leave one country's figures under another's name
  $("updated").textContent = "Loading…";
  $("updated").classList.remove("stale");
  $<HTMLSelectElement>("country").value = country.code;
  $("price-unit").textContent = `${symbol()}/MWh${country.priceZone ? `, ${country.priceZone}` : ""}`;
  for (const el of document.querySelectorAll<HTMLElement>("[data-for]")) el.hidden = (el.dataset.for === GB.code) !== (country === GB);
  $("price-credit").textContent = country.smard !== undefined
    ? "Day-ahead prices from Bundesnetzagentur | SMARD.de (CC BY 4.0)."
    : country.code === "es" ? "Day-ahead prices from Red Eléctrica (REData)." : "No openly licensed price data for this country.";
}

function showLive({ data: d, saved }: { data: Live; saved: boolean }) {
  const p = d.point;
  if (!p) {
    $("updated").textContent = "No data collected yet";
    return;
  }
  $("now").hidden = false;
  const zone = country.timeZone;
  const clock = (ts: number) =>
    new Date(ts * 1000).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  const stale = Date.now() / 1000 - p.ts > (country === GB ? 1800 : 43200);
  $("updated").textContent = `${saved ? "⚠ Can’t connect. Last reading" : stale ? "⚠ Data is delayed. Last reading" : country === GB ? "Updated" : "Latest figures:"} ${formatTime(p.ts, 300, zone)}`;
  $("updated").classList.toggle("stale", saved || stale);
  const at = (ts: number) => `${country === GB ? "Half-hour from" : "From"} ${clock(ts)}`;
  $("demand").textContent = `${(total(p) / 1000).toFixed(1)} GW`;
  $("price").textContent = d.price ? `${money(d.price.value, symbol())}/MWh` : "–";
  $("price-at").textContent = d.price ? `${at(d.price.ts)}${country.priceZone ? `, ${country.priceZone}` : ""}` : "Not available";
  $("carbon").textContent = d.carbon ? `${Math.round(d.carbon.value)} g/kWh` : "–";
  $("carbon-at").textContent = d.carbon ? (country === GB ? at(d.carbon.ts) : "Estimated from the mix") : "";
  const imports = p.imports ?? 0;
  if (country === GB) {
    $("fourth-label").textContent = "Frequency";
    $("fourth").textContent = d.frequency === null ? "–" : `${d.frequency.toFixed(2)} Hz`;
    $("fourth-note").textContent = "Target 50 Hz";
  } else {
    $("fourth-label").textContent = imports < 0 ? "Net exports" : "Net imports";
    $("fourth").textContent = p.imports === null ? "–" : `${(Math.abs(imports) / 1000).toFixed(1)} GW`;
    $("fourth-note").textContent = "Across all borders";
  }

  drawMix($("mix-pie"), $("mix"), p, "now");
  fillTable($("balance"), ["", "GW"], [
    ["Generated", gw(total(p) - imports - (p.storage ?? 0))],
    ...(p.storage === null ? [] : [[p.storage < 0 ? "Going into storage" : "From storage", gw(p.storage)]]),
    [imports < 0 ? "Net exports" : "Net imports", gw(p.imports)],
    ["Demand", gw(total(p))],
  ]);
  $("balance").querySelector("tbody tr:last-child")?.classList.add("group");
  $("links-at").textContent = d.linksAt ? `at ${clock(d.linksAt)}` : "";
  const links = Object.entries(d.links).sort((a, b) => b[1] - a[1]);
  fillTable($("links"), [country === GB ? "Link" : "Neighbour", "GW", ""], links.map(([code, mw]) =>
    [LINKS[code] ?? code, gw(Math.abs(mw)), mw > 0 ? "Importing" : mw < 0 ? "Exporting" : "Idle"]));
}

let shown: (History & { country: Country }) | null = null;

function render() {
  if (!shown) return;
  const { points, step, range } = shown;
  const base = { range, timeZone: country.timeZone };
  const sources = SOURCES.filter((s) => points.some((p) => p[s] !== null));
  $("mix-range").textContent = `over the past ${range}`;
  drawMix($("history-pie"), $("history-mix"), average(points), `over the past ${range}`);
  $("legend").replaceChildren(...sources.map((s) => {
    const item = document.createElement("span");
    item.append(swatch(s), NAMES[s]);
    return item;
  }));
  const one = (v: number | null, label: string, f: (n: number) => string): Row[] =>
    [{ label, value: v === null ? "–" : f(v), color: "var(--wind)" }];
  drawChart($("chart-mix"), points, step, {
    ...base, kind: "stack", height: 340, label: `Generation by source over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => [
      { label: "Demand", value: gw(total(p)) },
      ...[...sources].reverse().map((s) => ({ label: NAMES[s], value: gw(p[s]), color: `var(--${s})` })),
    ],
  });
  // Price and carbon are half-hourly, so on the 5-minute series use one point per period.
  const slow = step === 300 ? points.filter((p) => p.ts % 1800 === 0) : points;
  $("price-card").hidden = !points.some((p) => p.price !== null);
  if (!$("price-card").hidden) drawChart($("chart-price"), slow, step, {
    ...base, kind: "price", height: 200, label: `Price over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => one(p.price, "per MWh", (n) => money(n, symbol())),
  });
  drawChart($("chart-carbon"), slow, step, {
    ...base, kind: "carbon", height: 200, label: `Carbon intensity over the past ${range}. Use the arrow keys to read values.`,
    readout: (p) => one(p.carbon, "g/kWh", (n) => String(Math.round(n))),
  });
  fillTable($("data"), ["Time", "Demand", ...sources.map((s) => NAMES[s]), `${symbol()}/MWh`, "g/kWh"], [...points].reverse().map((p) => [
    formatTime(p.ts, step, country.timeZone), gw(total(p)), ...sources.map((s) => gw(p[s])),
    p.price === null ? "–" : p.price.toFixed(2).replace("-", "−"), p.carbon === null ? "–" : String(Math.round(p.carbon)),
  ]));
}

let request = 0;
async function loadHistory() {
  const id = ++request;
  const wanted = { country, range };
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-range]")) {
    b.setAttribute("aria-pressed", String(b.dataset.range === range));
  }
  $("charts").classList.add("loading");
  try {
    const { data } = await get<History>(`/api/history?country=${country.code}&range=${range}`);
    if (id !== request) return; // a newer selection has replaced this one
    shown = { ...data, country: wanted.country };
    $("history").hidden = false;
    $("charts").hidden = false;
    $("history-note").hidden = true;
    render();
  } catch (err) {
    if (id !== request) return;
    console.error(err);
    // Never leave another range's charts under this button.
    $("history").hidden = false;
    $("charts").hidden = shown?.range !== wanted.range || shown.country !== wanted.country;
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

function loadLive() {
  const wanted = country;
  const current = <T>(then: (value: T) => void) => (value: T) => { if (country === wanted) then(value); };
  get<Live>(`/api/live?country=${wanted.code}`).then(current(showLive)).catch(current(fail));
}
const refresh = () => {
  if (onEurope()) {
    void map.refresh();
    return;
  }
  loadLive();
  void loadHistory();
};

const goTo = (code: string, r: Range) => { location.hash = `${code}/${r}`; };
for (const c of [GB, ...EUROPE]) $("country").append(new Option(c.name, c.code));
$("country").addEventListener("change", () => goTo($<HTMLSelectElement>("country").value, range));
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-range]")) {
  b.addEventListener("click", () => goTo(country.code, b.dataset.range as Range));
}
let wasEurope = onEurope();
let loaded = !wasEurope;
addEventListener("hashchange", () => {
  const europe = onEurope(), switched = europe !== wasEurope, before = country;
  wasEurope = europe;
  if (!europe) ({ country, range } = fromHash());
  showView();
  if (switched) {
    if (!europe) map.reset();
    scrollTo(0, 0);
    (europe ? $("map-title") : $("country")).focus({ preventScroll: true });
  }
  if (europe) {
    void map.refresh();
    return;
  }
  if (country !== before || !loaded) showCountry();
  if (country !== before || switched) loadLive();
  loaded = true;
  void loadHistory();
});
const map = startMap(get, (code) => goTo(code, range));
startTheme();
showView();
showCountry();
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

/** Once the service worker is in charge, loads every range of this country to have them all offline. */
const saveForOffline = () => {
  for (const path of ["/api/flows", `/api/live?country=${country.code}`, ...["day", "week", "year"].map((r) => `/api/history?country=${country.code}&range=${r}`)]) get(path).catch(console.error);
};
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  if (navigator.serviceWorker.controller) saveForOffline();
  else navigator.serviceWorker.addEventListener("controllerchange", saveForOffline, { once: true });
  navigator.serviceWorker.register("/sw.js").catch(console.error);
}
