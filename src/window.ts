import { DAY } from "./model.ts";

const SLICE = 6 * 3600;
/** How far back a run will reach to repair a gap. Longer outages need the backfill script. */
const MAX_CATCH_UP = 6 * DAY;

/**
 * Which half-hourly periods a run should fetch: normally the last six hours.
 * Overnight, the second try in each half-hour (:16 and :46, 02:00-05:59 UTC) instead re-reads
 * one six-hour slice of the previous two days, to pick up revisions. Slicing keeps every run
 * small enough for the 10 ms CPU limit on the Workers Free plan.
 */
export function pollWindow(now: number, last: number): { from: number; to: number } {
  const upToDate = last >= now - SLICE;
  const date = new Date(now * 1000);
  const hour = date.getUTCHours(), minute = date.getUTCMinutes();
  if (upToDate && hour >= 2 && hour < 6 && minute % 30 === 16) {
    const slot = (hour - 2) * 2 + (minute >= 30 ? 1 : 0);
    // Counted from a fixed time so that consecutive slices meet exactly.
    const to = Math.floor(now / DAY) * DAY + 2 * 3600 - slot * SLICE;
    return { from: to - SLICE, to };
  }
  return { from: Math.max(Math.min(last, now - SLICE), now - MAX_CATCH_UP), to: now };
}

/** Minutes past the hour for GB's half-hourly sources: they publish soon after each period ends, so try twice. */
const HALF_HOURLY = [6, 16, 36, 46];

export type Job = { kind: "live" } | { kind: "half-hourly" } | { kind: "europe"; turn: number };

/**
 * What a scheduled run should do. There is one a minute and each does a single job, to stay
 * within its 10 ms of CPU: GB's live figures every fifth minute, its half-hourly sources four
 * times an hour, and in all the others the next of `count` European jobs.
 */
export function jobAt(now: number, count: number): Job {
  const minutes = Math.floor(now / 60), minute = minutes % 60;
  if (minute % 5 === 0) return { kind: "live" };
  if (HALF_HOURLY.includes(minute)) return { kind: "half-hourly" };
  const before = Math.floor(minute / 5) + 1 + HALF_HOURLY.filter((m) => m < minute).length;
  const perHour = 60 - 12 - HALF_HOURLY.length;
  return { kind: "europe", turn: (Math.floor(minutes / 60) * perHour + minute - before) % count };
}
