// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { newBefore, tradesOf, tripsOf } from './trips.ts';
import type { AccountRef, AccountState, Fill } from './protocol.ts';

let tid = 0;
const fill = (time: number, dir: string, size: number, price: number): Fill => ({ coin: 'BTC', price, size, buy: dir === 'Open Long' || dir === 'Close Short' || dir === 'Buy', time, dir, pnl: 0, fee: 0, oid: 0, tid: ++tid, xid: `x${tid}`, crossed: true });
const M = 'bitget-perp:BTCUSDT';
const said = (fills: Fill[], now: number) => tripsOf(fills, now, 'k', M, 1).map((t) => `${t.side} ${t.openedAt} ${t.closedAt ?? 'open'}`);

Deno.test('a device told the position is closed before the fill that closed it writes no trade the other way round', () => {
  const list = [fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 1, 110), fill(3, 'Open Long', 1, 120)];
  assertEquals(said(list, 1), ['long 1 2', 'long 3 open'], 'in step');
  assertEquals(said(list, 0), [], 'the phone closed it: flat, its fill still on the way');
  assertEquals(said([...list, fill(4, 'Close Long', 1, 130)], 0), ['long 1 2', 'long 3 4'], 'the fill is here');
});

Deno.test('nor one told of a new position before the fill that opened it', () => {
  const list = [fill(1, 'Open Short', 1, 100), fill(2, 'Close Short', 1, 90)];
  assertEquals(said(list, 1), []);
  assertEquals(said([...list, fill(3, 'Open Long', 1, 95)], 1), ['short 1 2', 'long 3 open']);
});

Deno.test('nor one still short of a piece of an order', () => {
  const list = [fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 0.5, 110), fill(2, 'Close Long', 0.5, 110), fill(3, 'Open Long', 1, 120), fill(4, 'Close Long', 0.5, 130)];
  assertEquals(said(list, 0), [], 'the last half of the close is on its way');
  assertEquals(said([...list, fill(4, 'Close Long', 0.5, 130)], 0), ['long 1 2', 'long 3 4']);
  // An exchange that calls an opening only a buy: its closes still say.
  const buys = list.map((f) => (f.dir === 'Open Long' ? { ...f, dir: 'Buy' } : f));
  assertEquals(said(buys, 0), []);
});

Deno.test('turned round in one millisecond, it closes and then opens, whichever fill was heard first', () => {
  const [open, close, turn] = [fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 1, 90), fill(2, 'Open Short', 2, 90)];
  assertEquals(said([open, close, turn], -2), ['long 1 2', 'short 2 open']);
  assertEquals(said([open, { ...turn, tid: close.tid }, { ...close, tid: turn.tid }], -2), ['long 1 2', 'short 2 open']);
});

Deno.test('a trade is named by the fills that opened it, the same on a laptop that heard them and a phone that read them back', () => {
  const parts = [fill(1_000, 'Open Long', 1, 100), fill(1_000, 'Open Long', 2, 101), fill(1_400, 'Open Long', 1, 102), fill(90_000, 'Open Long', 1, 99)];
  const laptop = tripsOf(parts, 5, 'laptop', M, 1)[0]!;
  // Read back in another order, numbered anew, 7 ms on.
  const phone = tripsOf([parts[1]!, parts[2]!, parts[0]!, parts[3]!].map((f, i) => ({ ...f, tid: i, time: f.time + 7 })), 5, 'phone', M, 1)[0]!;
  assertEquals(laptop.opens, parts.slice(0, 3).map((f) => f.xid!).sort(), 'not the one added later');
  assertEquals(phone.opens, laptop.opens);
  // Turned round in one order: the fill that closed the long is the one that opened the short.
  const turned = tripsOf([fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 3, 90)], -2, 'k', M, 1);
  assertEquals(turned.map((t) => [t.side, t.opens.length]), [['long', 1], ['short', 1]]);
  // In pieces of one millisecond, heard in another order: another piece reaches flat, and they still know each other's.
  const [open, a, b] = [fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 1.5, 90), fill(2, 'Open Short', 1.5, 90)];
  const heard = [[open, a, b], [open, { ...b, tid: a.tid, dir: 'Close Long' }, { ...a, tid: b.tid, dir: 'Open Short' }]].map((l) => tripsOf(l, -2, 'k', M, 1)[1]!);
  assertEquals(heard.map((t) => t.opens), [[a.xid!, b.xid!].sort(), [a.xid!, b.xid!].sort()]);
});

const account = { id: 'a', venue: 'bitget', network: 'mainnet', owner: 'KEY', label: '', mode: 'trade', agent: null, validUntil: 0, created: 0 } as unknown as AccountRef;
const state = (s: Partial<AccountState>) => ({ value: 0, marginUsed: 0, notional: 0, withdrawable: 0, positions: [], orders: [], fills: [], assetData: {}, at: 0, ...s }) as AccountState;
const held = (size: number) => ({ coin: 'BTC', size, entry: 100, value: 0, pnl: 0, roe: 0, liquidation: null, leverage: 5, cross: true, margin: 0, funding: 0 });
const told = (s: Partial<AccountState>, a = account) => tradesOf(a, state(s), (coin) => `bitget:${coin}`).map((t) => `${t.side} ${t.openedAt} ${t.closedAt ?? 'open'}`);

Deno.test('in hedge mode a long and a short of one coin are two trades, not one netted', () => {
  const fills = [fill(1, 'Open Long', 1, 100), fill(2, 'Open Short', 2, 105), fill(3, 'Close Long', 1, 110)];
  assertEquals(told({ fills, positions: [held(-2)], twoSided: true }), ['long 1 3', 'short 2 open']);
  assertEquals(told({ fills: fills.slice(0, 2), positions: [held(1), held(-2)], twoSided: true }), ['long 1 open', 'short 2 open']);
});

Deno.test('spot is never short: coins still held do not turn the sale before them into one', () => {
  const spot = (time: number, dir: string) => ({ ...fill(time, dir, 1, 100), coin: 'BTC/USDT' });
  const list = [spot(1, 'Buy'), spot(2, 'Sell'), spot(3, 'Buy')];
  assertEquals(told({ fills: list }), ['long 1 2', 'long 3 open']);
  assertEquals(told({ fills: list.slice(1) }), ['long 3 open'], 'what was sold first had been bought before the history');
});

Deno.test('what was held before a fill never changes: where it comes out otherwise, the coin waits', () => {
  const b = newBefore();
  const say = (fills: Fill[], size: number, trust = false) => tradesOf(account, state({ fills, positions: size ? [held(size)] : [] }), () => M, b, trust).map((t) => `${t.side} ${t.openedAt} ${t.closedAt ?? 'open'}`);
  const list = [fill(1, 'Open Long', 1, 100), fill(2, 'Close Long', 1.5, 90), fill(2, 'Open Short', 1.5, 90), fill(3, 'Close Short', 2, 80)];
  assertEquals(say(list, 0), ['long 1 2', 'short 2 3']);
  // Half of the next order here, the whole of it in the position: every fill may still have done what it says.
  const half = [...list, fill(4, 'Open Long', 0.5, 85)];
  assertEquals([say(half, 1), b.doubt], [[], true]);
  assertEquals([say([...half, fill(4, 'Open Long', 0.5, 85)], 1), b.doubt], [['long 1 2', 'short 2 3', 'long 4 open'], false]);
  // The oldest fills gone from the list, what is left still stands.
  assertEquals([say([...half.slice(3), fill(4, 'Open Long', 0.5, 85)], 1).length, b.doubt], [1, false]);
  // Read wrong the first time (one too many held), it is believed once it has stood so.
  say(half, 1.5, true);
  const more = [...half, fill(5, 'Close Long', 0.5, 90), fill(6, 'Open Short', 1, 95)];
  assertEquals([say(more, -1), b.doubt], [[], true]);
  assertEquals([say(more, -1, true), b.doubt], [['long 1 2', 'short 2 3', 'long 4 5', 'short 6 open'], false]);
});
