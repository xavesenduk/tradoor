// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Which of a market's prices a share card draws: those over the time it is about, from a little before
 * it went in where that is known, else over a day. card/way-store reads them.
 */
import type { Span, Trace } from '../../journal/trace';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** Shown before and after it was held, as a part of how long that was; and never less than ten minutes. */
const [BEFORE, AFTER, LEAST] = [0.22, 0.12, 10 * MINUTE];

/** How long it was held, in its two largest parts. */
export function heldFor(ms: number): string {
  const m = Math.max(1, Math.round(ms / MINUTE));
  const [d, h] = [Math.floor(m / 1440), Math.floor((m % 1440) / 60)];
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  return h ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${m}m`;
}

interface Of {
  closed: boolean;
  /** When it was closed. */
  at?: number;
  opened?: number | null;
}
/** What of the market is asked for, and in words. `opened` is null where the account no longer says when. */
export function spanOf(s: Of, now: number): { span: Span; opened: number | null; said: string } {
  const closed = Math.min(now, s.closed ? (s.at ?? now) : now);
  const opened = s.opened && s.opened <= closed ? s.opened : null;
  if (opened === null) return { span: { from: closed - DAY, to: closed, opened: closed - DAY, closed }, opened, said: s.closed ? '24 hours to the exit' : 'Last 24 hours' };
  const held = closed - opened;
  const to = s.closed ? Math.min(now, closed + Math.max(LEAST, held * AFTER)) : closed;
  return { span: { from: opened - Math.max(LEAST, held * BEFORE), to, opened, closed }, opened, said: `Held ${heldFor(held)}` };
}

/** Whether these are the prices it was traded at: what it went in and out at lies where they went. An average of several is not at a time. */
export function passes(t: Trace, prices: readonly number[]): boolean {
  const [lo, hi] = [Math.min(...t.price), Math.max(...t.price)];
  return prices.every((p) => p >= lo * 0.99 && p <= hi * 1.01);
}
