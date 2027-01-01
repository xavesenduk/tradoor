// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assert, assertEquals } from 'jsr:@std/assert';
import { cardsOf, hasR, type Unit } from './cards.ts';
import { isClosed, pnl, rMultiple, stats, type Trade } from './model.ts';
import { ALL, inPeriod, periodAt } from './period.ts';

// The page's language, which a card's dates are written in.
(globalThis as { document?: unknown }).document ??= { documentElement: { lang: 'en' } };

const at = (m: number, d: number, h = 12) => new Date(2026, m - 1, d, h).getTime();
let id = 0;
const trade = (ms: number, exit: number, t: Partial<Trade> = {}): Trade => ({
  id: ++id, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: ms, entry: 1000, stop: 950, target: 1300, risk: 73, qty: 1.46, leverage: 10,
  status: 'closed', openedAt: ms - 3_600_000, closedAt: ms, exit, fees: 0.37, auto: false, strategy: 'Breakout', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});
const year = [
  trade(at(1, 5), 1100), trade(at(1, 6), 960), trade(at(3, 10), 1210, { strategy: 'VWAP' }), trade(at(3, 11), 985, { strategy: '' }),
  // No stop, so no R: a synced one.
  trade(at(6, 2), 1077, { stop: 1000, risk: 0, market: 'bitget-perp:ETHUSDT' }),
  trade(at(12, 30), 0, { status: 'open', exit: null, closedAt: null }),
];
const faces = (list: Trade[], unit: Unit, p = periodAt('year', at(6, 1))) => { const c = cardsOf(list, p, unit); return c.ids.map(c.face); };
const words = (of: unknown): string => JSON.stringify(of, (k, v) => (k === 'value' && typeof v === 'number' ? undefined : k === 'totals' ? undefined : v));

Deno.test('in R, or with the amounts hidden, no money is on any card', () => {
  // Every sum of money there could be, as it would be written.
  const sums = [...year.filter(isClosed).map((t) => pnl(t)!), stats(year).totalPnl, stats(year).avgWin, stats(year).avgLoss, stats(year).maxDrawdown].map((v) => Math.abs(v).toFixed(2));
  for (const p of [periodAt('year', at(6, 1)), periodAt('month', at(3, 1)), periodAt('week', at(1, 6)), ALL]) {
    for (const unit of ['r', 'none'] as const) {
      for (const f of faces(inPeriod(year, p), unit, p)) {
        const said = words(f);
        assert(!/[$€£¥]/.test(said), `${unit}: ${said}`);
        for (const v of sums) assert(!said.includes(v), `${unit}: ${v} in ${said}`);
        if (unit === 'none') assert(!/\dR\b/.test(said), said);
      }
    }
  }
  assert(faces(year, 'usd').some((f) => words(f).includes('$')), 'and it is there once picked');
});

Deno.test('every card of a period adds up to the same', () => {
  for (const unit of ['r', 'usd'] as const) {
    const c = cardsOf(year, periodAt('year', at(6, 1)), unit);
    assertEquals(c.ids, ['numbers', 'curve', 'stretches', 'setups', 'sessions', 'weekdays']);
    const whole = year.filter(isClosed).reduce((sum, t) => sum + ((unit === 'r' ? rMultiple(t) : pnl(t)) ?? 0), 0);
    for (const id of ['stretches', 'sessions', 'weekdays'] as const) {
      const body = c.face(id).body;
      assert(body.kind === 'bars' && Math.abs(body.bars.reduce((sum, b) => sum + b.value, 0) - whole) < 1e-9, id);
    }
    const curve = c.face('curve').body;
    assert(curve.kind === 'curve' && Math.abs(curve.totals.at(-1)! - whole) < 1e-9);
    const rows = c.face('setups').body;
    assertEquals(rows.kind === 'rows' && rows.rows.reduce((n, r) => n + Number(r.cells[0]), 0), 5);
  }
});

Deno.test('a headline says only what the figures do', () => {
  const c = cardsOf(year, periodAt('year', at(6, 1)), 'usd');
  assertEquals(c.face('numbers').title, '2026 in numbers');
  assertEquals(c.face('stretches').title, 'Green months: 3/3', 'of the months traded');
  assertEquals(c.face('weekdays').title, 'Best day: Tuesday');
  // Nothing made on any day: none is called the best.
  const lost = cardsOf([trade(at(1, 5), 960), trade(at(1, 6), 970)], periodAt('month', at(1, 1)), 'usd');
  assertEquals([lost.face('weekdays').title, lost.face('sessions').title], ['By weekday', 'By session']);
  assertEquals(lost.face('stretches').title, 'Green weeks: 0/1');
});

Deno.test('it is said how many trades the R is of', () => {
  assertEquals(faces(year, 'r')[0]!.note, 'R from the 4 of 5 trades with a stop');
  assertEquals(faces(year, 'usd')[0]!.note, '5 trades');
  assertEquals([hasR(year), hasR(year.slice(4, 5))], [true, false]);
});

Deno.test('more setups than there are rows for go together on the last, those with none after them', () => {
  const list = Array.from({ length: 9 }, (_, i) => trade(at(2, i + 1), 1000 + i * 10, { strategy: i === 8 ? '' : `Own ${i}` }));
  const body = cardsOf(list, ALL, 'usd').face('setups').body;
  assert(body.kind === 'rows');
  assertEquals(body.rows.map((r) => [r.name, r.cells[0]]), [['Own 7', '1'], ['Own 6', '1'], ['Own 5', '1'], ['Own 4', '1'], ['Other', '4'], ['No setup', '1']]);
});
