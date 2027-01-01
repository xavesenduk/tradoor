// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { PARTNER } from '../partner.ts';
import { DEFAULT_GUARDS, VENUE_INFO, VENUE_LIST } from '../protocol.ts';
import { BITGET } from '../core/bitget.ts';
import { login } from './bitget-api.ts';
import { bitget } from './bitget.harness.ts';
import { hmac256b64 } from './rest.ts';

Deno.test('a Bitget login is signed as its docs say: base64 of HMAC-SHA256 over time, GET and /user/verify', async () => {
  const c = { k: 'k', s: 'secret123', p: 'p' };
  assertEquals(((await login(c, 1_700_000_000_000, 'ms')) as any).args[0], { apiKey: 'k', passphrase: 'p', timestamp: '1700000000000', sign: 'n/p53Ym6xhAzk35TS9CWx1K1kHFuyORfMM6NM9Z99uY=' });
});

Deno.test("tradoor's Bitget partner code is in every build", () => {
  assertEquals(PARTNER.bitget, 'b59zu');
});

Deno.test('every venue the page lists has its fees, networks and chart market', () => {
  for (const v of VENUE_LIST) {
    const i = VENUE_INFO[v];
    assertEquals(i.chart.endsWith('-perp'), true);
    assertEquals(i.networks.length > 0, true);
    assertEquals(i.fee.taker >= i.fee.maker, true);
  }
});

Deno.test('a REST request signs its sorted query, or its JSON body, after the time, method and path', async () => {
  const conn = { creds: async () => ({ k: 'k', s: 'secret123', p: 'p' }), hub: { reach: { now: () => 1_700_000_000_000 } } } as never;
  const get = await BITGET.sign(conn, { method: 'GET', path: '/api/v3/trade/fills', query: 'limit=100&category=USDT-FUTURES', body: '', quiet: true } as never);
  assertEquals([get.query, get.headers!['ACCESS-SIGN']], ['category=USDT-FUTURES&limit=100', await hmac256b64('secret123', '1700000000000GET/api/v3/trade/fills?category=USDT-FUTURES&limit=100')]);
  const body = '{"category":"USDT-FUTURES","symbol":"BTCUSDT","leverage":"10"}';
  const post = await BITGET.sign(conn, { method: 'POST', path: '/api/v3/account/set-leverage', query: '', body, quiet: false } as never);
  assertEquals([post.query, post.headers!['ACCESS-SIGN']], ['', await hmac256b64('secret123', `1700000000000POST/api/v3/account/set-leverage${body}`)]);
});

Deno.test({
  name: 'an order sent over REST instead of the socket keeps its fields in REST spelling',
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { c, sent, rest } = bitget();
    const o = { coin: 'BTC', buy: true, size: 0.01, kind: 'limit', price: 44_000, tif: 'Gtc', guards: DEFAULT_GUARDS };
    c.there = false;
    assertEquals(await c.place({ ...o, tp: 46_000, sl: 43_000 }), null);
    assertEquals(await c.place({ ...o, buy: false, price: 46_000, reduceOnly: true }), null);
    const asked = rest.filter((r) => r.path === '/api/v3/trade/place-order').map(({ params: { clientOid: _, ...p } }) => p);
    const both = { category: 'USDT-FUTURES', symbol: 'BTCUSDT', qty: '0.0100', orderType: 'limit', timeInForce: 'gtc' };
    assertEquals([sent.length, asked[0].takeProfit, asked[0].stopLoss, asked[0].takeprofit], [0, '46000.0', '43000.0', undefined]);
    assertEquals(asked[1], { ...both, side: 'sell', price: '46000.0', reduceOnly: 'yes' });
  },
});
