// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/** Funding paid and taken, as each exchange lists it: tradoor's own sign (paid is below zero), the coin's own name, and nothing that is no funding. */
import './alone.ts';
import { assertEquals } from 'jsr:@std/assert';
import { bitget } from './bitget.harness.ts';
import { rig, type Name } from './cex.harness.ts';
import { gate } from './gate.harness.ts';
import { hl } from './hl.harness.ts';
import { lt } from './lighter.harness.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name: `funding: ${name}`, fn, sanitizeOps: false, sanitizeResources: false });
/** Lately, on a whole second. */
const AT = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;
const since = AT - 86_400_000;

/** An account whose reads of `path` are answered with this. */
function listing(name: Name, path: RegExp, rows: unknown): { fundingHistory(since: number): Promise<unknown> } {
  const r = rig(name);
  const signed = r.hub.reach.signed;
  r.hub.reach.signed = async (...a: any[]) => {
    const said = await signed(...a);
    if (!path.test(a[2].path)) return said;
    return { json: name === 'binance' ? rows : name === 'bybit' ? { retCode: 0, retMsg: 'OK', result: { list: rows } } : { code: name === 'okx' ? '0' : 0, msg: '', data: rows }, status: 200, refused: null };
  };
  return r.c;
}

test('Binance: what was paid or taken; a fee, and a coin not listed, are left out', async () => {
  const c = listing('binance', /\/income$/, [
    { symbol: 'BTCUSDT', incomeType: 'FUNDING_FEE', income: '-0.37500000', time: AT },
    { symbol: 'BTCUSDT', incomeType: 'COMMISSION', income: '-1', time: AT },
    { symbol: 'OLDUSDT', incomeType: 'FUNDING_FEE', income: '-1', time: AT },
  ]);
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT, amount: -0.375, rate: NaN, size: 0 }]);
});

test("Bybit: a settlement with its rate and size; a trade's row is none", async () => {
  const c = listing('bybit', /transaction-log$/, [
    { symbol: 'BTCUSDT', type: 'SETTLEMENT', funding: '-0.375', feeRate: '0.0001', size: '0.02', transactionTime: `${AT}` },
    { symbol: 'BTCUSDT', type: 'TRADE', funding: '', transactionTime: `${AT}` },
  ]);
  assertEquals(await c.fundingHistory(AT - 1000), [{ coin: 'BTC', time: AT, amount: -0.375, rate: 0.0001, size: 0.02 }]);
});

test('OKX: a bill of its kind, in coins', async () => {
  const c = listing('okx', /account\/bills/, [
    { instId: 'BTC-USDT-SWAP', type: '8', balChg: '-0.375', sz: '2', ts: `${AT}` },
    { instId: 'BTC-USDT-SWAP', type: '2', balChg: '-1', sz: '2', ts: `${AT}` },
  ]);
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT, amount: -0.375, rate: NaN, size: 0.02 }]);
});

test('BingX: what each settlement paid', async () => {
  const c = listing('bingx', /\/user\/income$/, [
    { symbol: 'BTC-USDT', incomeType: 'FUNDING_FEE', income: '-0.12', time: AT, tranId: '1' },
    { symbol: 'BTC-USDT', incomeType: 'REALIZED_PNL', income: '3', time: AT, tranId: '2' },
  ]);
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT, amount: -0.12, rate: NaN, size: 0 }]);
});

test('Bitunix: what a closed position paid in all, a second before it closed', async () => {
  const c = listing('bitunix', /get_history_positions$/, { positionList: [{ positionId: '1', symbol: 'BTCUSDT', funding: '-0.42', ctime: `${AT - 60_000}`, mtime: `${AT}` }, { positionId: '2', symbol: 'BTCUSDT', funding: '0', ctime: `${AT - 60_000}`, mtime: `${AT}` }] });
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT - 1000, amount: -0.42, rate: NaN, size: 0 }]);
});

test('Bitget: in is taken, out paid, whatever sign the amount has; other records and unknown symbols left out', async () => {
  const { c } = bitget();
  const rows = [
    { symbol: 'BTCUSDT', type: 'CONTRACT_MAIN_SETTLE_FEE_USER_OUT', amount: '0.95', positionAmount: '0.02', ts: `${AT}` },
    { symbol: 'BTCUSDT', type: 'CONTRACT_MAIN_SETTLE_FEE_USER_IN', amount: '-0.3', ts: `${AT - 1000}` },
    { symbol: 'BTCUSDT', type: 'ORDER_DEALT_IN', amount: '5', ts: `${AT}` },
    { symbol: 'XYZUSDT', type: 'CONTRACT_MAIN_SETTLE_FEE_USER_IN', amount: '1', ts: `${AT}` },
  ];
  let asked = 0;
  // Asked for a kind at a time: all of it here with the first.
  c.rest = async (_: string, path: string) => ({ error: null, data: { list: /financial-records$/.test(path) && !asked++ ? rows : [] } });
  assertEquals((await c.fundingHistory(since)).map((f: any) => [f.coin, f.time, f.amount, f.rate, f.size]), [['BTC', AT, -0.95, NaN, 0.02], ['BTC', AT - 1000, 0.3, NaN, 0]]);
});

test("Gate: the account book's seconds kept whole in ms, the change as paid or taken", async () => {
  const { c } = gate({ lists: { '/account_book': [{ time: AT / 1000 + 0.123, change: '-0.0123', balance: '100', type: 'fund', text: 'BTC_USDT:123', contract: 'BTC_USDT' }] } });
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT + 123, amount: -0.0123, rate: NaN, size: 0 }]);
});

test("Hyperliquid: usdc is what the account got (a short paying it below zero), the position's size signed", async () => {
  const { c } = hl();
  const read = c.hub.own.read;
  c.hub.own.read = async (hub: unknown, path: string, body: string) =>
    JSON.parse(body).type === 'userFunding' ? JSON.stringify([{ time: AT, hash: '0x0', delta: { type: 'funding', coin: 'BTC', usdc: '-2.761944', szi: '-286.11', fundingRate: '-0.0001742969', nSamples: null } }]) : read(hub, path, body);
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT, amount: -2.761944, rate: -0.0001742969, size: -286.11 }]);
});

test('Lighter: seconds to ms, the market to its coin, a short signed', async () => {
  const { c } = lt();
  const get = c.hub.reach.get;
  const row = { timestamp: AT / 1000, market_id: 1, funding_id: 9, change: '-0.42', discount: '0', rate: '0.0001', position_size: '0.5', position_side: 'short' };
  c.hub.reach.get = async (url: string) => (/positionFunding/.test(url) ? new Response(JSON.stringify({ code: 200, position_fundings: [row, { ...row, market_id: 7 }] })) : get(url));
  assertEquals(await c.fundingHistory(since), [{ coin: 'BTC', time: AT, amount: -0.42, rate: 0.0001, size: -0.5 }]);
});
