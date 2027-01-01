// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert@1';
import { flowFlat, flowQuery, readUsd, shortUsd, typedSize } from './flow.ts';

Deno.test('a size is written short and read back', () => {
  assertEquals(shortUsd(5_000_000), '5M');
  assertEquals(shortUsd(2_500_000), '2.5M');
  assertEquals(shortUsd(750_000), '750K');
  assertEquals(shortUsd(1_200_000_000), '1.2B');
  assertEquals(shortUsd(400), '400');
  for (const size of [5_000_000, 2_500_000, 750_000, 400]) assertEquals(readUsd(shortUsd(size)), size, `${size} survives the round trip`);
});

Deno.test('the ways a size is typed', () => {
  assertEquals(readUsd('5m'), 5_000_000);
  assertEquals(readUsd(' $2.5M '), 2_500_000);
  assertEquals(readUsd('750,000'), 750_000);
  assertEquals(readUsd('1b'), 1_000_000_000);
  assertEquals(readUsd(''), null);
  assertEquals(readUsd('0'), null, 'a threshold of nothing is not one');
  assertEquals(readUsd('five million'), null);
});

Deno.test('a size typed is shown again to its last figure', () => {
  for (const [v, text] of [[5_000_000, '5M'], [1_234_567, '1.234567M'], [750_000, '750K'], [48.5, '48.5'], [0.05, '0.05'], [2.5e9, '2.5B']] as const) {
    assertEquals(typedSize(v), text);
    assertEquals(readUsd(text), v);
  }
});

Deno.test('a chart asks for its own least size, or leaves it to the Flow panel', () => {
  assertEquals(flowQuery('binance-perp:BTCUSDT', false, NaN), 'flow/minutes?market=binance-perp%3ABTCUSDT');
  assertEquals(flowQuery('binance-perp:BTCUSDT', true, NaN), 'flow/minutes?market=binance-perp%3ABTCUSDT', 'no size, no unit to read it in');
  assertEquals(flowQuery('binance-perp:BTCUSDT', false, 750_000), 'flow/minutes?market=binance-perp%3ABTCUSDT&min=750000');
  assertEquals(flowQuery('binance-perp:BTCUSDT', true, 12.5), 'flow/minutes?market=binance-perp%3ABTCUSDT&min=12.5&coins=1');
  assertEquals(flowQuery('binance-perp:BTCUSDT', false, 1e6, 2), 'orders?days=2&market=binance-perp%3ABTCUSDT&min=1000000', 'single orders, of the days before today too');
  assertEquals(flowQuery('binance-perp:BTCUSDT', false, NaN, 1), 'orders?days=1&market=binance-perp%3ABTCUSDT', 'the largest of them');
});

Deno.test('the marks, larger as they double, in dollars or in coins', () => {
  const marks = (...sizes: number[]) => sizes.map((deltaUsd, i) => ({ at: i, price: 50_000, deltaUsd }));
  const radii = (flat: Float64Array) => [...flat].filter((_, i) => i % 4 === 3);
  assertEquals([...flowFlat(marks(2_000_000, -1_000_000), false)], [0, 50_000, 2_000_000, 6, 1, 50_000, -1_000_000, 4]);
  assertEquals([...flowFlat(marks(2_000_000, -1_000_000), true)], [0, 50_000, 40, 6, 1, 50_000, -20, 4]);
  assertEquals(radii(flowFlat(marks(8, 4, 2, 1), false)), [10, 8, 6, 4], 'two pixels a doubling');
  assertEquals(radii(flowFlat(marks(64, 8, 1), false)), [10, 7, 4], 'less where they run further apart, so none is cut to the largest');
  assertEquals(flowFlat([], false).length, 0);
  assertEquals(radii(flowFlat(marks(5), false)), [4], 'one alone');
});
