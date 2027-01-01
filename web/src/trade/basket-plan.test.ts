// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { basketPnl, closeOrder, roundDown, topWorth, type OpenLeg } from './basket-plan.ts';

const leg = (o: Partial<OpenLeg> = {}): OpenLeg => ({ account: 'a', coin: 'BTC', buy: true, size: 0.002, entry: 50000, ...o });

Deno.test('a size is cut down to the coin decimals, never up', () => {
  assertEquals(roundDown(0.0019999, 4), 0.0019);
  assertEquals(roundDown(0.003, 3), 0.003);
  assertEquals(roundDown(12.9, 0), 12);
});

Deno.test('a leg held on its side closes reduce-only, no more than is held', () => {
  assertEquals(closeOrder(leg(), 0.005), { buy: false, size: 0.002, reduceOnly: true });
  assertEquals(closeOrder(leg(), 0.001), { buy: false, size: 0.001, reduceOnly: true });
  assertEquals(closeOrder(leg({ buy: false }), -0.004), { buy: true, size: 0.002, reduceOnly: true });
});

Deno.test('a leg closed by hand already has nothing to close', () => {
  assertEquals(closeOrder(leg(), 0), null);
  assertEquals(closeOrder(leg({ buy: false }), 0), null);
});

Deno.test('an old basket never adds to a newer position held the other way', () => {
  // 2026-12-26: a short basket closed by hand, then Close with a long held: it bought 0.002 more.
  assertEquals(closeOrder(leg({ buy: false }), 0.002), null);
  assertEquals(closeOrder(leg(), -0.00728), null);
});

Deno.test('whatever is held, a close is reduce-only, against what is held, and never past none', () => {
  for (const buy of [true, false]) {
    for (const size of [0.001, 0.002, 3, 1e9]) {
      for (const held of [-1e9, -5, -0.002, -0.0005, -0, 0, 0.0005, 0.002, 5, 1e9, NaN]) {
        const o = closeOrder(leg({ buy, size }), held);
        if (!o) continue;
        const after = held + (o.buy ? o.size : -o.size);
        assertEquals([o.reduceOnly, o.size > 0, o.size <= size, Math.abs(after) < Math.abs(held), after === 0 || after > 0 === held > 0], [true, true, true, true, true], `${buy} ${size} ${held}`);
      }
    }
  }
});

Deno.test('a basket made money on its long and its short', () => {
  const legs = [leg(), leg({ coin: 'ETH', buy: false, size: 0.1, entry: 1500 })];
  const p = basketPnl(legs, (l) => (l.coin === 'BTC' ? 51000 : 1400));
  assertEquals([p.pnl, p.value, p.known], [2 + 10, 102 + 140, true]);
});

Deno.test('a leg with no price leaves the basket not known', () => {
  assertEquals(basketPnl([leg()], () => 0).known, false);
  assertEquals(basketPnl([], () => 1).known, false);
});

Deno.test('the most a basket is worth is set by the account with the least room', () => {
  // One account, 50/50 at 10x and 5x: each dollar takes 0.05 + 0.1 of margin.
  assertEquals(Math.round(topWorth([{ account: 'a', weight: 50, leverage: 10 }, { account: 'a', weight: 50, leverage: 5 }], () => 150)), 1000);
  // Two accounts: b has room for 2000 of its half, a for 400 of its half.
  const two = [{ account: 'a', weight: 1, leverage: 1 }, { account: 'b', weight: 1, leverage: 1 }];
  assertEquals(topWorth(two, (id) => (id === 'a' ? 200 : 1000)), 400);
  assertEquals(topWorth([], () => 100), 0);
});
