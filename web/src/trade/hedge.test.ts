// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { leastUsd, planHedge } from './hedge.ts';

const RULES = { minUsd: 10, szDecimals: 4 };

Deno.test('a short is hedged with a long of the other coin, its share of the value', () => {
  const p = planHedge({ size: -0.01064, value: -494.8 }, 0.3, 1434.7, 0, RULES)!;
  assertEquals(p.buy, true);
  assertEquals(Math.round(p.usd * 100) / 100, 148.35);
  assertEquals(Math.round(p.size * 1e4) / 1e4, 0.1034);
  assertEquals(p.effect, 'new');
});

Deno.test('a long is hedged with a short', () => {
  const p = planHedge({ size: 0.5, value: 1000 }, 1, 100, 0, RULES)!;
  assertEquals([p.buy, p.usd, p.size], [false, 1000, 10]);
});

Deno.test('under the exchange minimum, or with no price, nothing', () => {
  assertEquals(planHedge({ size: -0.001, value: -46 }, 0.2, 1434, 0, RULES), null);
  assertEquals(planHedge({ size: -1, value: -1000 }, 0.5, 0, 0, RULES), null);
  assertEquals(planHedge({ size: 0, value: 0 }, 1, 100, 0, RULES), null);
});

Deno.test('the share stays within 0 to 100%', () => {
  assertEquals(planHedge({ size: -1, value: -1000 }, 3, 100, 0, RULES)!.usd, 1000);
});

Deno.test('what it does to a position already held in that coin', () => {
  const short = { size: -1, value: -1000 };
  // A long ETH hedge on top of a long ETH: adds; against an ETH short: smaller, or turned round.
  assertEquals(planHedge(short, 0.5, 100, 2, RULES)!.effect, 'adds');
  assertEquals(planHedge(short, 0.5, 100, -10, RULES)!.effect, 'reduces');
  assertEquals(planHedge(short, 0.5, 100, -2, RULES)!.effect, 'flips');
});

Deno.test('the exchange has its own minimum, and a coin its own step', () => {
  const short = { size: -0.002, value: -99 };
  // $49.50 is over Bitget's $5, and under one step of 0.001 BTC at 50,000.
  assertEquals(planHedge(short, 0.07, 100, 0, { minUsd: 5, szDecimals: 2 })!.size, 0.06);
  assertEquals(planHedge(short, 0.5, 50_000, 0, { minUsd: 5, szDecimals: 3 }), null);
  assertEquals(leastUsd(50_000, { minUsd: 5, szDecimals: 3 }), 50);
  assertEquals(leastUsd(1434, { minUsd: 10, szDecimals: 4 }), 10);
});
