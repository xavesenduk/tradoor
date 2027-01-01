// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The order core where the random tests (`../venues/cex.stress.test.ts`) do not
 * go: an exchange opened, its prices and books, what is asked of an account now
 * and then. What it sends, says and answers is held to `hub.saved.json`, its
 * answers when it was last held to the TypeScript it replaced. After a change
 * that is meant to change them, write them again and read the difference:
 * `deno test -A --no-check src/trade/core/hub.test.ts -- save`. Then what is the
 * host's own: what it will not sign, and a core that stops on a fault.
 */
import '../venues/alone.ts';
import { assert, assertEquals, assertMatch, assertRejects } from 'jsr:@std/assert';
import { timeText } from '../algos.ts';
import { rig, type Rig } from '../venues/cex.harness.ts';
import { HALTED } from '../venues/common.ts';
import { CALM } from '../venues/cex.trip.ts';
import { Clock, Exchange, Luck, Net, put } from '../venues/cex.world.ts';
import { BYBIT } from './bybit.ts';
import { compiled, Hub, OWN } from './checks.ts';
import { CoreHub, listed } from './hub.ts';
import { lighter } from './lighter.ts';
import { FELL } from './module.ts';
import SAVED from './hub.saved.json' with { type: 'json' };

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

/** What came of each thing asked, by a name for it: the same as is saved, or saved. */
const saves = Deno.args.includes('save');
const saved: Record<string, unknown> = saves ? {} : SAVED;
function held(name: string, came: unknown) {
  if (!saves) return assertEquals(came, saved[name], name);
  assert(!(name in saved), `${name} twice`);
  saved[name] = came;
}
if (saves) globalThis.addEventListener('unload', () => Deno.writeTextFileSync(new URL('./hub.saved.json', import.meta.url), `{\n${Object.entries(saved).map(([k, v]) => `${JSON.stringify(k)}: ${Array.isArray(v) ? `[\n${v.map((x) => JSON.stringify(x)).join(',\n')}\n]` : JSON.stringify(v)}`).join(',\n')}\n}\n`));

const sorted = (_: string, v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

const perp = (base: string, quote = 'USDT', tick = '0.10', more = {}) => ({ symbol: quote === 'USDC' ? `${base}PERP` : `${base}${quote}`, contractType: 'LinearPerpetual', status: 'Trading', baseCoin: base, quoteCoin: quote, leverageFilter: { maxLeverage: '100.00' }, priceFilter: { tickSize: tick }, lotSizeFilter: { minOrderQty: '0.001', qtyStep: '0.001', minNotionalValue: '5' }, riskParameters: { priceLimitRatioX: '0.01' }, ...more });
const PERPS = [perp('BTC'), perp('BTC', 'USDC'), perp('ETH', 'USDT', '0.01'), perp('1000PEPE', 'USDT', '0.0000001'), perp('OLD', 'USDT', '0.1', { status: 'Closed' }), perp('FUT', 'USDT', '0.1', { contractType: 'LinearFutures' }), perp('NONE', 'USDT', '0'), perp('BTC', 'USD')];
const SPOTS = ['BTC', 'ETH'].map((b) => ({ symbol: `${b}USDT`, status: 'Trading', baseCoin: b, quoteCoin: 'USDT', lotSizeFilter: { basePrecision: '0.000001', minOrderQty: '0.000001', minOrderAmt: '5' }, priceFilter: { tickSize: '0.01' }, riskParameters: { priceLimitRatioX: '0.005' } }));
const bars = Array.from({ length: 5 }, (_, i) => [String(1_766_534_400_000 - i * 900_000), '45000.1', '45100', '44900.25', String(45_000 + i), '12.5', '562500.75']);

/** An exchange opened on a pretend network, and all that it sent and said, as `play` goes. */
async function opened(play: (h: any, tell: (kind: string, m: unknown) => void, at: { clock: Clock; net: Net; out: string[] }) => Promise<void>, answer: (path: string, q: Record<string, string>) => unknown = () => undefined): Promise<string[]> {
  const clock = new Clock();
  const net = new Net(clock, new Exchange(clock, { ...CALM, latency: [20, 20] }, new Luck(1)));
  const out: string[] = [];
  net.wrote = { push: (l: string) => out.push(l) } as never;
  net.dialect = {
    line: (url: string) => (url.includes('/spot') ? 'spot' : 'linear'),
    keyed: 'none', orders: /^$/, astray: () => false, named: (_: string, text: string) => text, heard: () => {},
    rest: (_: string, path: string, q: Record<string, string>) => answer(path, q) ?? { retCode: 0, retMsg: 'OK', result: { list: path.endsWith('/instruments-info') ? (q.category === 'spot' ? SPOTS : PERPS) : path.endsWith('/kline') ? bars : [{ symbol: q.symbol, bid1Price: '44999.9', ask1Price: '45000.1' }] }, time: clock.now },
  } as never;
  const undo = put(clock, net);
  const env = { say: (m: unknown) => out.push(`${clock.now} said ${JSON.stringify(m, sorted)}`), secret: async () => null, activity: () => () => {}, auth: () => ({}) } as never;
  const hub: any = new Hub(BYBIT, 'mainnet', env, async () => compiled());
  try {
    await play(hub, (line, m) => { for (const s of net.socks) if (s.line === line) net.tell(s, m); }, { clock, net, out });
  } finally {
    hub.close();
    undo();
  }
  return out;
}
/** As it is saved, line for line. */
async function same(name: string, play: Parameters<typeof opened>[0], answer?: Parameters<typeof opened>[1]) {
  const came = even(await opened(play, answer));
  assert(came.length > 2);
  held(name, came);
}
/** Of what was asked and said in one moment, what was asked first, by its words: which of the two went first is a toss-up. */
const even = (out: string[]): string[] => {
  const all: string[] = [];
  for (const l of Map.groupBy(out.map((l, i) => [/^\d{13} /.test(l) ? l.slice(0, 13) : `${i}`, l] as const), ([at]) => at).values()) {
    const [asked, said] = [l.filter(([, x]) => x.includes(' GET ')), l.filter(([, x]) => !x.includes(' GET '))];
    all.push(...asked.map(([, x]) => x).sort(), ...said.map(([, x]) => x));
  }
  return all;
};
/** Until what was asked is there, the clock going on. */
async function until<T>(clock: Clock, p: Promise<T>): Promise<T | string> {
  let over: { v: T | string } | null = null;
  p.then((v) => (over = { v }), (e) => (over = { v: `threw ${e.message}` }));
  for (let i = 0; i < 400 && !over; i++) await clock.advance(50);
  return over ? (over as { v: T | string }).v : 'never';
}

test('an exchange opened: its markets, the prices and the book of what is followed, and what goes with a line that drops', () =>
  same('opened', async (h, tell, { clock, net, out }) => {
    await until(clock, h.start());
    await clock.advance(200);
    const books = () => out.push(`books ${JSON.stringify(h.books, sorted)}`);
    h.follow(['BTC', 'ETH', 'NOWHERE'], [{ account: 'a', coin: 'BTC/USDT' }], ['BTC', 'BTC/USDT']);
    await clock.advance(200);
    tell('linear', { topic: 'tickers.BTCUSDT', type: 'snapshot', data: { symbol: 'BTCUSDT', bid1Price: '45000.1', ask1Price: '45000.2', markPrice: '45000.15', fundingRate: '0.0001' } });
    tell('linear', { topic: 'tickers.BTCUSDT', type: 'delta', data: { symbol: 'BTCUSDT', bid1Price: '45000.0' } });
    tell('linear', { topic: 'tickers.ETHUSDT', type: 'delta', data: { symbol: 'ETHUSDT', markPrice: '3000.5' } });
    tell('linear', { topic: 'tickers.WHATUSDT', type: 'delta', data: { markPrice: '1' } });
    const side = (from: number, by: number) => Array.from({ length: 40 }, (_, i) => [(from + i * by).toFixed(1), String(0.5 + i)]);
    tell('linear', { topic: 'orderbook.50.BTCUSDT', type: 'snapshot', data: { s: 'BTCUSDT', b: side(45_000, -0.1), a: side(45_000.1, 0.1) } });
    tell('spot', { topic: 'orderbook.50.BTCUSDT', type: 'snapshot', data: { s: 'BTCUSDT', b: side(45_010, -0.1), a: side(45_010.1, 0.1) } });
    await clock.advance(300);
    books();
    tell('linear', { topic: 'orderbook.50.BTCUSDT', type: 'delta', data: { b: [['45000.0', '0'], ['44990.0', '7']], a: [['45000.1', '9.25']] } });
    tell('spot', { topic: 'orderbook.50.BTCUSDT', type: 'delta', data: { b: [['45010.0', '0']], a: [] } });
    tell('linear', { op: 'subscribe', success: true, ret_msg: '' });
    await clock.advance(300);
    books();
    out.push(JSON.stringify([await until(clock, h.candles('BTC', '15m', 5)), await until(clock, h.candles('BTC/USDT', '1d', 5)), await until(clock, h.candles('BTC', '7m', 5)), await until(clock, h.best('BTC')), await until(clock, h.best('BTC-USDC')), await until(clock, h.best('NOWHERE'))], sorted));
    h.want('algo', ['1000PEPE', 'BTC']);
    await clock.advance(100);
    h.follow(['BTC'], [], []);
    await clock.advance(100);
    books();
    h.want('algo', []);
    await clock.advance(100);
    net.drop('linear');
    await clock.advance(20);
    books();
    await clock.advance(20_000);
    h.follow([], [], []);
    await clock.advance(40_000);
    books();
  }));

test('spot not listed at first is asked for again, and an exchange with no markets or a refusal does not open', async () => {
  let n = 0;
  await same('spot late', async (h, _, { clock, out }) => {
    n = 0;
    out.push(String(await until(clock, h.start())));
    await clock.advance(70_000);
  }, (path, q) => (path.endsWith('/instruments-info') && q.category === 'spot' && n++ < 2 ? { retCode: 10016, retMsg: 'busy' } : undefined));
  await same('no markets', async (h, _, { clock, out }) => void out.push(String(await until(clock, h.start()))), (path) => (path.endsWith('/instruments-info') ? { retCode: 0, result: { list: [] } } : undefined));
  await same('refused', async (h, _, { clock, out }) => void out.push(String(await until(clock, h.start()))), (path) => (path.endsWith('/instruments-info') ? { retCode: 10006, retMsg: 'Too many visits!' } : undefined));
});

// ---- what is asked of an account now and then ----

const DAY = 86_400_000;
const past = [{ symbol: 'BTCUSDT', orderId: '1', orderLinkId: 'td1', side: 'Buy', orderType: 'Limit', price: '44000', qty: '0.01', cumExecQty: '0.004', orderStatus: 'Cancelled', timeInForce: 'GTC', createdTime: '1700000000000', updatedTime: '1700000005000' }, { symbol: 'BTCUSDT', orderId: '2', orderLinkId: '', side: 'Sell', orderType: 'Market', price: '0', qty: '0.02', cumExecQty: '0.02', orderStatus: 'Filled', timeInForce: 'IOC', stopOrderType: 'TakeProfit', triggerPrice: '46000', triggerDirection: 1, createdTime: '1700000001000', updatedTime: '1700000002000' }, { symbol: 'BTCUSDT', orderId: '3', orderStatus: 'New', side: 'Buy', qty: '1' }];
const paid = [{ symbol: 'BTCUSDT', type: 'SETTLEMENT', funding: '-0.25', feeRate: '0.0001', size: '-0.02', transactionTime: '1700000000000' }, { symbol: 'BTCUSDT', type: 'SETTLEMENT', funding: '0.5', feeRate: '', size: '0.02', transactionTime: '1700028800000' }, { symbol: 'BTCUSDT', type: 'TRADE', funding: '', transactionTime: '1700028800000' }, { symbol: 'GONEUSDT', type: 'SETTLEMENT', funding: '1', transactionTime: '1' }];

/** Reads side by side, by their words: each is signed on a thread of its own, and which of them went first is a toss-up. */
const lined = (sent: unknown[][]): unknown[][] => {
  const [reads, rest] = [sent.filter((x) => /^GET /.test(String(x[0]))), sent.filter((x) => !/^GET /.test(String(x[0])))];
  return [...rest, ...reads.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))];
};

/** One thing asked of an account: what was sent for it, what the person was told, and what came of it. */
async function each(name: string, what: (r: Rig) => Promise<unknown>, answers: Record<string, unknown> = {}) {
  const r = rig('bybit');
  const signed = r.hub.reach.signed;
  r.hub.reach.signed = async (...a: any[]) => {
    const said = await signed(...a);
    const x = answers[a[2].path];
    return x ? { ...said, json: { retCode: 0, retMsg: 'OK', result: { list: x } } } : said;
  };
  const came = await what(r).catch((e) => `threw ${e.message}`);
  await new Promise((done) => setTimeout(done, 30));
  const { at: _, ...state } = r.state();
  const all = JSON.parse(JSON.stringify({ came, sent: lined(r.sent.map((s) => [s.op, s.rows, s.ws])), notes: r.notes, state, told: r.says.filter((m) => m.t === 'error') }, sorted).replace(/tdx?[0-9a-z]{9,}/g, '').replace(/((?:start|end)Time":)"?\d{13}"?/g, '$10'));
  held(name, all);
  return all.came;
}

test('leverage, margin, the orders past and the funding paid: what is asked, and what comes of it', async () => {
  const held = (r: Rig) => (r.position(0.02, { entry: 45_000, mark: 45_100, cross: false }), r);
  assertEquals(await each('leverage', (r) => r.c.leverage('BTC', 7.4, true)), null);
  assertMatch(await each('leverage past the most', (r) => r.c.leverage('BTC', 900, false)), /for the whole account/);
  await each('leverage of nothing', (r) => r.c.leverage('NOWHERE', 5, true));
  await each('leverage as it was', (r) => (r.refuse(/leverage/, 110043, 'leverage not modified'), r.c.leverage('BTC', 5, true)));
  await each('leverage refused', (r) => (r.refuse(/leverage/, 110013, 'no'), r.c.leverage('BTC', 5, true)));
  await each('margin', (r) => held(r).c.margin('BTC', 25.5));
  await each('margin out', (r) => held(r).c.margin('BTC', -10));
  await each('margin of nothing', (r) => r.c.margin('BTC', 10));
  await each('margin refused', (r) => (r.refuse(/margin/, 110044, 'no'), held(r).c.margin('BTC', 10)));
  assertEquals((await each('history', (r) => r.c.history(), { '/v5/order/history': past })).length, 2);
  await each('history refused', (r) => (r.refuse(/history/, 10016, 'no'), r.c.history()));
  const list = await each('funding', (r) => r.c.fundingHistory(Date.now() - 10 * DAY), { '/v5/account/transaction-log': paid });
  assertEquals(list.length, 4);
  await each('funding refused', (r) => (r.refuse(/transaction-log/, 10018, 'no', 9), r.c.fundingHistory(Date.now() - 10 * DAY)));
});

test('orders of every kind, and every refusal in words', async () => {
  const guards = { maxUsd: 0, slippage: 0.01, band: 0.2 } as never;
  const o = { coin: 'BTC', buy: true, size: 0.0125, kind: 'limit', price: 44_000.05, tif: 'Gtc', guards };
  for (const [i, req] of [o, { ...o, tif: 'Alo' }, { ...o, kind: 'market', price: undefined, buy: false }, { ...o, tp: 46_000, sl: 43_000 }, { ...o, tp: 43_000 }, { ...o, sl: 45_000 }, { ...o, kind: 'stop', trigger: 46_000, price: undefined }, { ...o, kind: 'stop', trigger: 44_000, price: undefined }, { ...o, kind: 'stopLimit', trigger: 46_000, price: 46_010 }, { ...o, kind: 'stopLimit', trigger: 46_000, price: undefined }, { ...o, reduceOnly: true }, { ...o, coin: 'NOWHERE' }, { ...o, coin: 'BTC/USDT' }, { ...o, coin: 'BTC/USDT', kind: 'market', price: undefined }, { ...o, coin: 'BTC/USDT', reduceOnly: true }, { ...o, coin: 'BTC/USDT', tp: 50_000 }, { ...o, size: 0.0001 }, { ...o, size: 1e9 }, { ...o, price: undefined }, { ...o, price: -1 }, { ...o, size: NaN }, { ...o, guards: { maxUsd: 100, slippage: 0.01, band: 0.2 } }, { ...o, guards: { maxUsd: 0, slippage: 0.01, band: 0.01 } }].entries())
    await each(`order ${i + 1}`, (r) => r.c.place(req as never));
  for (const code of [10001, 10002, 10003, 10004, 10005, 10006, 10010, 10016, 10018, 10024, 33004, 110003, 110007, 110017, 110020, 110079, 110090, 110094, 110123, 170131, 170193, 170218, 0.5, 999999])
    await each(`refused ${code}`, (r) => (r.refuse(/order\.create/, code, code > 99_999 ? 'something else' : ''), r.c.place(o as never)));
});

// ---- the host's own ----

test('what is not on its list is not signed, whatever asks for it, and no list has a transfer or a withdrawal', async () => {
  const r = rig('bybit');
  let asked = 0;
  r.hub.reach.signed = r.c.orders.ask = async () => (asked++, { json: {}, status: 200, refused: null });
  const said: unknown[][] = [];
  const reply = r.hub.core.reply;
  r.hub.core.reply = (...a: unknown[]) => said.push(a);
  const was = console.error;
  console.error = () => {};
  try {
    for (const path of ['/v5/asset/withdraw/create', '/v5/asset/transfer/inter-transfer', '/v5/user/create-sub-api', '/v5/order/create/../../asset/withdraw/create']) for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) r.c.act({ do: 'rest', id: 1, account: 'acct', method, path, query: '', body: '{}', quiet: false });
    r.c.act({ do: 'rest', id: 1, account: 'acct', method: 'POST', path: '/v5/order/realtime', query: '', body: '{}', quiet: false });
    r.c.act({ do: 'ask', id: 1, account: 'acct', line: 0, op: 'withdraw', text: '{}' });
    await new Promise((done) => setTimeout(done, 5));
  } finally {
    console.error = was;
    r.hub.core.reply = reply;
  }
  assertEquals([asked, said.length], [0, 22]);
  for (const [, ok, , why] of said) assert(ok === false && /nothing was sent$/.test(why as string));
  for (const own of Object.values(OWN)) for (const list of Object.values(own.may)) for (const p of list) assert(!/withdraw|transfer|asset\/|sub[^s]|loan|borrow/i.test(p), p);
});

test('of Hyperliquid, the actions an order needs are signed as they were read, each with a number of its own; no other, and none with more in it', async () => {
  const own = OWN.hyperliquid!;
  const [keys, says]: [Uint8Array[], string[]] = [[], []];
  const env = { say() {}, secret: async () => (keys.push(new Uint8Array(32).fill(7)), keys.at(-1)!), activity: () => () => {}, auth: () => ({}) };
  const conn = { hub: { env, network: 'mainnet', name: 'Hyperliquid' }, ref: { id: 'h' } } as never;
  const refused = async (op: string, action: unknown) => {
    await assertRejects(async () => await own.frame('1', op, JSON.stringify(action), conn), Error, 'nothing was sent');
    await assertRejects(async () => await own.sign(conn, { method: 'POST', path: '/exchange', query: '', body: JSON.stringify(action), quiet: false } as never), Error, 'nothing was sent');
  };
  const order = { type: 'order', orders: [{ a: 0, b: true, p: '45000', s: '0.01', r: false, t: { limit: { tif: 'Gtc' } } }], grouping: 'na' };
  // Money sent off, another key let in, a fee for somebody: whatever name they go by.
  for (const type of ['withdraw3', 'usdSend', 'spotSend', 'sendAsset', 'usdClassTransfer', 'vaultTransfer', 'approveAgent', 'approveBuilderFee', 'subAccountTransfer', 'cDeposit', 'tokenDelegate', 'convertToMultiSigUser', 'constructor', '__proto__', '']) {
    await refused(type, { type, destination: '0x1', amount: '1' });
    await assertRejects(async () => await own.frame('1', 'order', JSON.stringify({ ...order, type }), conn));
  }
  await refused('order', { ...order, builder: { b: '0x1', f: 100 } });
  await refused('order', { type: 'order', orders: order.orders });
  await refused('order', { orders: order.orders, type: 'order', grouping: 'na' });
  await refused('modify', { type: 'modify', oid: 1, order: order.orders[0], a: true });
  await refused('order', []);
  await assertRejects(async () => await own.frame('1', 'order', 'null', conn));
  assertEquals(keys.length, 0, 'the key is not even read for one');
  const sent = await Promise.all(Array.from({ length: 5 }, async (_, i) => JSON.parse(await own.frame(String(i), 'order', JSON.stringify(order), conn) as string)));
  for (const s of sent) says.push(s.request.payload.nonce), assertEquals([s.method, s.request.type, s.request.payload.action], ['post', 'action', order]);
  assertEquals(new Set(says).size, 5);
  assert(keys.length === 5 && keys.every((k) => k.every((b) => b === 0)), 'each key is wiped once it has signed');
});

test('of Lighter, the transactions an order needs are signed as they were read; no other, none with more in it, and the pass stays with the host', async () => {
  const [keys, asked]: [Uint8Array[], any[]] = [[], []];
  const own = lighter(async () => (req) => (asked.push(req), req.op === 'auth' ? { authToken: 'the pass' } : { txType: 14, txInfo: JSON.stringify({ op: req.op, nonce: req.nonce }) }));
  const env = { say() {}, secret: async () => (keys.push(new Uint8Array(40).fill(7)), keys.at(-1)!), activity: () => () => {}, auth: () => ({}) };
  const conn = { hub: { env, network: 'mainnet', name: 'Lighter' }, ref: { id: 'l', accountIndex: 7, apiKeyIndex: 128 } } as never;
  const refused = async (rows: unknown) => {
    const text = JSON.stringify(rows);
    await assertRejects(async () => await own.frame('td1', 'send', text, conn), Error, 'nothing was sent');
    for (const path of ['/api/v1/sendTx', '/api/v1/sendTxBatch']) await assertRejects(async () => await own.sign(conn, { method: 'POST', path, query: '', body: text, quiet: false } as never), Error, 'nothing was sent');
  };
  const o = { market: 1, clientOrder: 103_000_000_000_000, base: 1000, price: 450_000, ask: 0, type: 0, tif: 1, reduce: 0, trigger: 0, expiry: -1 };
  const order = { op: 'order', order: o, nonce: 5 };
  const cancel = { op: 'cancel', market: 1, index: '31243722692189773', nonce: 5 };
  // Money sent off, another key let in, or its secret asked for: whatever name they go by.
  for (const op of ['withdraw', 'transfer', 'changePubKey', 'auth', 'generate', 'createSubAccount', 'updatePublicPool', 'mintShares', 'constructor', '__proto__', '']) {
    await refused([{ op, nonce: 5 }]);
    await refused([{ ...order, op }]);
    // Nor behind one that is.
    await refused([order, { op, nonce: 6 }]);
  }
  for (const bad of [{ ...order, account: 9 }, { ...order, key: '0x1' }, { op: 'order', nonce: 5 }, { op: 'order', order: { ...o, integrator: 9 }, nonce: 5 }, { op: 'order', order: { ...o, base: '1000' }, nonce: 5 }, { op: 'order', order: { ...o, base: 0.5 }, nonce: 5 }, { op: 'order', order: null, nonce: 5 }, { op: 'grouped', grouping: 3, orders: o, nonce: 5 }, { op: 'grouped', grouping: 3, orders: [o, { ...o, more: 1 }], nonce: 5 }, { ...cancel, index: '1 or 2' }, { ...cancel, index: 5 }, { ...cancel, index: '-1' }, { ...cancel, nonce: '5' }]) await refused([bad]);
  for (const none of [[], {}, null, order]) await refused(none);
  for (const [text, says] of [['account_all_orders/8', /does not follow/], ['account_all_orders/7/8', /does not follow/], ['account_all/7', /does not follow/], ['constructor/7', /does not follow/], ['', /does not follow/]] as const) assertMatch((await assertRejects(async () => await own.frame('td1', 'watch', text, conn), Error)).message, says);
  assertEquals([keys.length, asked.length], [0, 0], 'the key is not even read for one');

  const one = JSON.parse(await own.frame('td1', 'send', JSON.stringify([order]), conn) as string);
  assertEquals(one, { type: 'jsonapi/sendtx', data: { id: 'td1', tx_type: 14, tx_info: { op: 'order', nonce: 5 } } });
  const two = JSON.parse(await own.frame('td2', 'send', JSON.stringify([cancel, { ...order, nonce: 6 }]), conn) as string);
  assertEquals([JSON.parse(two.data.tx_types), JSON.parse(two.data.tx_infos).map((t: string) => JSON.parse(t).nonce)], [[14, 14], [5, 6]]);
  // Whose it is, and on which network, is said here and nowhere else.
  assertEquals(asked.map(({ key: _, ...r }) => r), [{ ...order }, cancel, { ...order, nonce: 6 }].map((r) => ({ ...r, chain: 304, account: 7, apiKey: 128 })));
  const form = await own.sign(conn, { method: 'POST', path: '/api/v1/sendTx', query: '', body: JSON.stringify([order]), quiet: false } as never);
  assertEquals([form.headers, new URLSearchParams(form.body).get('tx_info')], [{ 'content-type': 'application/x-www-form-urlencoded' }, '{"op":"order","nonce":5}']);

  // One pass for a while: in a read's header, in a private channel's question, and in no public one's.
  const read = await own.sign(conn, { method: 'GET', path: '/api/v1/accountActiveOrders', query: 'account_index=7', body: '', quiet: true } as never);
  assertEquals(read, { headers: { authorization: 'the pass' } });
  assertEquals(JSON.parse(await own.frame('td3', 'watch', 'account_tx/7', conn) as string), { type: 'subscribe', channel: 'account_tx/7', auth: 'the pass' });
  assertEquals(JSON.parse(await own.frame('td4', 'watch', 'account_all_positions/7', conn) as string), { type: 'subscribe', channel: 'account_all_positions/7' });
  assertEquals(asked.filter((r) => r.op === 'auth').length, 1);
  assert(keys.length === 4 && keys.every((k) => k.every((b) => b === 0)), 'each key is wiped once it has signed');
});

test("a path with an order's id in it is on the list for one id, and for nothing put in its place", () => {
  const { DELETE, GET, POST } = OWN.gate!.may;
  const at = '/api/v4/futures/usdt';
  for (const id of ['94294117235059', 't-tdxmfk2l1abc_9']) assert(listed(DELETE, `${at}/orders/${id}`), id);
  for (const id of ['', '..', '../../../wallet/transfers', '1/../2', '1%2F2', '1?x=1', '1#a', '1 2', '1\n', 'x'.repeat(65)]) assert(!listed(DELETE, `${at}/orders/${id}`), id);
  assert(listed(GET, `${at}/orders`) && !listed(DELETE, `${at}/orders`), 'all the orders at once are not one of them');
  assert(!listed(POST, `${at}/positions/BTC_USDT/margin`) && !listed(undefined, `${at}/orders`));
  assert(['positions', 'dual_comp/positions'].every((of) => listed(GET, `${at}/${of}/BTC_USDT`)) && !listed(GET, `${at}/positions/BTC_USDT/leverage`), "one market's leverage is read, by either route");
});

test('the kill switch pressed while an algorithm asks for its first price, or one held on a condition does: it does not start', async () => {
  let quotes = true;
  await opened(async (h, _, { clock, out }) => {
    await until(clock, h.start());
    const { CoreConn } = await import('./hub.ts');
    h.env.secret = async () => new TextEncoder().encode('{"k":"k","s":"s"}');
    const c = new CoreConn({ id: 'acct', venue: 'bybit', network: 'mainnet', owner: 'k', label: 'one', mode: 'trade', agent: 'k', validUntil: 0, created: 0 } as never, h);
    h.add(c);
    await clock.advance(2_000);
    const guards = { maxUsd: 0, slippage: 0.01, band: 0.2 };
    const swarm = (coin: string) => ({ account: 'acct', coin, buy: true, size: 0.02, reduceOnly: false, kind: 'swarm', lots: 2, irregular: 0 });
    const list = () => h.core.look({ of: 'algos' }).map((a: any) => [a.spec.kind, a.status, a.detail]);
    // Answered 40 ms from now, and the kill switch pressed at once: by itself, or by all of an account closed.
    for (const kill of [() => h.algosOff('acct'), () => c.flatten(null, guards), () => h.algosOff(null)]) {
      const under = c.algoStart(swarm('ETH') as never, guards);
      const off = kill();
      assertEquals(await until(clock, under), HALTED);
      await until(clock, off);
      assertEquals(list(), []);
    }
    // Another account's holds nothing back.
    const under = c.algoStart(swarm('ETH') as never, guards);
    void h.algosOff('another');
    assertEquals(await until(clock, under), null);
    await until(clock, h.algosOff('acct'));
    // One held on a time, its coin without a price when that comes; stopped by itself as its algorithm asks for one.
    quotes = false;
    const when = { ...swarm('BTC'), kind: 'when', conditions: [{ kind: 'time', at: clock.now + 1_000 }], join: 'and', then: { kind: 'algo', spec: swarm('BTC') } };
    assertEquals(await until(clock, c.algoStart(when as never, guards)), null);
    const held = h.core.look({ of: 'algos' }).at(-1);
    out.length = 0;
    for (let i = 0; i < 40 && !out.some((l) => l.includes('/tickers')); i++) await clock.advance(50);
    assert(out.some((l) => l.includes('/tickers')), 'its algorithm asks for a price');
    quotes = true;
    await until(clock, h.algoStop(held.id));
    await clock.advance(2_000);
    assertEquals(list().slice(1), [['when', 'stopped', 'Stopped']]);
  }, (path, q) => (path.endsWith('/tickers') && !quotes ? { retCode: 0, result: { list: [{ symbol: q.symbol, bid1Price: '', ask1Price: '' }] } } : undefined));
});

test('a core that stops on a fault answers what was under way, says so, and is opened again with its accounts', async () => {
  const says: any[] = [];
  await opened(async (h, _, { clock }) => {
    await until(clock, h.start());
    h.env.say = (m: unknown) => says.push(m);
    h.follow(['BTC'], [], []);
    const { CoreConn } = await import('./hub.ts');
    h.env.secret = async () => new TextEncoder().encode('{"k":"k","s":"s"}');
    const c = new CoreConn({ id: 'acct', venue: 'bybit', network: 'mainnet', owner: 'k', label: 'one', mode: 'trade', agent: 'k', validUntil: 0, created: 0 } as never, h);
    h.add(c);
    await clock.advance(20_000);
    const first = h.core;
    c.lines[0]!.ask = () => new Promise(() => {});
    // An algorithm of the core's own: told of as the page knows one, with its time in words.
    const algos: any[][] = [];
    h.env.algos = (of: string, list: any[]) => (assertEquals(of, 'bybit:mainnet'), algos.push(list));
    const at = clock.now + 3_600_000;
    const spec = { account: 'acct', coin: 'BTC', buy: true, size: 0.01, reduceOnly: false, kind: 'when', conditions: [{ kind: 'time', at }], join: 'and', then: { kind: 'order', req: { coin: 'BTC', buy: true, size: 0.01, kind: 'market' } } };
    const guards = { maxUsd: 0, slippage: 0.01, band: 0.2 };
    const { join, ...half } = spec;
    assertEquals(await until(clock, c.algoStart(half as never, guards)), 'tradoor could not read what was asked: nothing was sent');
    assertEquals(await until(clock, c.algoStart(spec as never, undefined as never)), 'tradoor could not read what was asked: nothing was sent');
    assertEquals(await until(clock, c.algoStart(spec as never, guards)), null);
    await clock.advance(400);
    assertEquals(algos.at(-1)!.map((a) => [a.status, a.detail, a.spec.kind]), [['running', `Waiting: at ${timeText(at)}`, 'when']]);
    const under = c.place({ coin: 'BTC', buy: true, size: 0.01, kind: 'limit', price: 44_990, tif: 'Gtc', guards: { maxUsd: 0, slippage: 0.01, band: 0.2 } } as never);
    await clock.advance(100);
    const was = console.error;
    const told: string[] = [];
    console.error = (m: string) => told.push(m);
    h.core.tell({ do: 'poke', what: 'fault', v: 0 });
    console.error = was;
    assertMatch(told[0]!, /asked for by a test/);
    assertEquals(await until(clock, under), FELL);
    assertEquals(says.at(-1).message, "Bybit: tradoor's order core stopped on a fault of its own and is starting again. Check your orders");
    // Asked while it is down: refused in words, nothing sent.
    assertEquals(await until(clock, c.cancel([{ coin: 'BTC', oid: 1 }])), FELL);
    // Its algorithm went with it, and is not said to run.
    const ended = [['failed', "tradoor's order core stopped on a fault of its own: check its orders"]];
    assertEquals(algos.at(-1)!.map((a) => [a.status, a.detail]), ended);
    assertEquals(await until(clock, c.algoStart(spec as never, guards)), FELL);
    await until(clock, h.algosOff(null));
    says.length = 0;
    await clock.advance(20_000);
    assert(h.core !== first);
    // One started on the new core stands beside it; the kill switch stops it at once.
    assertEquals(await until(clock, c.algoStart(spec as never, guards)), null);
    await clock.advance(400);
    assertEquals(algos.at(-1)!.map((a) => a.status), ['failed', 'running']);
    await until(clock, h.algosOff('another'));
    assertEquals(h.core.look({ of: 'algos' })[0].status, 'running');
    await until(clock, h.algosOff('acct'));
    await clock.advance(400);
    assertEquals(algos.at(-1)!.map((a) => [a.status, a.detail]), [...ended, ['stopped', 'Stopped by the kill switch']]);
    assertEquals(says.findLast((m) => m.t === 'markets').markets.length, 6);
    assert(says.some((m) => m.t === 'state' && m.account === 'acct') || c.state.at === 0);
    assert((c.lines as unknown as { on: boolean }[]).every((l) => l.on));
    assertEquals(await until(clock, h.best('ETH')), { bid: 44_999.9, ask: 45_000.1 });
    await assertRejects(() => h.best('NOWHERE'));
  });
});
