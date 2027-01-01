// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { Protector, type Guarded, type ProtectNotice, type ProtectRules } from './protector.ts';
import type { AccountState, OpenOrder, Position } from './protocol.ts';

const RULES: ProtectRules = { buffer: 1, warn: 5, act: 2, action: 'reduce', part: 25, times: 2, addUsd: 50 };
const NO_ANSWER = 'No answer from the exchange';

/** An account as the page has it, an exchange that does as it is told, and what was asked of it. */
function world() {
  const st = { value: 1000, positions: [] as Position[], orders: [] as OpenOrder[], withdrawable: 100, at: 1 } as unknown as AccountState;
  const w = { now: 1_000_000, oid: 0, asked: [] as string[], told: [] as ProtectNotice[], answer: (_: string): string | null => null, lists: true, st };
  const list = (coin: string, buy: boolean, size: number, trigger: number) => w.lists && st.orders.push({ coin, oid: ++w.oid, buy, size, trigger, reduceOnly: true } as OpenOrder);
  const off = (oid: number) => (st.orders = st.orders.filter((o) => o.oid !== oid));
  const ask = (what: string, does: () => void): Promise<string | null> => {
    w.asked.push(what);
    const no = w.answer(what);
    // An answer lost on the way: it was done all the same.
    if (no === null || no === NO_ANSWER) does();
    return Promise.resolve(no);
  };
  const p = new Protector({
    now: () => w.now,
    accounts: () => [{ id: 'a', state: st }],
    liqOf: (_, x) => x.liquidation,
    free: () => st.withdrawable,
    decimals: () => ({ size: 3, price: 1 }),
    stop: (_, coin, buy, size, trigger) => ask(`stop ${buy ? 'buy' : 'sell'} ${size} ${coin} @${trigger}`, () => list(coin, buy, size, trigger)),
    reduce: (_, coin, buy, size) => ask(`${buy ? 'buy' : 'sell'} ${size} ${coin}`, () => {}),
    move: (_, o, price) => ask(`move ${o.trigger} to ${price}`, () => (off(o.oid), list(o.coin, o.buy, o.size, price))),
    cancel: (_, __, oids) => ask(`cancel ${oids.map((oid) => st.orders.find((o) => o.oid === oid)?.trigger)}`, () => oids.forEach(off)),
    close: (_, coin, long) => ask(`close ${long ? 'long' : 'short'} ${coin}`, () => {}),
    margin: (_, coin, usd) => ask(`margin ${usd} ${coin}`, () => {}),
    tell: (n) => w.told.push(n),
    keep: () => {},
  });
  /** So many looks, two seconds apart, and what was asked in them. */
  const look = async (n = 1, lead = true, rules = RULES) => {
    w.asked.length = 0;
    for (let i = 0; i < n; i++) {
      w.now += 2_000;
      p.check(rules, lead);
      for (let k = 0; k < 12; k++) await Promise.resolve();
    }
    return w.asked.slice();
  };
  const hold = (long: boolean, size: number, liquidation: number, mark = 100) => {
    st.positions = st.positions.filter((x) => x.size > 0 !== long);
    if (size) st.positions.push({ coin: 'BTC', size: long ? size : -size, entry: mark, pnl: 0, liquidation, cross: true } as Position);
  };
  return { w, st, p, look, hold };
}

Deno.test('a guard goes before the liquidation, stays with it as it moves, and is off once the position is gone', async () => {
  const { look, hold, p } = world();
  hold(true, 1, 80);
  assertEquals(await look(), ['stop sell 1 BTC @80.8']);
  assertEquals(await look(5), []);
  hold(true, 1, 90);
  assertEquals(await look(), ['move 80.8 to 90.9']);
  assertEquals(await look(5), []);
  hold(true, 0, 0);
  assertEquals(await look(), ['cancel 90.9']);
  assertEquals(await look(8), []);
  assertEquals(p.kept(), []);
});

Deno.test('after a reload an account not read yet has not lost its positions: its guard is known, moved, never placed again', async () => {
  const { look, hold, p, st, w } = world();
  st.orders = [{ coin: 'BTC', oid: 99, buy: false, size: 1, trigger: 80.8, reduceOnly: true } as OpenOrder];
  const kept: Guarded = { account: 'a', coin: 'BTC', long: true, trigger: 80.8, warned: true, armed: true, inside: false };
  p.recall([kept]);
  st.at = 0;
  const orders = st.orders;
  st.orders = [];
  assertEquals(await look(10), []);
  assertEquals(p.kept(), [kept]);
  (st.at = w.now), (st.orders = orders);
  hold(true, 1, 90);
  assertEquals(await look(5), ['move 80.8 to 90.9']);
});

Deno.test('a coin held long and short has a guard for each, and one gone takes off its own alone', async () => {
  const { look, hold } = world();
  hold(true, 1, 80);
  hold(false, 2, 120);
  assertEquals(await look(), ['stop sell 1 BTC @80.8', 'stop buy 2 BTC @118.8']);
  assertEquals(await look(5), []);
  hold(true, 0, 0);
  assertEquals(await look(5), ['cancel 80.8']);
});

Deno.test('one whose answer was lost is there all the same: not placed again, and any too many taken off', async () => {
  const { look, hold, w, st } = world();
  hold(true, 1, 80);
  w.answer = () => NO_ANSWER;
  // Taken, not answered, and listed only later.
  w.lists = false;
  assertEquals(await look(), ['stop sell 1 BTC @80.8']);
  assertEquals(w.told.map((n) => n.what), ['unguarded']);
  w.lists = true;
  w.answer = () => null;
  // Left alone a minute, then sent again; and here the first is listed after all.
  assertEquals(await look(31), ['stop sell 1 BTC @80.8']);
  st.orders.push({ coin: 'BTC', oid: 50, buy: false, size: 1, trigger: 80.8, reduceOnly: true } as OpenOrder);
  assertEquals(await look(), ['cancel 80.8']);
  assertEquals(st.orders.length, 1);
  assertEquals(await look(20), []);
});

Deno.test('grown, it has a guard for all of it before the old one goes, and that is placed once, however late it is listed', async () => {
  const { look, hold, w, st } = world();
  hold(true, 1, 80);
  await look();
  hold(true, 2, 80);
  w.lists = false;
  assertEquals(await look(), ['stop sell 2 BTC @80.8', 'cancel 80.8']);
  assertEquals(await look(3), []);
  w.lists = true;
  st.orders = [{ coin: 'BTC', oid: 7, buy: false, size: 2, trigger: 80.8, reduceOnly: true } as OpenOrder];
  assertEquals(await look(10), []);
});

Deno.test("a stop of the person's own before it stands in for it, and is never touched", async () => {
  const { look, hold, st } = world();
  const own = { coin: 'BTC', oid: 1, buy: false, size: 1, trigger: 85, reduceOnly: true } as OpenOrder;
  st.orders = [own];
  hold(true, 1, 80);
  assertEquals(await look(5), []);
  // Off, a guard is placed; and one of theirs a little beside that one is no guard.
  st.orders = [];
  assertEquals(await look(), ['stop sell 1 BTC @80.8']);
  st.orders.push({ ...own, oid: 500, trigger: 81.2 });
  assertEquals(await look(10), []);
  hold(true, 0, 0);
  assertEquals(await look(10), ['cancel 80.8']);
  assertEquals(st.orders.map((o) => o.trigger), [81.2]);
});

Deno.test('what was refused to a position, and how often it was acted on, does not hold for the next one', async () => {
  const { look, hold, w } = world();
  hold(true, 1, 80);
  w.answer = () => 'No';
  await look();
  assertEquals(await look(5), []);
  hold(true, 0, 0);
  await look();
  w.answer = () => null;
  hold(true, 1, 80);
  // At once, or once the one before it would have been listed.
  assertEquals(await look(5), ['stop sell 1 BTC @80.8']);
  // It comes near its liquidation: a part closed, twice at most.
  hold(true, 1, 98.5);
  assertEquals((await look(40)).filter((x) => /^(sell|close)/.test(x)), ['sell 0.25 BTC', 'sell 0.25 BTC']);
  hold(true, 0, 0);
  await look(10);
  hold(true, 1, 80);
  await look();
  hold(true, 1, 98.5);
  assertEquals((await look(40)).filter((x) => /^(sell|close)/.test(x)), ['sell 0.25 BTC', 'sell 0.25 BTC']);
});

Deno.test('a tab that does not lead warns and touches nothing; one opened inside the distance is not acted on', async () => {
  const { look, hold, w } = world();
  hold(true, 1, 98.5);
  assertEquals(await look(10, false), []);
  assertEquals(w.told.map((n) => [n.what, n.what === 'near' && n.deep]), [['near', true], ['inside', false]]);
  assertEquals((await look(20)).filter((x) => !/^stop/.test(x)), []);
});
