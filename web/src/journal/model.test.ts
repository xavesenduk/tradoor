// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert';
import { byTag, dailyPnl, equityCurve, groupBy, heldFor, holdOf, inFocus, localDay, missing, outcome, stats, strategiesOf, sumText, tapTag, toFill, typed, type Trade } from './model.ts';

let id = 0;
/** A long of one coin from 100, closed `made` higher. */
const trade = (made: number, t: Partial<Trade> = {}): Trade => ({
  id: ++id, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: id, entry: 100, stop: 100, target: 100, risk: 0, qty: 1, leverage: 1,
  status: made > 0 ? 'win' : 'loss', openedAt: id, closedAt: id + 1, exit: 100 + made, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});

Deno.test('a closed trade is to be filled in until its setup and how it was traded are said, and says which is missing', () => {
  assertEquals(missing(trade(5)), ['setup', 'how', 'note']);
  assertEquals([{ strategy: 'Scalp' }, { tags: ['plan'] }, { notes: 'good' }].map((t) => missing(trade(5, t))), [['how', 'note'], ['setup', 'note'], ['setup', 'how']]);
  assertEquals([{ strategy: 'Scalp' }, { tags: ['plan'] }, { notes: 'good' }, { strategy: 'Scalp', tags: ['plan'] }].map((t) => toFill(trade(5, t))), [true, true, true, false]);
  assertEquals(missing(trade(5, { strategy: 'Scalp', tags: ['fomo'], notes: '  ' })), ['note'], 'spaces are no note');
  assertEquals(missing(trade(0, { status: 'open', exit: null, closedAt: null })), [], 'nothing while it is open');
});

Deno.test('even is a result within the trade’s own fees, either way, and one rule for every sum', () => {
  const [out, won, lost] = [trade(0, { fees: 2 }), trade(10, { fees: 2 }), trade(-10, { fees: 2 })];
  assertEquals([out, won, lost].map(outcome), ['even', 'win', 'loss'], 'out at its entry it is down by its fees alone');
  assertEquals([trade(3.9, { fees: 2 }), trade(4, { fees: 2 }), trade(4.1, { fees: 2 })].map(outcome), ['even', 'even', 'win']);
  assertEquals([trade(0), trade(0.01), trade(-0.01)].map(outcome), ['even', 'win', 'loss'], 'with no fees, only nothing is even');
  assertEquals(outcome(trade(-5, { status: 'breakeven', fees: 1 })), 'even', 'said by hand');
  const s = stats([out, won, lost, trade(1, { fees: 2 })]);
  assertEquals([s.wins, s.losses, s.breakEven, s.winRate], [1, 1, 2, 25]);
  assertEquals([s.grossProfit, s.grossLoss, s.totalPnl, s.fees], [8, 12, -7, 8], 'the even ones still count in what was made');
  assertEquals([s.streak, s.bestTrade, s.worstTrade], [0, won, lost]);
  assertEquals(groupBy([out, won], () => 'x')[0]!.winRate, 50);
});

Deno.test('by the plan and a slip take one another’s place; slips add up', () => {
  assertEquals(tapTag([], 'plan'), ['plan']);
  assertEquals(tapTag(['plan'], 'fomo'), ['fomo']);
  assertEquals(tapTag(['fomo'], 'size'), ['fomo', 'size']);
  assertEquals(tapTag(['fomo', 'size'], 'fomo'), ['size']);
  assertEquals(tapTag(['fomo', 'size'], 'plan'), ['plan']);
});

Deno.test('what slips cost: each slip on its own, the dearest first, a trade with two counted once in all', () => {
  const g = byTag([trade(30, { tags: ['plan'] }), trade(-10, { tags: ['plan'] }), trade(-20, { tags: ['fomo', 'size'] }), trade(5, { tags: ['fomo'] }), trade(99)]);
  assertEquals([g.plan!.trades, g.plan!.pnl, g.plan!.winRate], [2, 20, 50]);
  assertEquals(g.slips.map((s) => [s.key, s.trades, s.pnl]), [['size', 1, -20], ['fomo', 2, -15]]);
  assertEquals([g.slipped!.trades, g.slipped!.pnl], [2, -15]);
  assertEquals(byTag([trade(1)]), { plan: null, slips: [], slipped: null });
});

Deno.test('strategies come the most used first, one’s own words after the known', () => {
  const list = [trade(1, { strategy: 'Scalp' }), trade(1, { strategy: 'My gap' }), trade(1, { strategy: 'My gap' }), trade(1, { strategy: 'Sweep' }), trade(1)];
  assertEquals(strategiesOf(list, ['Breakout', 'Scalp']), { known: ['Scalp', 'Breakout'], own: ['My gap', 'Sweep'] });
});

Deno.test('an average R speaks only of the trades that had a stop', () => {
  const s = stats([trade(10, { risk: 5, stop: 95 }), trade(50)]);
  assertEquals([s.avgR, s.withR, s.closed], [2, 1, 2]);
});

Deno.test('a price is read as it is written, a comma for thousands or for the decimals', () => {
  assertEquals(['84052.9', '84,052.9', '1,234,567', '$1 200', '0,5', '80.', '-3'].map(typed), [84052.9, 84052.9, 1234567, 1200, 0.5, 80, -3]);
  assertEquals(['', ' ', 'abc', '1.2.3'].map((v) => Number.isNaN(typed(v))), [true, true, true, true]);
});

Deno.test('a press on a row of the figures lists its trades', () => {
  const t = trade(5, { tags: ['fomo', 'size'], closedAt: Date.UTC(2026, 11, 8, 12) });
  assertEquals([{ by: 'pair', value: 'BTCUSDT' }, { by: 'side', value: 'Long' }, { by: 'strategy', value: 'No strategy' }, { by: 'tag', value: 'size' }, { by: 'day', value: localDay(t.closedAt!) }].map((f) => inFocus(t, f as Parameters<typeof inFocus>[1])), [true, true, true, true, true]);
  assertEquals(inFocus(t, { by: 'tag', value: 'plan' }), false);
  assertEquals(inFocus(trade(0, { status: 'open', exit: null, closedAt: null }), { by: 'day', value: localDay(id) }), false, 'an open one closed on no day');
});

Deno.test('how long it is held: counting while open, fixed once closed, nothing for one never in', () => {
  const at = { openedAt: 1_000_000, closedAt: null };
  assertEquals(heldFor({ status: 'open', ...at }, 1_090_000), 90_000);
  assertEquals(heldFor({ status: 'win', openedAt: 1_000_000, closedAt: 1_060_000 }, 9_999_999), 60_000);
  assertEquals([heldFor({ status: 'planned', openedAt: null, closedAt: null }, 5), heldFor({ status: 'cancelled', openedAt: 1, closedAt: 2 }, 5)], [null, null]);
  assertEquals([4, 5, 60, 60 * 24, 60 * 24 * 8].map((m) => holdOf({ status: 'win', openedAt: 0, closedAt: m * 60_000 })), ['Under 5 min', '5 to 30 min', '30 min to 2 h', '1 to 7 days', 'Over a week']);
  const s = stats([trade(9, { openedAt: 0, closedAt: 100 }), trade(-3, { openedAt: 0, closedAt: 300 }), trade(4, { openedAt: 0, closedAt: 200 })]);
  assertEquals([s.avgHold, s.avgHoldWin, s.avgHoldLoss, s.best, s.bestTrade!.exit, s.worstTrade!.exit], [200, 150, 300, 9, 109, 97]);
  assertEquals([stats([]).avgHold, stats([trade(1)]).worstTrade], [null, null]);
});

Deno.test('the curve knows how far under its highest it stands', () => {
  assertEquals(equityCurve([trade(10, { closedAt: 1 }), trade(-4, { closedAt: 2 }), trade(-1, { closedAt: 3 }), trade(9, { closedAt: 4 })]).map((p) => [p.total, p.down]), [[10, 0], [6, 4], [5, 5], [14, 0]]);
});

Deno.test('a sum beside others drops its cents from a hundred thousand up', () => {
  assertEquals([sumText(99999.4), sumText(-100000.6), sumText(12345678.9), sumText(0), sumText(null)], ['+$99,999.40', '−$100,001', '+$12,345,679', '$0.00', '—']);
});

Deno.test('a day whose trades had no stop has no R, which is not an R of 0', () => {
  const at = Date.UTC(2026, 11, 8, 12);
  const [a, b] = [trade(5, { closedAt: at, risk: 2 }), trade(5, { closedAt: at })];
  assertEquals([...dailyPnl([b]).values()].map((d) => d.r), [null]);
  assertEquals([...dailyPnl([a, b]).values()].map((d) => [d.r, d.trades]), [[2.5, 2]]);
});
