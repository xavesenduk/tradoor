// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The clock the journal is read by: the time zone chosen in Settings, each
 * device's own until one is. Every day, week and hour the journal shows or counts
 * by, and every time typed into it, goes through here, so a trade is on the same
 * day as on the charts beside it.
 */
import { isTimeZone, LOCAL_ZONE, offsetMinutes, timeZone } from '../lib/timezone';

export { timeZone };
const [DAY, MINUTE, QUARTER] = [86_400_000, 60_000, 900_000];

/** A moment as the zone's clock has it: read by the UTC getters alone. The mark keeps a plain `new Date(ms)` from being read in its place. */
export type Wall = Date & { readonly wall: true };

/** How far each zone was from UTC, asked once for every quarter of an hour: no clock changes within one, and to ask is slow. */
const asked = new Map<string, Map<number, number>>();
function offset(ms: number, zone: string): number {
  if (zone === 'UTC') return 0;
  if (zone === LOCAL_ZONE) return -new Date(ms).getTimezoneOffset() * MINUTE;
  let of = asked.get(zone);
  if (!of) asked.set(zone, (of = new Map()));
  const quarter = Math.floor(ms / QUARTER);
  let v = of.get(quarter);
  if (v === undefined) of.set(quarter, (v = offsetMinutes(isTimeZone(zone) ? zone : LOCAL_ZONE, quarter * QUARTER) * MINUTE));
  return v;
}

export const wall = (ms: number, zone = timeZone()): Wall => new Date(ms + offset(ms, zone)) as Wall;

/** When the zone's clock says what `at` says by its UTC getters. An hour it goes through twice is the first of the two; one it skips is as much after the change as it is past the hour skipped to, as a browser has it. */
export function instant(at: number, zone = timeZone()): number {
  if (Number.isNaN(at)) return at;
  const [before, after] = [offset(at - DAY, zone), offset(at + DAY, zone)];
  if (before === after || offset(at - before, zone) === before) return at - before;
  return offset(at - after, zone) === after ? at - after : at - before;
}

/** The day `y-m-d` itself, for its name; the months from 0, and a day past the month's end is of the next. */
export const dateOf = (y: number, m: number, d: number): Wall => new Date(Date.UTC(y, m, d)) as Wall;
/** The same of `2026-10-19`. */
export const dayOf = (day: string): Wall => new Date(`${day}T00:00Z`) as Wall;
/** When that day begins. */
export const midnight = (y: number, m: number, d: number): number => instant(Date.UTC(y, m, d));
