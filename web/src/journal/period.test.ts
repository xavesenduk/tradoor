// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert';
import type { Trade } from './model.ts';
import { ALL, inPeriod, type Period, periodAt, rezoned, stepped, stretchesOf, turns, turnTo } from './period.ts';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const closed = (ms: number, t: Partial<Trade> = {}): Trade => ({
  id: ms, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: ms, entry: 100, stop: 95, target: 130, risk: 5, qty: 1, leverage: 10,
  status: 'win', openedAt: ms, closedAt: ms, exit: 110, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});
const day = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const said = (p: Period) => [day(p.from), day(p.to)];

Deno.test('a week runs from its Monday, a month and a year from their first day, and each step is the next one', () => {
  assertEquals(said(periodAt('week', at(2026, 12, 30))), ['2026-12-28', '2027-1-4']);
  assertEquals(said(periodAt('week', at(2027, 1, 3, 23))), ['2026-12-28', '2027-1-4'], 'a Sunday is its week’s last day');
  assertEquals(said(stepped(periodAt('month', at(2026, 12, 30)), 1)), ['2027-1-1', '2027-2-1']);
  assertEquals(said(stepped(periodAt('year', at(2026, 5, 5)), -1)), ['2025-1-1', '2026-1-1']);
  assertEquals(stepped(ALL, -1), ALL);
  // Its edges by a clock 14 hours either way are still the same week's, month's and year's.
  for (const reach of ['week', 'month', 'year'] as const) {
    const p = periodAt(reach, at(2026, 12, 30));
    for (const h of [-14, 0, 14]) assertEquals(rezoned({ reach, from: p.from + h * 3_600_000, to: p.to + h * 3_600_000 }), p);
  }
  assertEquals(rezoned(ALL), ALL);
});

Deno.test('a trade is of the period it closed in, and one still open is of the one now running', () => {
  const now = at(2026, 12, 30);
  const list = [closed(at(2026, 11, 30)), closed(at(2026, 12, 1, 0)), closed(at(2026, 6, 1), { status: 'open', exit: null, closedAt: null })];
  assertEquals(inPeriod(list, periodAt('month', now), now).length, 2);
  assertEquals(inPeriod(list, periodAt('month', at(2026, 11, 5)), now).length, 1);
  assertEquals(inPeriod(list, periodAt('month', at(2026, 6, 5)), now).length, 0, 'not the month it was opened in');
  assertEquals(inPeriod(list, ALL, now), list);
});

Deno.test('another reach opens where there is something to see', () => {
  const list = [closed(at(2026, 3, 10)), closed(at(2026, 11, 20))];
  // New Year's Day: this year has nothing yet, so the last one that has.
  assertEquals(said(turnTo('year', ALL, list, at(2027, 1, 1))), ['2026-1-1', '2027-1-1']);
  assertEquals(said(turnTo('week', periodAt('month', at(2026, 3, 1)), list, at(2027, 1, 1))), ['2026-3-9', '2026-3-16'], 'within what was shown');
  assertEquals(turns(periodAt('month', at(2026, 3, 1)), list, at(2026, 12, 30)), { back: false, on: true });
  assertEquals(turns(periodAt('month', at(2026, 12, 1)), list, at(2026, 12, 30)), { back: true, on: false });
});

Deno.test('a period’s parts cover it with nothing left out and nothing twice', () => {
  const list = Array.from({ length: 400 }, (_, i) => closed(at(2026, 1, 1, 0) + i * 21.7 * 3_600_000));
  for (const p of [periodAt('week', at(2026, 5, 6)), periodAt('month', at(2026, 2, 6)), periodAt('month', at(2026, 5, 6)), periodAt('year', at(2026, 5, 6)), ALL]) {
    const parts = stretchesOf(p, list);
    assertEquals(parts.reduce((n, s) => n + s.trades.length, 0), inPeriod(list, p).length);
    parts.forEach((s, i) => i > 0 && assertEquals(s.from, parts[i - 1]!.to));
  }
  assertEquals(stretchesOf(periodAt('week', at(2026, 5, 6)), list).map((s) => s.reach), Array(7).fill('day'));
  assertEquals(stretchesOf(periodAt('year', at(2026, 5, 6)), list).length, 12);
  assertEquals(stretchesOf(periodAt('month', at(2026, 5, 6)), list).map((s) => day(s.from).split('-')[2]), ['1', '4', '11', '18', '25']);
  assertEquals(stretchesOf(ALL, []), []);
  assertEquals(stretchesOf(ALL, [closed(at(2026, 1, 5)), closed(at(2026, 1, 20))]).map((s) => s.reach), ['week', 'week', 'week']);
  assertEquals(stretchesOf(ALL, [closed(at(2019, 1, 5)), closed(at(2026, 1, 20))]).length, 8, 'years of them, by the year');
});
