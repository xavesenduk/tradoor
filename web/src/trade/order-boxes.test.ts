// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { boxFits, boxLeverage, boxName, boxOk, boxStop, boxTurns, boxWorth, limitFill, MAX_BOXES, readBoxes, type BoxOn, type OrderBox } from './order-boxes.ts';

const value: OrderBox = { by: 'value', amount: 500, sl: 1 };
const risk: OrderBox = { by: 'risk', amount: 1, sl: 0.5 };
const margin: OrderBox = { by: 'margin', amount: 20, sl: 1 };
const coin: OrderBox = { by: 'coin', amount: 0.01, sl: 1, coin: 'BTC' };
const on = (o: Partial<BoxOn> = {}): BoxOn => ({ account: 1200, free: 1000, leverage: 20, cross: true, most: 100, held: false, coin: 'BTC', price: 50_000, ...o });

Deno.test('a risk is sized so its stop loses that share of the account', () => {
  assertEquals(boxWorth(value, on({ account: 0, leverage: 0, price: 0 })), 500);
  assertEquals(boxWorth(risk, on()), 2400);
  assertAlmostEquals((boxWorth(risk, on()) * risk.sl) / 100, 12);
  assertEquals(boxWorth(risk, on({ account: 0 })), 0, 'the account not known yet: no size');
});

Deno.test('a margin is times the leverage, once that is known; an amount of a coin is for that coin alone', () => {
  assertEquals(boxWorth(margin, on()), 400);
  assertEquals(boxWorth(margin, on({ leverage: 0 })), 0);
  assertEquals(boxWorth(coin, on()), 500);
  assertEquals(boxWorth(coin, on({ price: 0 })), 0);
  assertEquals(boxWorth(coin, on({ coin: 'ETH' })), 0);
  assertEquals([boxFits(coin, 'BTC'), boxFits(coin, 'ETH'), boxFits(margin, 'ETH')], [true, false, true]);
  assertEquals(readBoxes([margin, coin, { ...coin, coin: undefined }, { ...coin, coin: '' }, { ...coin, coin: 5 }]), [margin, coin]);
  assertEquals([boxName(margin), boxName(margin, 'Marge'), boxName(coin), boxName({ ...coin, amount: 1e-7 })], ['Margin $20', 'Marge $20', '0.01 BTC', '0.0000001 BTC']);
});

Deno.test('one with a leverage of its own goes by that, no more than the coin takes', () => {
  const at = (x: number, cross = true): OrderBox => ({ ...margin, lever: { cross, x } });
  assertEquals([boxWorth(at(50), on()), boxWorth(at(50), on({ leverage: 0 })), boxWorth(at(500), on())], [1000, 1000, 2000]);
  assertEquals([boxLeverage(at(50), on({ most: 0 })), boxLeverage(margin, on())], [50, 20]);
  assertEquals([boxTurns(margin, on()), boxTurns(at(20), on()), boxTurns(at(20, false), on()), boxTurns(at(50), on()), boxTurns(at(20), on({ leverage: 0 }))], [false, false, true, true, true]);
  assertEquals(readBoxes([at(50), { ...margin, lever: null }, { ...margin, lever: { x: 5 } }, { ...margin, lever: { cross: true, x: 0 } }, { ...margin, lever: { cross: true, x: 2.5 } }, { ...margin, lever: { cross: true, x: 1001 } }, { ...margin, lever: { cross: true, x: '5' } }]), [at(50)]);
});

Deno.test('the stop is under a long and over a short', () => {
  assertAlmostEquals(boxStop(value, true, 45_000), 44_550);
  assertAlmostEquals(boxStop(value, false, 45_000), 45_450);
});

Deno.test('a limit past the book fills at the book, and its stop goes from there', () => {
  assertEquals(limitFill(true, 44_000, 45_000), 44_000);
  assertEquals(limitFill(true, 46_000, 45_000), 45_000);
  assertEquals(limitFill(false, 44_000, 45_000), 45_000);
  assertEquals(limitFill(false, 46_000, 45_000), 46_000);
  assertEquals(limitFill(true, 46_000, 0), 46_000);
});

Deno.test('a stored document gives only boxes that can be used, ten at most', () => {
  assertEquals(readBoxes(undefined), []);
  assertEquals(readBoxes({ 0: value }), []);
  assertEquals(readBoxes([null, 1, { by: 'x', amount: 1, sl: 1 }, { ...value, amount: '500' }, { ...value, sl: 0 }, { ...value, sl: 100 }, { ...risk, amount: 101 }, { ...value, amount: NaN }, value]), [value]);
  assertEquals(readBoxes(Array(14).fill(risk)).length, MAX_BOXES);
  assertEquals(boxOk({ ...value, amount: Infinity }), false);
});

Deno.test('a box names itself short', () => {
  assertEquals(boxName(value), '$500');
  assertEquals(boxName({ ...value, amount: 2500 }), '$2,500');
  assertEquals(boxName({ ...value, amount: 12_500 }), '$12.5k');
  assertEquals(boxName({ ...value, amount: 1_500_000 }), '$1.5M');
  assertEquals(boxName({ ...risk, amount: 0.5 }), 'Risk 0.5%');
});
