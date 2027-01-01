// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An API key on its way in, on every exchange that takes one: tried with what
 * it signs and never with an order that goes through, kept only if it may
 * trade, and refused if it may take money out. What the exchange is asked is
 * recorded; its answers are a test's.
 */
import './venues/alone.ts';
import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert';
import { connect, type Ways } from './connect.ts';
import { compiled, OWN } from './core/checks.ts';
import { MAY_WITHDRAW, tried } from './core/hub.ts';
import type { AccountRef, Venue } from './protocol.ts';
import { Reach } from './venues/reach.ts';

interface Asked {
  method: string;
  path: string;
  query: string;
  body: string;
}
/** `through`: asked by tradoor's server. */
type Answers = (a: Asked, through?: boolean) => unknown;
/** The way each says it went well. */
const OK: Record<string, (data: unknown) => unknown> = {
  binance: (x) => x,
  bybit: (result) => ({ retCode: 0, retMsg: 'OK', result }),
  okx: (data) => ({ code: '0', msg: '', data }),
  bingx: (data) => ({ code: 0, msg: '', data }),
  bitunix: (data) => ({ code: 0, msg: 'Success', data }),
};

/** A key tried and kept as the worker does it, by an exchange whose signed answers are given. */
async function given(venue: Venue, answers: Answers, key = { k: ' key ', s: ' secret\n', p: 'pass' }, clock = async () => {}) {
  const [asked, kept, bytes]: [Asked[], { ref: Omit<AccountRef, 'id' | 'created'>; secret: string }[], Uint8Array[]] = [[], [], []];
  const was = { signed: Reach.prototype.signed, clock: Reach.prototype.clock };
  Reach.prototype.clock = clock;
  Reach.prototype.signed = (async (_: unknown, __: string, req: Asked, through = false) => {
    asked.push(req);
    const said = answers(req, through);
    return { json: said, status: 200, refused: typeof said === 'string' ? said : null };
  }) as never;
  const env = { say() {}, activity: () => () => {}, secret: async () => null, auth: () => ({}) } as never;
  const ways: Ways = {
    tried: (v, network, c, bound) => tried(OWN[v]!, compiled(), network, env, c, bound),
    keep: async (ref, secret) => (bytes.push(secret!), kept.push({ ref, secret: new TextDecoder().decode(secret) }), null),
    auth: () => ({}),
  };
  try {
    const no = await connect(ways, venue, 'mainnet', '', key);
    assert(bytes.every((b) => b.every((x) => x === 0)), 'the bytes of the key are wiped once it is kept');
    // No order that could go through, and nothing that moves money.
    for (const a of asked) assert(a.method === 'GET' || /\/test$|cancel_orders$/.test(a.path), a.path);
    return { no, asked: asked.map((a) => `${a.method} ${a.path}`), kept };
  } finally {
    Object.assign(Reach.prototype, was);
  }
}
const test = (name: string, fn: () => Promise<void>) => Deno.test({ name: `key: ${name}`, fn, sanitizeOps: false, sanitizeResources: false });

/** Each exchange's answers for a key that will do; and for one of each fault, what is said. */
const GOOD: Record<string, (path: string) => unknown> = {
  binance: (path) => (path.endsWith('/accountConfig') ? { canTrade: true, dualSidePosition: false } : {}),
  bybit: () => ({ uta: 1, readOnly: 0, permissions: { ContractTrade: ['Order', 'Position'], Wallet: [] }, expiredAt: '2099-01-01T00:00:00Z' }),
  okx: () => [{ perm: 'read_only,trade' }],
  bingx: (path) => (path.endsWith('/apiPermissions') ? { permissions: [2, 3] } : path.endsWith('/dual') ? { dualSidePosition: 'false' } : {}),
  bitunix: () => ({}),
};
for (const venue of ['binance', 'bybit', 'okx', 'bingx', 'bitunix'] as const) {
  const good: Answers = (a) => OK[venue]!(GOOD[venue]!(a.path));
  test(`${venue}: one that may trade is kept, tidied; one that is not all there is not even tried`, async () => {
    const { no, asked, kept } = await given(venue, good);
    assertEquals(no, null);
    assert(asked.length > 0);
    const pass = venue === 'okx' ? { p: 'pass' } : {};
    assertEquals(kept, [{ ref: { venue, network: 'mainnet', owner: 'key', label: kept[0]!.ref.label, mode: 'trade', agent: 'key', validUntil: venue === 'bybit' ? Date.parse('2099-01-01T00:00:00Z') : 0 }, secret: JSON.stringify({ k: 'key', s: 'secret', ...pass }) }]);
    const half = await given(venue, good, { k: 'key', s: ' ', p: 'pass' });
    assertMatch(half.no!, /needs the API key and its secret/);
    assertEquals([half.asked, half.kept], [[], []]);
  });
  test(`${venue}: one the exchange does not know, and an exchange that is not reached, say so and keep nothing`, async () => {
    const wrong = { binance: { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }, bybit: { retCode: 10003, retMsg: 'API key is invalid.' }, okx: { code: '50111', msg: 'Invalid OK-ACCESS-KEY' }, bingx: { code: 100413, msg: 'Incorrect apiKey' }, bitunix: { code: 10003, msg: 'Sign Error' } }[venue];
    const a = await given(venue, () => wrong);
    assert(a.no && a.no.length > 10 && !/undefined|\[object/.test(a.no), String(a.no));
    const b = await given(venue, () => 'It could not be reached');
    assertEquals([a.kept, b.kept, b.no], [[], [], 'It could not be reached']);
  });
}

test('one that may withdraw is refused, whatever else it may', async () => {
  const bybit = await given('bybit', () => OK.bybit!({ ...(GOOD.bybit!('') as object), permissions: { ContractTrade: ['Order', 'Position'], Wallet: ['Withdraw'] } }));
  const okx = await given('okx', () => OK.okx!([{ perm: 'read_only,trade,withdraw' }]));
  // BingX puts this answer in a wrapper on some accounts, and bare on others.
  const bingx = [];
  for (const wrap of [OK.bingx!, (x: unknown) => ({ code: 0, ...(x as object) })]) bingx.push(await given('bingx', (a) => (a.path.endsWith('/apiPermissions') ? wrap({ permissions: [2, 3, 5] }) : OK.bingx!(GOOD.bingx!(a.path)))));
  for (const { no, kept } of [bybit, okx, ...bingx]) assertEquals([no, kept], [MAY_WITHDRAW, []]);
});

test('BingX not saying what a key may do is no yes: it could be one that may withdraw', async () => {
  for (const said of [{ code: 100500, msg: 'busy' }, 'BingX could not be reached', { code: 0 }, OK.bingx!({}), OK.bingx!({ permissions: [] })]) {
    const { no, kept } = await given('bingx', (a) => (a.path.endsWith('/apiPermissions') ? said : OK.bingx!(GOOD.bingx!(a.path))));
    assertMatch(String(no), /did not say whether this key may withdraw: try again/);
    assertEquals(kept, []);
  }
});

test('one that may only read is refused here, not on its first order', async () => {
  const cases: [Venue, Answers][] = [
    ['binance', (a) => (a.path.endsWith('/order/test') ? { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' } : GOOD.binance!(a.path))],
    ['bybit', () => OK.bybit!({ ...(GOOD.bybit!('') as object), readOnly: 1 })],
    ['okx', () => OK.okx!([{ perm: 'read_only' }])],
    ['bingx', (a) => (a.path.endsWith('/apiPermissions') ? OK.bingx!({ permissions: [2] }) : OK.bingx!(GOOD.bingx!(a.path)))],
    ['bingx', (a) => (a.path.endsWith('/order/test') ? { code: 100004, msg: 'Permission denied' } : OK.bingx!(GOOD.bingx!(a.path)))],
    ['bitunix', (a) => (a.path.endsWith('/cancel_orders') ? { code: 10004, msg: 'Permission denied' } : OK.bitunix!({}))],
  ];
  for (const [venue, answers] of cases) {
    const { no, kept } = await given(venue, answers);
    assert(no !== null, `${venue} kept it`);
    assertEquals(kept, [], venue);
  }
  assertStringIncludes((await given('binance', cases[0]![1])).no!, 'may only read');
});

test('an order the exchange would refuse for another reason than the key says nothing against it', async () => {
  const binance = await given('binance', (a) => (a.path.endsWith('/order/test') ? { code: -2019, msg: 'Margin is insufficient.' } : GOOD.binance!(a.path)));
  const bingx = await given('bingx', (a) => (a.path.endsWith('/order/test') ? { code: 101204, msg: 'Insufficient margin' } : OK.bingx!(GOOD.bingx!(a.path))));
  const bitunix = await given('bitunix', (a) => (a.path.endsWith('/cancel_orders') ? { code: 20007, msg: 'Order not found' } : OK.bitunix!({})));
  for (const x of [binance, bingx, bitunix]) assertEquals([x.no, x.kept.length], [null, 1]);
});

test("an exchange's clock that is not read stops no key; one that does not serve this network says so", async () => {
  const [good, clock]: [Answers, (why: string) => () => Promise<void>] = [(a) => OK.bybit!(GOOD.bybit!(a.path)), (why) => () => Promise.reject(new Error(why))];
  const late = await given('bybit', good, undefined, clock('Bybit could not be reached'));
  assertEquals([late.no, late.kept.length], [null, 1]);
  const shut = await given('bybit', good, undefined, clock('Bybit does not serve this network'));
  assertEquals([shut.no, shut.asked, shut.kept], ['Bybit does not serve this network', [], []]);
});

test("a Bybit key good from tradoor's server alone is tried there, and kept as bound to it", async () => {
  const good = (more = {}) => OK.bybit!({ ...(GOOD.bybit!('') as object), ...more });
  const elsewhere = { retCode: 10010, retMsg: "Unmatched IP, please check your API key's bound IP addresses." };
  const bound = (r: Awaited<ReturnType<typeof given>>) => [r.no, r.asked.length, r.kept.map((k) => !!k.ref.bound)];
  // One bound to nothing is asked for once, and goes straight to Bybit after.
  assertEquals(bound(await given('bybit', () => good({ ips: ['*'] }))), [null, 1, [false]]);
  assertEquals(bound(await given('bybit', (_, through) => (through ? good({ ips: ['1.2.3.4'] }) : elsewhere))), [null, 2, [true]]);
  // Bound to an address that is neither: refused, and why.
  const other = await given('bybit', () => elsewhere);
  assertEquals([other.asked.length, other.kept], [2, []]);
  assertMatch(other.no!, /bound to another IP address/);
  // What a key may do counts there as well.
  const takes = await given('bybit', (_, through) => (through ? good({ permissions: { ContractTrade: ['Order', 'Position'], Wallet: ['Withdraw'] } }) : elsewhere));
  assertEquals([takes.no, takes.kept], [MAY_WITHDRAW, []]);
  const lost = await given('bybit', (_, through) => (through ? "tradoor's server could not be reached" : elsewhere));
  assertEquals([lost.no, lost.kept], ["tradoor's server could not be reached", []]);
});

test('where the network blocks Bybit, a key tied to an address and good through tradoor is kept as bound to it', async () => {
  const was = Object.getOwnPropertyDescriptor(Reach.prototype, 'blocked')!;
  Object.defineProperty(Reach.prototype, 'blocked', { ...was, get: () => true });
  try {
    for (const [ips, bound] of [[['1.2.3.4'], true], [['*'], false], [[], false], [undefined, false]] as const) {
      const { no, kept } = await given('bybit', () => OK.bybit!({ ...(GOOD.bybit!('') as object), ips }));
      assertEquals([no, kept.map((k) => !!k.ref.bound)], [null, [bound]], String(ips));
    }
  } finally {
    Object.defineProperty(Reach.prototype, 'blocked', was);
  }
});

test('OKX and Bitget need the passphrase as well', async () => {
  for (const venue of ['okx', 'bitget'] as const) {
    const { no, asked, kept } = await given(venue, () => ({}), { k: 'k', s: 's' } as never);
    assertEquals([no, asked, kept], ['The API key, its secret and its passphrase are all needed', [], []]);
  }
});

test('Bitget and Gate: a login on a line of its own says whether the key will do', async () => {
  const real = globalThis.WebSocket;
  const run = async (venue: Venue, answer: (m: any) => unknown, may: unknown, key?: { k: string; s: string; p: string }) => {
    const socks: any[] = [];
    (globalThis as any).WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      closed = false;
      constructor() {
        socks.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      addEventListener() {}
      send(s: string) {
        const said = s.startsWith('{') ? answer(JSON.parse(s)) : undefined;
        if (said) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(said) }));
      }
      close() {
        this.closed = true;
      }
    };
    try {
      const said = await given(venue, () => may, key);
      assert(socks.length > 0 && socks.every((s) => s.closed), 'its line is closed after');
      return said;
    } finally {
      globalThis.WebSocket = real;
    }
  };
  const lets = (permissions?: unknown) => ({ code: '00000', msg: 'success', data: { userId: '1', permType: 'read_and_write', permissions } });
  const bitget = (login: unknown, account: unknown, may: unknown = lets(['uta_mgt', 'uta_trade'])) => run('bitget', (m) => (m.op === 'login' ? login : account), may);
  const [yes, shown] = [{ event: 'login', code: '0' }, { arg: { topic: 'account' }, data: [{}] }];
  assertEquals([(await bitget(yes, shown)).no, (await bitget(yes, shown)).kept.length], [null, 1]);
  const wrong = await bitget({ event: 'error', code: '30011', msg: 'Invalid ACCESS_KEY' }, shown);
  assertEquals(wrong.kept, []);
  assertMatch(wrong.no!, /key/i);
  assertMatch((await bitget(yes, { event: 'error', code: '30001', msg: 'no such channel' })).no!, /is the account on UTA\?/);
  // What it may do is asked for last, of a key that is good: one that may withdraw is refused, and so is one Bitget says nothing of.
  assertEquals(wrong.asked, []);
  const takes = await bitget(yes, shown, lets(['uta_mgt', 'uta_trade', 'withdraw']));
  assertEquals([takes.no, takes.kept, takes.asked], [MAY_WITHDRAW, [], ['GET /api/v3/account/info']]);
  for (const said of ['Bitget could not be reached', { code: '40014', msg: 'Incorrect permissions' }, { code: '00000' }, lets(), lets([])]) {
    const { no, kept } = await bitget(yes, shown, said);
    assertMatch(String(no), /^Bitget did not say whether this key may withdraw: try again/);
    assertEquals(kept, []);
  }

  const gate = (errs: unknown, may: unknown = 'Gate could not be reached') => run('gate', (m) => ({ header: { status: errs ? '401' : '200', channel: m.channel }, request_id: m.payload?.req_id, data: errs ? { errs } : { result: { uid: '7', api_key: 'key' } } }), may, { k: 'c5dcfbf1f3a7aaaabbbb', s: 'secret', p: '' });
  assertEquals([(await gate(null)).no, (await gate(null)).kept.length], [null, 1]);
  const no = await gate({ label: 'INVALID_KEY', message: 'Invalid key provided' });
  assertEquals(no.kept, []);
  assertMatch(no.no!, /key/i);
  // Gate lists all the account's keys, cut short: this one is refused by its own row alone, and taken where Gate does not tell.
  const row = (key: string, ...perms: [string, boolean][]) => ({ state: 1, name: 'one', key, perms: perms.map(([name, read_only]) => ({ name, read_only })) });
  const [mine, other] = ['c5dcfbf1f3a7*****', '99dcfbf1f3a7*****'];
  for (const list of [[row(mine, ['futures', false], ['withdraw', false])], [row(other, ['spot', false]), row(mine, ['withdrawal', false])]]) {
    const { no, kept, asked } = await gate(null, list);
    assertEquals([no, kept, asked], [MAY_WITHDRAW, [], ['GET /api/v4/account/main_keys']]);
  }
  for (const list of [[row(mine, ['futures', false], ['spot', false], ['wallet', true])], [row(mine, ['withdraw', true])], [row(mine, ['futures', false]), row(other, ['withdraw', false])], [row('*****', ['withdraw', false])], [{ key: mine }, null], [], { label: 'FORBIDDEN', message: 'no permission' }]) {
    const { no, kept } = await gate(null, list);
    assertEquals([no, kept.length], [null, 1], JSON.stringify(list));
  }
});
