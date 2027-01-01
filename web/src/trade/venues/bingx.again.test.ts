// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * BingX's spot stream is back, and not yet telling: an order cancelled in that
 * moment, the answer lost, is told of by nothing, and what it held is free
 * again all the same.
 */
import './alone.ts';
import { assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { CALM, open, OWN } from './cex.trip.ts';

const g = globalThis as any;

Deno.test({
  name: 'bingx spot: what an order held is free again, cancelled as the stream came back and the answer lost',
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { c, x, net, clock, until, close } = await open('bingx', 7, { ...CALM, ...OWN.bingx });
    try {
      const free = () => c.state.holdings.find((h: any) => h.asset === 'USDT').available;
      assertEquals(await until(c.place({ coin: 'BTC/USDT', buy: true, size: 0.02, price: 40_000, kind: 'limit', tif: 'Gtc', guards: { ...DEFAULT_GUARDS, maxUsd: 0 } })), null);
      await clock.advance(3_000);
      assertEquals([x.free().USDT, free()], [99_200, 99_200]);

      // Up again, it takes two seconds over what it is asked to tell of.
      const { dialect } = net as any;
      const heard = dialect.heard.bind(dialect);
      dialect.heard = (s: any, text: string) => (s.line === 'spot' && text.includes('"sub"') ? clock.set(() => heard(s, text), 2_000) : heard(s, text));
      const opened = net.opened.length;
      net.drop('spot');
      for (let i = 0; i < 3_000 && !net.opened.slice(opened).some((u) => dialect.line(u) === 'spot'); i++) await clock.advance(10);
      await clock.advance(500);
      const real = net.fetch;
      g.fetch = async (url: string, init?: RequestInit) => {
        const answer = await real(url, init as any);
        if (String(init?.body).includes('/spot/v1/trade/cancel')) throw new TypeError('Failed to fetch');
        return answer;
      };
      const order = c.state.orders.find((o: any) => o.coin === 'BTC/USDT');
      await until(c.cancel([{ coin: order.coin, oid: order.oid }]));
      await clock.advance(5_000);
      assertEquals([x.free().USDT, free()], [100_000, 100_000]);
    } finally {
      close();
    }
  },
});
