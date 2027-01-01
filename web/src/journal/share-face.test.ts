// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert';
import type { Trade } from './model.ts';
import { figuresOfTrade, FIRST, standing } from './share-face.ts';

const at = Date.UTC(2026, 11, 1, 12);
const trade = (t: Partial<Trade> = {}): Trade => ({
  id: 1, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: at, entry: 100, stop: 95, target: 130, risk: 5, qty: 1, leverage: 10,
  status: 'win', openedAt: at, closedAt: at + 3_600_000, exit: 110, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});

Deno.test('a trade has its return on the margin, its R where it had a stop, and its money', () => {
  assertEquals(figuresOfTrade(trade()), { pct: 100, r: 2, money: 10 });
  assertEquals(figuresOfTrade(trade({ stop: 100, risk: 0 })), { pct: 100, money: 10 });
  assertEquals(figuresOfTrade(trade({ status: 'open', exit: null, closedAt: null })), {}, 'nothing to share of one still open');
});

Deno.test('money is on a picture only where the reader picked it', () => {
  const has = { pct: 100, r: 2, money: 10 };
  assertEquals(standing(FIRST, has), { big: 'pct', small: ['r'] });
  assertEquals(standing({ big: 'money', show: ['pct'] }, has), { big: 'money', small: ['pct'] });
  // R was picked large and this one has none: the return takes its place, never the money.
  assertEquals(standing({ big: 'r', show: [] }, { pct: 100, money: 10 }), { big: 'pct', small: [] });
  assertEquals(standing({ big: 'r', show: [] }, { money: 10 }), { big: null, small: [] });
  assertEquals(standing({ big: 'pct', show: ['money', 'pct'] }, has), { big: 'pct', small: ['money'] }, 'the large one is not said twice');
});
