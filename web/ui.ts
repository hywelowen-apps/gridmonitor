import type { Source } from "../src/model.ts";

export const NAMES: Record<Source, string> = {
  wind: "Wind", gas: "Gas", hydro: "Hydro", solar: "Solar", biomass: "Biomass",
  nuclear: "Nuclear", imports: "Net imports", coal: "Coal & oil", storage: "Storage", other: "Other",
};

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const minus = (s: string) => s.replace("-", "−");
export const gw = (mw: number | null) => (mw === null ? "–" : minus((mw / 1000).toFixed(2).replace(/^-(?=0\.00$)/, "")));
export const percent = (fraction: number) => `${minus((100 * fraction).toFixed(1))}%`;
export const money = (v: number, symbol: string) => `${v < 0 ? "−" : ""}${symbol}${Math.abs(v).toFixed(2)}`;

/** A key square in one of the colours defined in style.css. */
export function swatch(color: string) {
  const el = document.createElement("span");
  el.className = "swatch";
  el.style.background = `var(--${color})`;
  return el;
}

export function fillTable(table: HTMLElement, head: string[], rows: (string | Node)[][], apart?: [title: string, rows: (string | Node)[][]]) {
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
  table.replaceChildren(thead, tbody);
  if (!apart) return;
  const extra = document.createElement("tbody");
  extra.className = "apart";
  const title = document.createElement("tr");
  const cell = document.createElement("th");
  cell.colSpan = head.length;
  cell.scope = "rowgroup";
  cell.append(apart[0]);
  title.append(cell);
  extra.append(title, ...apart[1].map((r) => line(r, false)));
  table.append(extra);
}
