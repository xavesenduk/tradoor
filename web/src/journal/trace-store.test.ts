// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/// <reference lib="deno.ns" />
import { assert, assertEquals } from 'jsr:@std/assert';
import { FakeTime } from 'jsr:@std/testing@1/time';
import type { Trade } from './model.ts';
import type { Trace } from './trace.ts';
import { askAgainAt, warm, watchTrace } from './trace-store.ts';

const MIN = 60_000;
const DAY = 1440 * MIN;
const now = Date.UTC(2027, 0, 1, 12);
let ids = 0;
/** An hour's trade on Bybit, which went in `ago` before now, at what `price` says; none at the moment of another, as what is known of one stays. */
const trade = (ago: number, entry?: number): Trade => {
  const id = ++ids;
  const openedAt = now - ago - id * 7_000;
  return {
    id, drawingId: null, tracked: true, market: 'bybit-perp:BTCUSDT', side: 'long', timeframe: '', startAt: openedAt, entry: entry ?? price(openedAt), stop: 0, target: 0, risk: 0, qty: 1, leverage: 1,
    status: 'closed', openedAt, closedAt: openedAt + 60 * MIN, exit: price(openedAt + 60 * MIN), fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [],
  };
};
const price = (at: number): number => 50_000 + Math.sin(at / (20 * MIN)) * 100;

/** Bybit as it answers, or as `how` has it; what it was asked is kept. */
function bybit(how: (asked: number) => 'bars' | 'none' | 'refused' = () => 'bars') {
  const asked: { interval: number; start: number; end: number }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string | URL | Request) => {
    const q = new URL(String(url)).searchParams;
    const [interval, start, end] = [Number(q.get('interval')) * MIN, Number(q.get('start')), Number(q.get('end'))];
    asked.push({ interval, start, end });
    const does = how(asked.length);
    if (does === 'refused') return Promise.resolve(new Response('{}', { status: 400 }));
    const list: string[][] = [];
    for (let t = Math.ceil(start / interval) * interval; does === 'bars' && t <= end; t += interval) {
      const [o, c] = [price(t), price(t + interval)];
      list.unshift([t, o, Math.max(o, c) + 5, Math.min(o, c) - 5, c, 1, 1].map(String));
    }
    return Promise.resolve(Response.json({ retCode: 0, result: { list } }));
  }) as typeof fetch;
  return { asked, [Symbol.dispose]: () => void (globalThis.fetch = real) };
}
const settled = async (time: FakeTime) => {
  for (let i = 0; i < 30; i++) await time.tickAsync(1);
};
const look = (t: Trade) => {
  const shown: (Trace | null)[] = [];
  return { shown, away: watchTrace(t, now, (trace) => shown.push(trace)) };
};

Deno.test('cards come to together share a request, and each gets its own stretch of it', async () => {
  using time = new FakeTime(now);
  using exchange = bybit();
  const [a, b, far] = [trade(10 * 60 * MIN), trade(6 * 60 * MIN), trade(20 * DAY)];
  const cards = [a, b, far].map(look);
  await settled(time);
  assertEquals(exchange.asked.length, 2, 'one for the two near each other, one for the other');
  for (const [i, t] of [a, b, far].entries()) {
    assertEquals(cards[i]!.shown.length, 1);
    const { at } = cards[i]!.shown[0]!;
    assert(at[0]! <= t.openedAt! && at.at(-1)! >= t.closedAt! && at.at(-1)! - at[0]! < 120 * MIN, 'its own time and no more');
  }
  look(a);
  await settled(time);
  assertEquals(exchange.asked.length, 2, 'known from then on');
});

Deno.test('an exchange that sends nothing of today is asked again while the card is looked at', async () => {
  for (const does of ['none', 'refused'] as const) {
    using time = new FakeTime(now);
    using exchange = bybit((asked) => (asked === 1 ? does : 'bars'));
    const card = look(trade(5 * 60 * MIN));
    await settled(time);
    assertEquals(card.shown, [null], 'from step to step meanwhile');
    await time.tickAsync(5_000);
    await settled(time);
    assertEquals([exchange.asked.length, card.shown.length, card.shown[1] !== null], [2, 2, true]);
  }
});

Deno.test('out of sight it is not asked again, and in sight only so many times', async () => {
  using time = new FakeTime(now);
  using exchange = bybit(() => 'refused');
  const gone = look(trade(5 * 60 * MIN));
  await settled(time);
  gone.away();
  await time.tickAsync(10 * MIN);
  assertEquals(exchange.asked.length, 1);
  look(trade(5 * 60 * MIN));
  for (let i = 0; i < 60; i++) (await time.tickAsync(MIN / 2), await settled(time));
  assertEquals(exchange.asked.length, 1 + 5);
});

Deno.test('a trade not at the market’s prices is left without a line, and asked for again only much later', async () => {
  using time = new FakeTime(now);
  using exchange = bybit();
  const odd = trade(5 * 60 * MIN, 60_000);
  const first = look(odd);
  await settled(time);
  assertEquals([first.shown, exchange.asked.length], [[null], 1]);
  await time.tickAsync(9 * MIN);
  assertEquals([look(odd).shown, exchange.asked.length], [[null], 1], 'at once, from what is known');
  await time.tickAsync(6 * MIN);
  look(odd);
  await settled(time);
  assertEquals(exchange.asked.length, 2);
  assertEquals([askAgainAt(now - 60 * MIN, now) - now, askAgainAt(now - 200 * DAY, now) - now], [10 * MIN, 10 * DAY]);
});

Deno.test('what is asked for ahead is there when it is come to', async () => {
  // Later than the refusals above, which hold back what is asked for ahead.
  using time = new FakeTime(now + 120 * MIN);
  using exchange = bybit();
  const next = [3, 5, 7, 9].map((h) => trade((h * 60 + 7) * MIN));
  void warm(next);
  await settled(time);
  assertEquals(exchange.asked.length, 1);
  for (const t of next) assertEquals(look(t).shown.map((s) => s !== null), [true], 'drawn with its card');
  void warm([trade(40 * DAY)]);
  void warm([]);
  await settled(time);
  assertEquals(exchange.asked.length, 1, 'let go before its turn');
});
