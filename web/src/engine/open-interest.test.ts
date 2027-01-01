// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert@1';
import { coinOf, merge, oiBits, oiVenues, OI_ALL, OI_VENUES, stepFor } from './open-interest.ts';

Deno.test('the study, its venues, the coin and the step', () => {
  assertEquals(oiVenues('ema:50,oi:5:1:0'), 5);
  assertEquals(oiVenues('oi'), OI_ALL);
  assertEquals([oiVenues('oi:255:1'), oiVenues('oi:511'), oiVenues('oi:4095'), oiVenues('oi:3')], [OI_ALL, OI_ALL, OI_ALL, 3], 'all of them when saved is all of them now');
  assertEquals([oiVenues('oi:32767'), oiVenues('oi:65535'), oiVenues('oi:262143')], [OI_ALL, 65535, 262143], 'one that is in no total is asked for when it is ticked');
  assertEquals([...new Set(OI_VENUES.filter((_, i) => OI_ALL & (1 << i)).map((v) => v.split('-')[0]))], ['binance', 'bybit', 'okx', 'hyperliquid', 'gate', 'bitget'], 'a total is the six big exchanges');
  assertEquals([...new Set(OI_VENUES.filter((_, i) => !(OI_ALL & (1 << i))).map((v) => v.split('-')[0]))], ['deribit', 'blofin', 'bitfinex', 'kraken', 'htx'], 'and every market of theirs');
  assertEquals([oiBits(32767), oiBits(3), oiBits(0)], [OI_ALL, 3, 0], 'the boxes ticked are those asked for');
  assertEquals(oiVenues('ema:50'), null);
  assertEquals([coinOf('BTCUSDT'), coinOf('1000PEPEUSDT'), coinOf('ETHUSDC'), coinOf('BTCUSD')], ['BTC', '1000PEPE', 'ETH', 'BTC']);
  assertEquals([stepFor(60_000), stepFor(900_000), stepFor(14_400_000), stepFor(86_400_000)], [60_000, 900_000, 3_600_000, 86_400_000]);
});

Deno.test('a top-up replaces the steps from its first on', () => {
  const r = (time: number[]) => ({ time, open: time, high: time, low: time, close: time });
  assertEquals(merge(r([1, 2, 3]), r([3, 4])).time, [1, 2, 3, 4]);
  assertEquals(merge(r([1, 2]), r([])).time, [1, 2]);
});
