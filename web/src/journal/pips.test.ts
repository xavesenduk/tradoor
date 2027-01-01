// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
import { assertEquals } from 'jsr:@std/assert';
import { deepestFall, equityCurve, type Trade } from './model.ts';
import { dailyPips, pipOf, pipsBetween, pipsNumber, tradePips } from './pips.ts';

let id = 0;
const trade = (market: string, side: Trade['side'], entry: number, exit: number | null, t: Partial<Trade> = {}): Trade => ({
  id: ++id, drawingId: null, tracked: true, market, side, timeframe: '', startAt: id, entry, stop: entry, target: entry, risk: 0, qty: 1, leverage: 1,
  status: exit === null ? 'open' : 'closed', openedAt: id, closedAt: exit === null ? null : id + 1, exit, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});

Deno.test('a pip of gold is ten cents, of silver a cent, under every name an exchange gives them', () => {
  assertEquals(['binance-perp:XAUUSDT', 'bybit-perp:XAUTPERP', 'hyperliquid-perp:GOLDUSD', 'okx-spot:PAXGUSDT', 'aster-perp:XAUUSD1', 'woofi-perp:XAUGOLDUSDC', 'binance-spot:XAUTU'].map((m) => pipOf(m, 3560)), Array(7).fill(0.1));
  assertEquals(['gate-perp:XAGUSDT', 'mexc-perp:SILVERUSDC', 'lighter-perp:XAGUSD'].map((m) => pipOf(m, 41)), [0.01, 0.01, 0.01]);
});

Deno.test('a pip of two currencies is the fourth decimal, against the yen the second', () => {
  assertEquals(['kraken-spot:EURUSD', 'binance-spot:EURUSDT', 'bybit-perp:GBPUSDUSDT', 'lighter-perp:AUDUSDUSD', 'kraken-spot:EURGBP', 'lighter-perp:USDCHFUSD'].map((m) => pipOf(m, 1.1)), Array(6).fill(0.0001));
  assertEquals([pipOf('bybit-perp:USDJPYUSDT', 162.1), pipOf('hyperliquid-perp:JPYUSD', 162.3), pipOf('mexc-perp:JPYUSDT', 0.00615)], [0.01, 0.01, null]);
});

Deno.test('coins, stocks, stablecoins and what only looks like gold have none', () => {
  assertEquals(['binance-perp:BTCUSDT', 'binance-spot:USDCUSDT', 'binance-spot:PAXGBTC', 'gate-spot:XAU3LUSDT', 'bitget-spot:RGOLDUSDT', 'mexc-perp:GOLDCIRSTOCKUSDT', 'bitget-perp:FOXAUSDT', 'binance-spot:EURCUSDT', 'kraken-spot:USDTUSD', 'index:TOTAL'].map((m) => pipOf(m, 100)), Array(10).fill(null));
});

Deno.test('what a trade made in pips: up for a short that fell, nothing while it is open', () => {
  assertEquals(tradePips(trade('binance-perp:XAUUSDT', 'long', 3560, 3563.5)), 35);
  assertEquals(tradePips(trade('binance-perp:XAUUSDT', 'short', 3560, 3563.5)), -35);
  assertEquals(tradePips(trade('kraken-spot:EURUSD', 'short', 1.0831, 1.08)), 31);
  assertEquals(tradePips(trade('binance-perp:XAUUSDT', 'short', 3560, 3560)), 0);
  assertEquals([tradePips(trade('binance-perp:XAUUSDT', 'long', 3560, null)), tradePips(trade('binance-perp:BTCUSDT', 'long', 100, 110))], [null, null]);
  assertEquals(pipsBetween('binance-perp:XAUUSDT', 0, 3560), null);
});

Deno.test('a day’s pips come together, and a day of coins alone has none', () => {
  const at = Date.UTC(2026, 11, 8, 12);
  const days = dailyPips([trade('binance-perp:XAUUSDT', 'long', 3560, 3563.5, { closedAt: at }), trade('gate-perp:XAUUSDT', 'long', 3560, 3559, { closedAt: at }), trade('binance-perp:BTCUSDT', 'long', 100, 110, { closedAt: at - 3 * 86_400_000 })]);
  assertEquals([...days.values()], [25]);
});

Deno.test('pips are written with a tenth while they are few', () => {
  assertEquals([35.2, -4, 0, 1240.4, 99.96].map((v) => pipsNumber(v)), ['+35.2', '−4', '0', '+1,240', '+100']);
  assertEquals(pipsNumber(45, false), '45');
});

Deno.test('the deepest fall runs from the last high before it to its bottom', () => {
  const made = (...steps: number[]) => deepestFall(equityCurve(steps.map((v, i) => trade('binance-perp:BTCUSDT', 'long', 1000, 1000 + v, { closedAt: i + 1 }))));
  assertEquals(made(10, 20, -5, -10, 30, -8), { from: 1, to: 3 });
  assertEquals(made(-5, -10, 40), { from: -1, to: 1 }, 'from the start, before any trade');
  assertEquals(made(10, -5, 5, -8), { from: 2, to: 3 }, 'back at the high: from there');
  assertEquals([made(5, 5), made()], [null, null]);
});
