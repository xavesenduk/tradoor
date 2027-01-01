// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * The kill switch pressed while an order still waits for its line, for the key
 * or for its turn: one that opens a position does not go after it, on any
 * exchange; one that closes does.
 */
import './alone.ts';
import { assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS, type OrderRequest } from '../protocol.ts';
import { bitget } from './bitget.harness.ts';
import { rig } from './cex.harness.ts';
import { gate } from './gate.harness.ts';
import { hl } from './hl.harness.ts';
import { lt } from './lighter.harness.ts';

/** An account; whether an order went; and its line, there only once `open` is over. */
interface Held {
  c: any;
  went: () => boolean;
}
const cex = (name: 'binance' | 'bybit' | 'okx', op: RegExp) => (): Held => {
  const r = rig(name);
  return { c: r.c, went: () => r.asked().some((s: any) => op.test(s.op)) };
};
const ALL: Record<string, () => Held> = {
  binance: cex('binance', /^order\.place$/),
  bybit: cex('bybit', /order\.create$|\/order\/create$/),
  okx: cex('okx', /^order$|\/trade\/order$/),
  bitget: () => {
    const { c, sent } = bitget();
    return { c, went: () => sent.some((m) => m.topic === 'place-order') };
  },
  gate: () => {
    const { c, sent } = gate({ lists: { '/positions': [], '/accounts': {} } });
    return { c, went: () => sent.some((m) => m.channel === 'futures.order_place') };
  },
  hyperliquid: () => {
    const { c, sent } = hl();
    return { c, went: () => sent.some((a) => a.type === 'order') };
  },
  lighter: () => {
    const { c, sent } = lt();
    return { c, went: () => sent.some((t) => t.op === 'order') };
  },
};

for (const [name, account] of Object.entries(ALL)) {
  Deno.test({
    name: `${name}: an order waiting for its line as the kill switch is pressed goes only if it closes`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      for (const reduceOnly of [false, true]) {
        const { c, went } = account();
        let up = () => {};
        const open = new Promise<void>((done) => (up = done));
        const act = c.act.bind(c);
        c.act = (a: any) => (a.do === 'ready' ? void open.then(() => act(a)) : act(a));
        const order: OrderRequest = { coin: 'BTC', buy: true, size: 0.01, kind: 'limit', price: 44_000, reduceOnly, guards: DEFAULT_GUARDS };
        const asked = c.place(order);
        await new Promise((done) => setTimeout(done, 5));
        const off = c.flatten(null, DEFAULT_GUARDS);
        await new Promise((done) => setTimeout(done, 5));
        up();
        const no = await asked;
        if (!reduceOnly) assertMatch(String(no), /kill switch was pressed/);
        assertEquals(went(), reduceOnly);
        await off;
      }
    },
  });
}
