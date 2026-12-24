import { EUROPE, GB } from "./countries.ts";

/** Places we have no figures of our own for, known only from what their neighbours report. */
export const OTHERS: Record<string, string> = {
  al: "Albania", ba: "Bosnia and Herzegovina", dk: "Denmark", md: "Moldova", me: "Montenegro", mk: "North Macedonia",
  mt: "Malta", ni: "Northern Ireland", rs: "Serbia", ru: "Russia", tr: "Turkey", ua: "Ukraine",
};
export const PLACES: Record<string, string> = {
  ...Object.fromEntries([GB, ...EUROPE].map((c) => [c.code, c.name])), ...OTHERS,
};

/** Names used by Energy-Charts, and Elexon's interconnector codes. */
const PLACE_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries(PLACES).map(([code, name]) => [name, code])),
  "Czech Republic": "cz", "Bosnia-Herzegovina": "ba", "United Kingdom": "gb",
  INTFR: "fr", INTIFA2: "fr", INTELEC: "fr", INTNED: "nl", INTNEM: "be", INTNSL: "no", INTVKL: "dk",
  INTIRL: "ni", INTEW: "ie", INTGRNL: "ie",
};
export const placeOf = (name: string): string | undefined => PLACE_OF[name];

/** What one country says crosses its borders, in MW (positive = import). */
export interface Report { code: string; at: number; links: Record<string, number> }
/** Power crossing one border, always written in the direction it moves. */
export interface Flow { from: string; to: string; mw: number; at: number }

/** `reported` lists countries whose own figures are in: only their totals cover every border. */
export interface Flows {
  flows: Flow[];
  reported: string[];
  /** Low-carbon share (0 to 1) of what each country is generating itself. */
  lowCarbon: Record<string, number>;
}

/**
 * Most borders are reported by both sides, at different times. Takes the newer report, except that
 * a zero gives way to a reading from the other side: a border reads exactly 0 until it reports.
 */
export function mergeFlows(reports: Report[]): Flow[] {
  const borders = new Map<string, Flow>();
  for (const { code, at, links } of reports) {
    const net = new Map<string, number>(); // some neighbours have several links
    for (const [name, mw] of Object.entries(links)) {
      const other = placeOf(name);
      if (other && other !== code) net.set(other, (net.get(other) ?? 0) + mw);
    }
    for (const [other, mw] of net) {
      const key = [code, other].sort().join("-");
      const seen = borders.get(key);
      const better = !seen || (mw !== 0) !== (seen.mw !== 0) ? !seen || mw !== 0 : at > seen.at;
      if (better) borders.set(key, mw >= 0 ? { from: other, to: code, mw, at } : { from: code, to: other, mw: -mw, at });
    }
  }
  return [...borders.values()].sort((a, b) => b.mw - a.mw);
}

/** Net MW into each place that has any flows (negative = exporting). */
export function netFlows(flows: Flow[]): Map<string, number> {
  const net = new Map<string, number>();
  for (const { from, to, mw } of flows) {
    net.set(from, (net.get(from) ?? 0) - mw);
    net.set(to, (net.get(to) ?? 0) + mw);
  }
  return net;
}
