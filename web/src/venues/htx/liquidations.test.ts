// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert@1';
import { FakeTime } from 'jsr:@std/testing@1/time';
import { LIQUIDATIONS } from './liquidations.ts';

Deno.test('HTX sends each liquidation twice, and it counts once, by its later stamp', () => {
  using clock = new FakeTime();
  const out: [number, number, boolean][] = [];
  const socket = LIQUIDATIONS['htx-perp']!();
  const send = (created_at: number, direction: string, amount: number, contract = 'BTC-USDT') =>
    socket.read(
      { op: 'notify', topic: `public.${contract}.liquidation_orders`, data: [{ contract_code: contract, direction, offset: 'close', amount, price: 59849.4, created_at }] },
      (_, m) => m.kind === 'liquidation' && out.push([m.time, m.qty, m.long]),
    );
  // As recorded 2026-12-01: 4 ms apart, a short closed out.
  send(1796091311562, 'sell', 0.068);
  assertEquals(out, []);
  send(1796091311566, 'buy', 0.068);
  assertEquals(out.splice(0), [[1796091311566, 0.068, false]]);
  // The later one first.
  send(2_000_006, 'buy', 1);
  send(2_000_000, 'sell', 1);
  assertEquals(out.splice(0), [[2_000_006, 1, false]]);
  // Another size, another coin, or a second later is another one: alone, each counts after a second.
  send(3_000_000, 'sell', 1);
  send(3_000_001, 'buy', 2);
  send(3_000_002, 'buy', 1, 'ETH-USDT');
  send(3_001_000, 'buy', 1);
  clock.tick(999);
  assertEquals(out, []);
  clock.tick(1);
  assertEquals(out.length, 4);
});
