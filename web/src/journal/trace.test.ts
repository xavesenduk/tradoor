// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assert, assertEquals } from 'jsr:@std/assert';
import type { Trade } from './model.ts';
import { lengthsFor, paidOf, POINTS, priceAt, shapeOf, spanOf, thin, traceOf, tradedOn, type Bar } from './trace.ts';

const MIN = 60_000;
const at = Date.UTC(2026, 11, 1, 12);
const trade = (t: Partial<Trade> = {}): Trade => ({
  id: 1, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: at, entry: 100, stop: 100, target: 100, risk: 0, qty: 1, leverage: 1,
  status: 'win', openedAt: at, closedAt: at + 60 * MIN, exit: 110, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});
const MS: Record<string, number> = { '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '1h': 60 * MIN, '4h': 240 * MIN, '1d': 1440 * MIN };
const ms = (l: string) => MS[l]!;
/** Minute bars from `from` minutes to `to`, each closing at `price(i)`. */
const bars = (from: number, to: number, price: (i: number) => number): Bar[] => Array.from({ length: to - from }, (_, k) => { const [o, c] = [price(from + k), price(from + k + 1)]; return [at + (from + k) * MIN, o, Math.max(o, c), Math.min(o, c), c]; });

Deno.test('a trade is shown with some of the market before and after it, one still open up to now', () => {
  assertEquals(spanOf(trade(), at), { from: at - 0.32 * 60 * MIN, to: at + 60 * MIN + 0.26 * 60 * MIN, opened: at, closed: at + 60 * MIN });
  assertEquals(spanOf(trade({ closedAt: at + MIN }), at)!.from, at - 10 * MIN, 'never less than ten minutes');
  assertEquals(spanOf(trade({ status: 'open', exit: null, closedAt: null }), at + 30 * MIN)!.to, at + 30 * MIN);
  assertEquals([trade({ status: 'planned', openedAt: null, exit: null, closedAt: null }), trade({ status: 'cancelled', exit: null, closedAt: null })].map((t) => spanOf(t, at)), [null, null]);
});

Deno.test('the shortest bars that fit one page, then longer ones for long ago', () => {
  const span = spanOf(trade(), at)!;
  assertEquals(lengthsFor(span, 1000, ms), ['1m', '5m', '15m'], 'none with fewer than eight');
  const days = spanOf(trade({ closedAt: at + 5 * 1440 * MIN }), at)!;
  assertEquals(lengthsFor(days, 1000, ms), ['1h', '4h', '1d']);
  assertEquals(lengthsFor(days, 100, ms), ['4h', '1d'], 'an exchange with small pages');
  const years = spanOf(trade({ closedAt: at + 900 * 1440 * MIN }), at)!;
  assertEquals([lengthsFor(years, 1500, ms), lengthsFor(years, 100, ms)], [['1d'], []], 'the longest there is, or none');
});

Deno.test('thinned, a spike stays, and so do both ends', () => {
  const n = 500;
  const t = { at: Array.from({ length: n }, (_, i) => i), price: Array.from({ length: n }, (_, i) => (i === 251 ? 180 : 100 + (i % 3))) };
  const few = thin(t);
  assertEquals([few.at.length, few.at[0], few.at.at(-1), few.price.includes(180)], [POINTS, 0, n - 1, true]);
  assert(few.at.every((v, i) => i === 0 || v > few.at[i - 1]!), 'in their order');
  assertEquals(thin(few), few);
});

Deno.test('bars that are not this trade’s prices are not drawn as if they were', () => {
  const span = spanOf(trade(), at)!;
  const good = bars(-20, 80, (i) => 100 + i / 6);
  assertEquals(traceOf(good, MIN, span)!.price[0], good[0]![1]);
  assertEquals(Math.round(priceAt(traceOf(good, MIN, span)!, at + 30 * MIN)), 105);
  assertEquals(traceOf(good.filter((b) => b[0]! > at + 5 * MIN), MIN, span), null, 'begun after it went in');
  assertEquals(traceOf(good.filter((b) => b[0]! < at + 20 * MIN), MIN, span), null, 'over before it came out');
  assertEquals(traceOf([], MIN, span), null);
});

Deno.test('the line goes through every step, at its own time', () => {
  const t = trade({ stop: 95 });
  const span = spanOf(t, at)!;
  const s = shapeOf(t, traceOf(bars(-20, 80, (i) => 100 + i / 6), MIN, span), span, 300, 116);
  assertEquals(s.dots.map((d) => d.way), ['in', 'out']);
  assert(s.dots[0]!.x > 55 && s.dots[0]!.x < 65 && s.dots[1]!.x > 245 && s.dots[1]!.x < 260, 'a fifth in, and four fifths');
  assert(s.dots[0]!.y > s.dots[1]!.y, 'up is up');
  assert(s.stop!.y > s.dots[0]!.y, 'its stop under it');
  assertEquals(s.target, null);
  const aims = shapeOf(trade({ stop: 95, target: 120 }), null, span, 300, 116, true);
  assert(aims.target!.y < aims.dots[1]!.y, 'a target asked for is over what was reached');
  const now = trade({ status: 'open', closedAt: null, exit: null, stop: 80, target: 140 });
  const typing = shapeOf(now, null, spanOf(now, at + MIN)!, 300, 116, true);
  assert(typing.stop!.y > typing.entry.y && typing.target!.y < typing.entry.y && typing.entry.x < 215, 'far off as they are, and with room for the time to come');
  assert(s.held.startsWith(`M${Number(s.dots[0]!.x.toFixed(1))} ${Number(s.dots[0]!.y.toFixed(1))}`));
  assertEquals([s.before, s.after].map((p) => p.length > 10), [true, true]);
});

Deno.test('a drawn trade settled at a stroke went in when it opened, not at the hour its steps were written', () => {
  const t = trade({ fills: [{ kind: 'entry', price: 100, qty: 1, at: at + 60 * MIN }, { kind: 'target', price: 110, qty: 1, at: at + 60 * MIN }] });
  assertEquals(paidOf(t), [{ price: 100, at }, { price: 110, at: at + 60 * MIN }]);
  const [first, last] = shapeOf(t, null, spanOf(t, at)!, 300, 116).dots;
  assert(last!.x - first!.x > 150, 'as far apart as it was held');
});

Deno.test('with no prices it is the way from step to step; a stop far off gets no room', () => {
  const fills = [{ kind: 'entry', price: 100, qty: 1, at }, { kind: 'add', price: 98, qty: 1, at: at + 10 * MIN }, { kind: 'take', price: 110, qty: 2, at: at + 60 * MIN }] as Trade['fills'];
  const t = trade({ fills, stop: 20 });
  const s = shapeOf(t, null, spanOf(t, at)!, 300, 116);
  assertEquals([s.dots.length, s.stop, s.held.split('L').length], [3, null, 3]);
  const flat = trade({ exit: 100 });
  assertEquals(shapeOf(flat, null, spanOf(flat, at)!, 300, 116).dots.map((d) => d.y), [58, 58], 'nothing moved: in the middle');
});

Deno.test('a price line is drawn only where every step was on it', () => {
  const good = bars(-20, 80, (i) => 100 + i / 6);
  assert(tradedOn(good, MIN, paidOf(trade())), 'in at 100 and out at 110, as the market stood');
  assert(!tradedOn(good, MIN, paidOf(trade({ entry: 140 }))), 'a testnet’s entry, far from the market');
  assert(!tradedOn(good, MIN, paidOf(trade({ exit: 100 }))), 'its time out typed wrong: the market was at 110 then');
  assert(tradedOn(good, MIN, paidOf(trade({ entry: 99.4 }))), 'a fill a little past the bar is on it still');
  assert(tradedOn(good, MIN, []), 'with nothing typed yet, whatever the market did');
  const fills = [{ kind: 'entry' as const, price: 100, qty: 1, at }, { kind: 'take' as const, price: 105, qty: 0.5, at: at + 30 * MIN }];
  assertEquals(paidOf(trade({ fills })).length, 2, 'its fills, where it kept them');
  assert(tradedOn(good, MIN, paidOf(trade({ fills }))));
});
