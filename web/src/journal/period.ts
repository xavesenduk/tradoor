// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The stretch of time the figures are of: a week, a month, a year, or all of it,
 * stepped through one at a time; and the smaller stretches each is made of, a
 * week's days, a month's weeks, a year's months. All by the days of the journal's clock.
 */
import { midnight, wall } from './clock';
import { isClosed, isLive, when, type Trade } from './model';

export type Reach = 'week' | 'month' | 'year' | 'all';
export interface Period {
  reach: Reach;
  from: number;
  /** Where the next one begins. */
  to: number;
}
export const ALL: Period = { reach: 'all', from: -Infinity, to: Infinity };
export const REACHES: readonly (readonly [Reach, string])[] = [
  ['week', 'Week'],
  ['month', 'Month'],
  ['year', 'Year'],
  ['all', 'All time'],
];

/** The week, month or year a moment is in. */
export function periodAt(reach: Reach, ms: number): Period {
  if (reach === 'all') return ALL;
  const at = wall(ms);
  const [y, m] = [at.getUTCFullYear(), at.getUTCMonth()];
  if (reach === 'year') return { reach, from: midnight(y, 0, 1), to: midnight(y + 1, 0, 1) };
  if (reach === 'month') return { reach, from: midnight(y, m, 1), to: midnight(y, m + 1, 1) };
  const monday = at.getUTCDate() - ((at.getUTCDay() + 6) % 7);
  return { reach, from: midnight(y, m, monday), to: midnight(y, m, monday + 7) };
}
/** The same week, month or year where the clock was turned to another zone since: found by its middle, which no zone moves out of it. */
export const rezoned = (p: Period): Period => (p.reach === 'all' ? p : periodAt(p.reach, (p.from + p.to) / 2));
export const stepped = (p: Period, way: 1 | -1): Period => (p.reach === 'all' ? p : periodAt(p.reach, way < 0 ? p.from - 1 : p.to));

const within = (ms: number, p: { from: number; to: number }): boolean => ms >= p.from && ms < p.to;
/** Its trades: those closed in it, and those still open where it is the one now running. */
export const inPeriod = (trades: Trade[], p: Period, now = Date.now()): Trade[] => (p.reach === 'all' ? trades : trades.filter((t) => within(isLive(t) ? now : when(t), p)));

/** Another reach picked: it opens on the last one anything closed in, of what was shown before, not on an empty one. */
export function turnTo(reach: Reach, was: Period, trades: readonly Trade[], now = Date.now()): Period {
  const closes = trades.filter(isClosed).map(when);
  const shown = closes.filter((ms) => within(ms, was));
  const last = (list: number[]) => list.reduce((a, b) => Math.max(a, b), -Infinity);
  return periodAt(reach, shown.length > 0 ? last(shown) : was.reach !== 'all' ? Math.min(was.to - 1, now) : closes.length > 0 ? last(closes) : now);
}
/** Whether there is one before it with a trade closed, and one after it that has begun. */
export const turns = (p: Period, trades: readonly Trade[], now = Date.now()): { back: boolean; on: boolean } => ({ back: trades.some((t) => isClosed(t) && when(t) < p.from), on: p.to <= now });

/** One of the stretches a period is made of. */
export interface Stretch {
  reach: 'day' | 'week' | 'month' | 'year';
  from: number;
  to: number;
  trades: Trade[];
}
/** What a period is made of, each with its closed trades, those with none too. All of it goes by weeks while it is short, by months, or by years once there are too many of those to stand side by side. */
export function stretchesOf(p: Period, trades: readonly Trade[]): Stretch[] {
  const closed = trades.filter((t) => isClosed(t) && within(when(t), p));
  let [reach, from, to]: [Stretch['reach'], number, number] = [p.reach === 'week' ? 'day' : p.reach === 'month' ? 'week' : 'month', p.from, p.to];
  if (p.reach === 'all') {
    if (closed.length === 0) return [];
    const times = closed.map(when);
    const [first, last] = [times.reduce((x, y) => Math.min(x, y)), times.reduce((x, y) => Math.max(x, y))];
    const [a, b] = [wall(first), wall(last)];
    const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1;
    reach = months <= 2 ? 'week' : months <= 16 ? 'month' : 'year';
    [from, to] = [periodAt(reach, first).from, periodAt(reach, last).to];
  }
  const out: Stretch[] = [];
  for (let at = from; at < to; ) {
    const d = wall(at);
    // A month's first and last week are as much of them as is in it.
    const end = Math.min(to, reach === 'day' ? midnight(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : periodAt(reach, at).to);
    out.push({ reach, from: at, to: end, trades: closed.filter((t) => within(when(t), { from: at, to: end })) });
    at = end;
  }
  return out;
}
