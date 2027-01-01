// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Coins priced far below a cent's millionth (BABYDOGE near 0.000000000228 on spot, SATS near 0.00000000615):
 * the price that goes to the exchange is the one asked for, in full, on the market's own step. Cut at twelve
 * decimals, a step of thirteen sent "0" on Bybit and lost the last figure on Bitget.
 */
import { assertEquals } from 'jsr:@std/assert';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { bitget } from './bitget.harness.ts';
import { rig, type Name } from './cex.harness.ts';
import { gate } from './gate.harness.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
const BOOK = { bid: 2.281e-10, ask: 2.285e-10 };

// What a limit order's price is called in each exchange's own message.
const PRICE: Partial<Record<Name, string>> = { binance: 'price', bybit: 'price', okx: 'px', bingx: 'price' };
/** The pair as an exchange lists it. */
const SMALL: Partial<Record<Name, unknown>> = {
  binance: { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', isSpotTradingAllowed: true, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.0000000000001' }, { filterType: 'LOT_SIZE', minQty: '1', stepSize: '1' }, { filterType: 'NOTIONAL', minNotional: '1' }] },
  bybit: { symbol: 'BTCUSDT', status: 'Trading', baseCoin: 'BTC', quoteCoin: 'USDT', lotSizeFilter: { basePrecision: '1', minOrderQty: '1', minOrderAmt: '1' }, priceFilter: { tickSize: '0.0000000000001' } },
  okx: { instId: 'BTC-USDT', instIdCode: 3, state: 'live', baseCcy: 'BTC', quoteCcy: 'USDT', lotSz: '1', minSz: '1', tickSz: '0.0000000000001' },
  bingx: { symbol: 'BTC-USDT', status: 1, apiStateBuy: true, apiStateSell: true, tickSize: 1e-13, stepSize: 1, minQty: 1, minNotional: 1 },
};
for (const [name, key] of Object.entries(PRICE) as [Name, string][]) {
  test(`${name}: a spot order at 0.0000000002283 goes out at that price`, async () => {
    const r = rig(name);
    r.hub.listed([SMALL[name]], true);
    r.hub.books['BTC/USDT'] = BOOK;
    assertEquals(await r.c.place({ coin: 'BTC/USDT', buy: true, size: 1e11, kind: 'limit', price: 2.283e-10, tif: 'Gtc', guards: DEFAULT_GUARDS }), null);
    const [s, ...more] = r.asked();
    assertEquals(more, []);
    assertEquals(String(s!.rows[0][key]), '0.0000000002283');
  });
}

test('bitget: a spot order at 0.0000000002283 goes out at that price', async () => {
  const { c, sent } = bitget();
  c.hub.listed([{ symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'online', pricePrecision: '13', quantityPrecision: '0', minOrderQty: '1', minOrderAmount: '1' }], true);
  c.hub.books['BTC/USDT'] = BOOK;
  assertEquals(await c.place({ coin: 'BTC/USDT', buy: true, size: 1e11, kind: 'limit', price: 2.283e-10, tif: 'Gtc', guards: DEFAULT_GUARDS }), null);
  assertEquals(sent.filter((m) => m.topic === 'place-order').map((m) => m.args[0].price), ['0.0000000002283']);
});

test('gate: a spot order at 0.0000000002283 goes out at that price', async () => {
  const { c, spot } = gate({ spot: true });
  c.hub.listed([{ id: 'BTC_USDT', base: 'BTC', quote: 'USDT', trade_status: 'tradable', precision: 13, amount_precision: 0, min_base_amount: '1', min_quote_amount: '1' }], true);
  c.hub.books['BTC/USDT'] = BOOK;
  assertEquals(await c.place({ coin: 'BTC/USDT', buy: true, size: 1e11, kind: 'limit', price: 2.283e-10, tif: 'Gtc', guards: DEFAULT_GUARDS }), null);
  assertEquals(spot.map((m) => m.payload.req_param.price), ['0.0000000002283']);
});
