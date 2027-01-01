// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
/**
 * A month fetched is the exchange's month to the last bar, whatever its answers
 * left out on the way: a pretend exchange, with halts of its own and answers
 * that go wrong.
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { Row } from './exchange-rest.ts';
import { DAY, dice, market, MONTH, sameTimes, times } from './candles-pretend.ts';
import { wholeMonth } from './fill-month.ts';
import { monthAfter } from './candle-store.ts';
import { STEP } from './tdc-write.ts';

/** How an answer goes wrong, now and then: empty, cut short at either end, or without a bar at its edge. Never twice of the same stretch: then nothing could tell. */
const wrong = (rows: Row[], roll: number): Row[] => (roll < 0.35 ? [] : roll < 0.55 ? rows.slice(rows.length >> 1) : roll < 0.75 ? rows.slice(0, rows.length >> 1) : roll < 0.9 ? rows.slice(1) : rows.slice(0, -1));

Deno.test('a month is the exchange\'s to the last bar, or is not had: answers that leave some out are found out', async () => {
  let [had, refused] = [0, 0];
  for (let seed = 1; seed <= 1_200; seed++) {
    const random = dice(seed * 7_919);
    const interval = ['15m', '30m', '1h', '4h'][seed % 4]!;
    const ms = STEP[interval]!;
    const limit = [100, 200, 500, 1_000][Math.floor(random() * 4)]!;
    // Halts of its own: hours or days, some across a page's edge, some at the month's ends; and quiet bars here and there.
    const halts = Array.from({ length: Math.floor(random() * 4) }, () => MONTH - 2 * DAY + random() * 34 * DAY).map((t) => [t, t + random() ** 3 * 9 * DAY] as const);
    const quiet = seed % 5 === 0 ? 0.2 : 0;
    const listed = seed % 3 === 0 ? MONTH + Math.floor((random() * 30 * DAY) / ms) * ms : 0;
    const m = market(ms, listed, Infinity, (t) => halts.some(([a, b]) => t >= a && t < b) || (quiet > 0 && ((t / ms) * 2_654_435_761) % 1_000 < quiet * 1_000));
    const faults = seed % 2 === 0 ? 0.25 : 0;
    const truth = m.rows(MONTH, monthAfter(MONTH));
    const failed: [number, number][] = [];
    try {
      const got = await wholeMonth((i, from, to) => {
        assert((to - from) / STEP[i]! <= limit, 'no more than a page at once');
        const rows = m.page(i, from, to);
        if (random() >= faults || failed.some(([a, b]) => from < b && to > a)) return Promise.resolve(rows);
        failed.push([from, to]);
        return Promise.resolve(wrong(rows, random()));
      }, interval, MONTH, limit);
      sameTimes(times(got), times(truth), `seed ${seed}${faults ? ', answers failing' : ''}, ${interval} by ${limit}`);
      had++;
    } catch (e) {
      if (!faults || !/exchange/.test(String(e))) throw e;
      refused++;
    }
  }
  assert(had > 900 && refused > 0, `${had} had, ${refused} left for later`);
});

Deno.test('a month before the listing costs a few requests, not one for each page of it', async () => {
  const listed = MONTH + 27 * DAY;
  const m = market(6e4, listed, Infinity);
  let asked = 0;
  const page = (i: string, from: number, to: number) => (asked++, Promise.resolve(m.page(i, from, to)));
  assertEquals((await wholeMonth(page, '1m', MONTH, 200)).length, 4 * 1_440);
  assert(asked < 45, `${asked} for four days of minutes and the 27 before them`);
  asked = 0;
  assertEquals(await wholeMonth(page, '1m', monthAfter(MONTH, -1), 200), []);
  assert(asked < 16, `${asked} for a month with none`);
});

Deno.test('an exchange that keeps hours but no minutes so far back is not asked for each page of them', async () => {
  const m = market(6e4, 0, Infinity);
  let asked = 0;
  const got = await wholeMonth((i, from, to) => (asked++, Promise.resolve(i === '1h' ? m.page(i, from, to) : [])), '1m', MONTH, 200);
  assertEquals(got, []);
  assert(asked < 25, `${asked} asked`);
});
