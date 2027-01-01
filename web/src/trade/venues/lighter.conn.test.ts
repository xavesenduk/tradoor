// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
// Lighter's account side without a network: what a live account's lists carry that a testnet one's did not, and what is said of an order.
import './alone.ts';
import { assertAlmostEquals, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { guard, lt, order, trade } from './lighter.harness.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

test('spot orders and trades are left out, by their name: the market number does not tell', () => {
  const { orders, trades, state } = lt();
  orders([order('1', { market_symbol: 'ETH/USDC', market_index: 2048 }), order('2', { market_symbol: 'NEW', market_index: 16733 })]);
  assertEquals(state().orders.map((x) => x.coin), ['NEW']);
  trades([trade(), trade({ trade_id: 2, trade_id_str: '2', market_id: 2048, market_symbol: 'ETH/USDC' })]);
  assertEquals(state().fills.map((f) => f.coin), ['BTC']);
});

test("an order's number goes back to the last figure: past the thirtieth market it is longer than a number holds", async () => {
  const { c, sent, orders, trades, state } = lt();
  const row = (id: string) => order(id, { market_symbol: 'NVDA', market_index: 110, price: '180.000', initial_base_amount: '1.000', remaining_base_amount: '1.000' });
  orders([row('31243722692189773'), row('31243722692189774')]);
  const [first, second] = state().orders.slice().sort((a, b) => a.oid - b.oid);
  assertEquals(state().orders.length, 2);
  // A fill is of the order it filled, whatever told of it first.
  trades([trade({ market_id: 110, market_symbol: 'NVDA', bid_id: '#31243722692189773', bid_id_str: '31243722692189773' })]);
  assertEquals(state().fills[0]!.oid, first!.oid);
  assertEquals(await c.move(first, 181), null);
  assertEquals(await c.cancel([first, second]), null);
  assertEquals(sent.map((r) => r.index), ['31243722692189773', '31243722692189773', '31243722692189774']);
});

test("a premium account's fee is counted, the taker's or the maker's; a standard one's is none", () => {
  const fee = (o: object) => {
    const { trades, state } = lt();
    trades([trade(o)]);
    return state().fills[0]!.fee;
  };
  assertAlmostEquals(fee({ taker_fee: 280, maker_fee: 40 }), 0.126);
  assertAlmostEquals(fee({ taker_fee: 280, maker_fee: 40, is_maker_ask: false }), 0.018);
  assertEquals(fee({}), 0);
});

test('what a close made is worked out where the stream leaves it out, and taken as it is where it does not', () => {
  const made = (o: object) => {
    const { trades, state } = lt();
    trades([trade({ size: '0.01', price: '45000', ...o })]);
    return state().fills[0]!;
  };
  // Bought back, a short of 0.02 opened at 46,000: half of it.
  assertAlmostEquals(made({ taker_position_size_before: '-0.02', taker_entry_quote_before: '920' }).pnl, 10);
  // A long added to makes nothing; one turned round makes what was held.
  assertEquals(made({ taker_position_size_before: '0.02', taker_entry_quote_before: '920' }).pnl, 0);
  assertAlmostEquals(made({ taker_position_size_before: '-0.004', taker_entry_quote_before: '184' }).pnl, 4);
  assertEquals(made({ bid_account_pnl: '-1.5', taker_position_size_before: '-0.02', taker_entry_quote_before: '920' }).pnl, -1.5);
});

test("a position's maintenance is its market's own, and its margin what its share of the value comes to", () => {
  const { hold, state } = lt();
  hold(-0.02);
  const [p] = state().positions;
  assertEquals([p!.coin, p!.size, p!.maint, p!.leverage, p!.cross, p!.margin], ['BTC', -0.02, 0.012, 20, true, 45]);
});

test("more than fifty of an algo's orders are all cancelled, no more than fifty at once", async () => {
  const { c, sent, lots } = lt();
  assertEquals(await c.childCancel(Array.from({ length: 120 }, (_, i) => ({ id: String(500 + i), coin: 'BTC', buy: true, size: 0.01, price: 44_000, tif: 'Gtc', reduceOnly: false })), null), null);
  assertEquals(new Set(sent.map((t) => `${t.op} ${t.index}`)).size, 120);
  assertEquals([lots.reduce((a, b) => a + b), Math.max(...lots) <= 50], [120, true]);
});

test('a close the book had too little for keeps the TP / SL on what is left, and says how much', async () => {
  for (const [left, said] of [[0.4, 'BTC: 0.4 still open, the book had too little near the price (its TP / SL are kept)'], [0, null]] as const) {
    const { c, sent, hold, orders } = lt((t, rig) => {
      if (t.op !== 'order') return;
      const filled = left ? '0.60000' : '1.00000';
      rig.hold(left);
      return { row: { status: left ? 'canceled-not-enough-liquidity' : 'filled', filled_base_amount: filled, filled_quote_amount: '27000', remaining_base_amount: '0' } };
    });
    hold(1);
    orders([guard('5', 'stop-loss', '39000')]);
    assertEquals(await c.flatten('BTC', DEFAULT_GUARDS), said);
    // The core sends what was left once more. Neither takes a TP / SL off while something is held.
    assertEquals([...new Set(sent.map((t) => t.op))], left ? ['order'] : ['order', 'cancel']);
  }
});

test('the kill switch where the book had too little: what is left keeps its TP / SL, one closed whole loses it', async () => {
  for (const [left, said] of [[0.4, /0\.4 (still open|BTC long)/], [0, null]] as const) {
    const { c, sent, hold, orders, state } = lt((t, rig) => {
      if (t.op === 'cancelAll') return orders([]);
      if (t.op !== 'order') return;
      rig.hold(left);
      return { row: { status: left ? 'canceled-not-enough-liquidity' : 'filled', filled_base_amount: left ? '0.60000' : '1.00000', filled_quote_amount: '27000', remaining_base_amount: '0' } };
    });
    hold(1);
    orders([order('4'), guard('5', 'stop-loss', '39000')]);
    const no = await c.flatten(null, DEFAULT_GUARDS);
    said ? assertMatch(no!, said) : assertEquals(no, null);
    assertEquals(state().orders.map((o) => o.kind), left ? ['Stop Market'] : []);
    assertEquals(sent.some((t) => t.op === 'cancelAll' || t.index === '5'), !left);
  }
});

test('an order that filled in part is moved whole: Lighter takes what has filled off the size a change names', async () => {
  const { c, sent, orders, state } = lt();
  const part = { initial_base_amount: '0.29000', filled_base_amount: '0.19000', filled_quote_amount: '8550', remaining_base_amount: '0.10000' };
  orders([order('5', { client_order_index: 77, client_order_id: '77', ...part }), order('6', { type: 'stop-loss-limit', trigger_price: '45100.0', ...part }), guard('7', 'stop-loss', '44000.0', { initial_base_amount: '0.29000', remaining_base_amount: '0.29000' })]);
  const at = (oid: number) => state().orders.find((o) => o.oid === oid)!;
  const [plain, fired, stop] = state().orders.slice().sort((a, b) => a.oid - b.oid);
  await c.move(plain, 44_010);
  // Drawn by the page before the last fill was told: the size is the order's own all the same.
  await c.move({ ...at(plain!.oid), size: 0.2 }, 44_020);
  await c.childMove({ id: '77', coin: 'BTC', buy: true, size: 0.1, price: 44_030, tif: 'Alo', reduceOnly: false }, null);
  assertEquals(sent.map((r) => [r.op, r.base]), [['modify', 29_000], ['modify', 29_000], ['modify', 29_000]]);
  // A stop that was triggered and rests: a change with a trigger in it would do nothing.
  assertEquals([fired!.trigger, stop!.trigger], [null, 44_000]);
  await c.move(fired, 44_040);
  await c.move(stop, 44_200);
  assertEquals(sent.slice(3).map((r) => [r.base, r.trigger]), [[29_000, 0], [29_000, 442_000]]);
});

const LIMIT = { coin: 'BTC', buy: true, size: 0.01, kind: 'limit', price: 44_000, tif: 'Gtc', guards: DEFAULT_GUARDS } as const;

test('an entry with a TP and a stop goes as one: the exits of no size, one of which takes the other off', async () => {
  const { c, sent } = lt();
  assertEquals(await c.place({ ...LIMIT, tp: 46_000, sl: 43_000 }), null);
  assertEquals([sent.length, sent[0]!.op, sent[0]!.grouping], [1, 'grouped', 3]);
  assertEquals(sent[0]!.orders.map((o: any) => [o.base, o.ask, o.type, o.reduce, o.trigger]), [[1000, 0, 0, 0, 0], [0, 1, 4, 1, 460_000], [0, 1, 2, 1, 430_000]]);
});

// What Lighter takes is not done yet: whether it was is waited for.
test('an order Lighter took and then ended as it came is a refusal, in words, and is said once', async () => {
  const says: [string, string][] = [];
  const end = async (status: string, more = {}) => {
    const { c } = lt(() => ({ row: { status, remaining_base_amount: '0', ...more } }));
    c.hub.env.activity = () => (state: string, detail: string) => says.push([state, detail]);
    return await c.place(LIMIT);
  };
  assertMatch(await end('canceled-post-only'), /^Post only, and it would have crossed the book/);
  assertMatch(await end('canceled-margin-not-allowed'), /^There is not enough margin free/);
  assertEquals(says.filter(([state]) => state === 'refused').length, 2);
});

test('a transaction that was taken and not carried out is a refusal, with why', async () => {
  const { c, state, orders } = lt(() => ({ no: '{"code":21739,"message":"not enough margin to create the order"}' }));
  assertMatch(await c.place(LIMIT), /^There is not enough margin free for it \(not enough margin/);
  orders([order('5')]);
  assertMatch(await c.move(state().orders[0], 44_500), /not enough margin/);
  assertEquals(state().orders[0]!.price, 45_000);
});

test("a position's stop is moved where it stands; one whose price is past already is not sent", async () => {
  const { c, sent, hold, orders, state } = lt();
  hold(0.5);
  orders([guard('5', 'stop-loss', '44000.0')]);
  assertEquals(await c.exits('BTC', null, 44_500), null);
  assertEquals(sent.map((t) => [t.op, t.index, t.base, t.trigger]), [['modify', '5', 0, 445_000]]);
  assertMatch(await c.exits('BTC', null, 46_000), /already past this trigger/);
  assertEquals([sent.length, state().orders.map((o) => o.trigger)], [1, [44_500]]);
});

/** What it reads over REST, a path's last word at a time; the rest as the harness has it. */
const reads = (c: any, of: Record<string, () => object>) => {
  const signed = c.hub.reach.signed;
  c.hub.reach.signed = async (env: unknown, host: string, req: { path: string }) => {
    const is = of[req.path.split('/').pop()!];
    return is ? { json: { code: 200, ...is() }, status: 200, refused: null } : signed(env, host, req);
  };
};

test('trades made between the last few the line begins with and the latest read are not lost', async () => {
  const { c, state } = lt();
  const made = (n: number) => trade({ trade_id: n, trade_id_str: String(n), timestamp: n });
  // The first read is of before them all.
  const lists = [[1], [1, 2, 3, 4]];
  reads(c, { trades: () => ({ trades: (lists.length > 1 ? lists.shift()! : lists[0]!).map(made) }) });
  c.line(0).hear(JSON.stringify({ type: 'subscribed/account_all', channel: 'account_all:7', trades: { 1: [made(3), made(4)] } }));
  await new Promise((ok) => setTimeout(ok, 2_500));
  assertEquals(state().fills.map((f) => f.time / 1000), [4, 3, 2, 1]);
});

test('an answer from before does not bring back an order that is off', async () => {
  const { c, orders, state } = lt();
  const row = order('5', { client_order_index: 77, client_order_id: '77' });
  orders([row]);
  await c.readAll();
  // Nothing tells of the cancel, and as it is asked about, the list without the order comes first.
  c.does = (txs: object[]) => txs.map(() => () => {});
  let asked = 0;
  reads(c, { accountOrders: () => (asked++ ? { orders: [] } : (orders([]), { orders: [row] })) });
  assertEquals(await c.cancel(state().orders), null);
  assertEquals(state().orders, []);
});

test('a leverage Lighter does not take is refused with its reason, and the one before stays', async () => {
  const { c, state } = lt(() => ({ no: '{"code":21601,"message":"invalid initial margin fraction"}' }));
  assertMatch(await c.leverage('BTC', 15, true), /invalid initial margin fraction/);
  // Read again from Lighter: the 20× it still has, not the 15× asked for.
  assertEquals(state().assetData.BTC?.leverage, 20);
});
