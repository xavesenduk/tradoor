// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
// Hyperliquid's account side without a network: how an algo's own order is read back, and what is said as one closes.
import './alone.ts';
import { assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { hl, went } from './hl.harness.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
const child = { id: '0x7d0a4d0000000000000000000000abcd', coin: 'BTC', buy: true, size: 0.002, price: 45_100, tif: 'Ioc' as const, reduceOnly: false };

test("an algo's IOC slice whose answer was lost is found by its own id in the fills: counted, not sent again", () => {
  const { c, fills } = hl();
  assertEquals(c.childState(child).known, false);
  fills([{ coin: 'BTC', px: '45050', sz: '0.002', side: 'B', time: 1, dir: 'Open Long', closedPnl: '0', fee: '0.04', oid: 991, tid: 1, crossed: true, cloid: child.id }], true);
  const st = c.childState(child);
  assertEquals([st.open, st.filled, st.avg, st.known], [false, 0.002, 45_050, true]);
});

test("a real account's spot and other dexes' orders and fills are left out: tradoor trades its perpetuals only", () => {
  const { orders, fills, state } = hl();
  orders(['BTC', '@107', 'PURR/USDC', 'xyz:TSLA', 'kPEPE'].map((coin, i) => ({ coin, oid: i + 1, side: 'B', limitPx: '1', sz: '1', origSz: '1', timestamp: 1, orderType: 'Limit', tif: 'Gtc' })));
  assertEquals(state().orders.map((o) => o.coin), ['BTC', 'kPEPE']);
  fills(['@107', 'ETH', 'xyz:TSLA'].map((coin, i) => ({ coin, tid: i + 1, side: 'B', px: '1', sz: '1', time: i + 1, dir: 'Buy', closedPnl: '0', fee: '0', oid: i + 1 })), true);
  assertEquals(state().fills.map((f) => f.coin), ['ETH']);
});

const GONE = 'Order was never placed, already canceled, or filled. asset=0';
/** An account holding a coin with a TP and an SL, and an entry resting: `cancels` how the exchange answers each cancel, `left` what the book has too little to close. */
function holding(cancels: string[], left = 0, order?: (a: any) => ReturnType<typeof went> | undefined) {
  let n = 0;
  const h = hl((a, rig) => {
    if (a.type === 'cancel') return cancels.length ? went('cancel', a.cancels.map(() => ({ error: cancels[Math.min(n++, cancels.length - 1)] }))) : undefined;
    const said = order?.(a);
    if (said || !a.orders?.[0].t.limit) return said;
    rig.hold(left);
    return went('order', [{ filled: { totalSz: String(1 - left), avgPx: '45000', oid: 77 } }]);
  });
  h.hold(1);
  const o = (oid: number, orderType: string, triggerPx: string) => ({ coin: 'BTC', oid, side: triggerPx ? 'A' : 'B', limitPx: triggerPx || '40000', sz: triggerPx ? '0.0' : '1', origSz: triggerPx ? '0.0' : '1', timestamp: 1, orderType, isTrigger: !!triggerPx, triggerPx, triggerCondition: '', reduceOnly: !!triggerPx, isPositionTpsl: !!triggerPx, tif: triggerPx ? null : 'Gtc', children: [], cloid: null });
  h.orders([o(1, 'Limit', ''), o(5, 'Stop Market', '40000'), o(6, 'Take Profit Market', '50000')]);
  return h;
}

test('a stop refused: the position is never said to be guarded when it is not, nor the one there before lost unsaid', async () => {
  const { c, sent } = holding([], 0, (a) => (a.orders[0].t.trigger ? went('order', [{ error: 'Invalid TP/SL price. asset=0' }]) : undefined));
  const no = await c.exits('BTC', null, 41_000);
  // The new one goes on first: the one there before stays.
  assertMatch(no, /the one at 40000 stays/);
  assertEquals(sent.map((a) => a.type), ['order']);
});

test('a stop moved is never off before the new one is on, and the old one goes only then', async () => {
  const { c, sent, state } = holding([]);
  assertEquals(await c.move(state().orders.find((o) => o.trigger === 40_000), 41_000), null);
  assertEquals(sent.map((a) => a.type), ['order', 'cancel']);
  assertEquals([sent[0].grouping, sent[0].orders[0].s, sent[0].orders[0].t.trigger.triggerPx, sent[1].cancels], ['positionTpsl', '1', '41000', [{ a: 0, o: 5 }]]);
  const no = holding([], 0, () => went('order', [{ error: 'Invalid TP/SL price. asset=0' }]));
  assertMatch(await no.c.move(no.state().orders.find((o) => o.trigger === 40_000), 60_000), /the one at 40000 stays/);
  assertEquals(no.sent.map((a) => a.type), ['order']);
});

test('a position closed is closed: its TP and SL, gone with it, are no refusal; another reason is said as what it is', async () => {
  assertEquals(await holding([GONE]).c.flatten('BTC', DEFAULT_GUARDS), null);
  assertMatch(await holding([GONE, 'Too many cumulative requests']).c.flatten('BTC', DEFAULT_GUARDS), /^Closed, but its TP \/ SL could not be taken off: .*Too many cumulative requests/);
});

test('a close the book had too little for keeps the TP / SL on what is left, and says how much', async () => {
  const { c, sent } = holding([], 0.4);
  assertEquals(await c.flatten('BTC', DEFAULT_GUARDS), 'BTC: 0.4 still open, the book had too little near the price (its TP / SL are kept)');
  // The core sends what was left once more. Neither takes a TP / SL off.
  assertEquals([...new Set(sent.map((a) => a.type))], ['order']);
});

test('the kill switch closes every position though an entry filled just before it was cancelled', async () => {
  const { c, sent } = holding([GONE]);
  assertEquals(await c.flatten(null, DEFAULT_GUARDS), null);
  assertEquals(sent.map((a) => a.type), ['cancel', 'order', 'cancel']);
});

test("an order's id is tradoor's own; a market order's says so, and no other order's does", () => {
  const { c } = hl();
  const [market, limit] = [true, false].map((m) => Array.from({ length: 300 }, () => c.childId('BTC', m) as string));
  assertEquals(market!.filter((id) => !/^0x7d0a4d[0-9a-f]{26}$/.test(id)), []);
  assertEquals(limit!.filter((id) => !/^0x7d0a(?!4d)[0-9a-f]{28}$/.test(id)), []);
  assertEquals(new Set([...market!, ...limit!]).size, 600);
});

test('a leverage Hyperliquid does not take is refused with its reason, and the one before stays', async () => {
  const { c, state } = hl((a) => (a.type === 'updateLeverage' ? ({ status: 'err', response: 'Invalid leverage value' } as any) : undefined));
  const was = state().assetData.BTC?.leverage;
  const no = await c.leverage('BTC', 15, true);
  assertMatch(no!, /leverage/i);
  assertEquals(state().assetData.BTC?.leverage, was);
});
