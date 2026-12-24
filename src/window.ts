import { DAY } from "./model.ts";

const SLICE = 6 * 3600;
/** How far back a run will reach to repair a gap. Longer outages need the backfill script. */
const MAX_CATCH_UP = 6 * DAY;

/**
 * Which half-hourly periods a run should fetch: normally the last six hours.
 * Overnight, the second try in each half-hour (:15 and :45, 02:00-05:59 UTC) instead re-reads
 * one six-hour slice of the previous two days, to pick up revisions. Slicing keeps every run
 * small enough for the 10 ms CPU limit on the Workers Free plan.
 */
export function pollWindow(now: number, last: number): { from: number; to: number } {
  const upToDate = last >= now - SLICE;
  const date = new Date(now * 1000);
  const hour = date.getUTCHours(), minute = date.getUTCMinutes();
  if (upToDate && hour >= 2 && hour < 6 && minute % 30 === 15) {
    const slot = (hour - 2) * 2 + (minute >= 30 ? 1 : 0);
    // Counted from a fixed time so that consecutive slices meet exactly.
    const to = Math.floor(now / DAY) * DAY + 2 * 3600 - slot * SLICE;
    return { from: to - SLICE, to };
  }
  return { from: Math.max(Math.min(last, now - SLICE), now - MAX_CATCH_UP), to: now };
}
