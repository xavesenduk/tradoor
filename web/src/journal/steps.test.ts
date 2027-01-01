// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert';
import { book, localInput, type Trade } from './model.ts';
import { coinsOf, fillsOf, inUnit, levelsOf, sharesOf, slid, split, SPLITS, step, stepsOf, stepsProblem, told, whole, type In } from './steps.ts';

const MIN = 60_000;
const T = 1_766_588_400_000;
const trade = (t: Partial<Trade> = {}): Trade => ({
  id: 1, drawingId: null, tracked: true, market: 'bitget-perp:BTCUSDT', side: 'long', timeframe: '', startAt: T, entry: 100, stop: 90, target: 120, risk: 10, qty: 1, leverage: 10,
  status: 'open', openedAt: T, closedAt: null, exit: null, fees: 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [], fills: [], ...t,
});
const how = { unit: 'coins' as const, plain: (v: number) => String(Number(v.toFixed(2))), clock: localInput };
const into = (price: number, coins: number, at = T): In => ({ price, coins, at });

Deno.test('shares are even until one is typed, and the blank ones take what is left', () => {
  assertEquals(sharesOf([step('1')]), [100]);
  assertEquals(sharesOf([step('1'), step('2')]), [50, 50]);
  assertEquals(sharesOf([step('1', '25'), step('2')]), [25, 75]);
  assertEquals(sharesOf([step('1', '50%'), step('2'), step('3')]), [50, 25, 25]);
  assertEquals(sharesOf([step('1', '50')]), [50], 'half out, half still held');
  assertEquals(sharesOf(split([step('1'), step('2'), step('3')], SPLITS[3]![0]!)), [33, 33, 34]);
  for (const [n, list] of Object.entries(SPLITS)) for (const parts of list) assertEquals([parts.length, parts.reduce((a, b) => a + b)], [Number(n), 100]);
});

Deno.test('steps that cannot be kept say why', () => {
  assertEquals(stepsProblem([step()]), null, 'none is fine');
  assertEquals(stepsProblem([step('100', '50')]), null);
  assertEquals(stepsProblem([step('100'), step('')]), 'Give every step a price, or take it out.');
  assertEquals(stepsProblem([step('abc')]), 'Each price is a number above 0.');
  assertEquals(stepsProblem([step('100', '60'), step('110', '60')]), 'The parts come to more than all of it.');
  assertEquals(stepsProblem([step('100', '100'), step('110')]), 'The parts leave nothing for the last one.');
  assertEquals(stepsProblem([step('100', '0'), step('110', '50')]), 'Each part is more than 0%.');
});

Deno.test('entries average by their size', () => {
  assertEquals(whole([into(100, 1), into(90, 3)]), { coins: 4, average: 92.5 });
  // The same margin at a lower price is more coins.
  assertEquals([step('100', '10'), step('50', '10')].map((s) => coinsOf(s, 'margin', 10)), [1, 2]);
  const flipped = inUnit([step('100', '10')], 'margin', 'coins', 10);
  assertEquals([flipped[0]!.size, inUnit(flipped, 'coins', 'margin', 10)[0]!.size], ['1', '10']);
});

Deno.test('the furthest stop or target takes the rest, typed in any order', () => {
  assertEquals(levelsOf([step('120'), step('110', '40')], 'take', 100, 1), { end: 120, legs: [{ kind: 'take', price: 110, share: 0.4 }] });
  assertEquals(levelsOf([step('95'), step('90')], 'cut', 100, 2), { end: 90, legs: [{ kind: 'cut', price: 95, share: 1 }] }, 'half of a position twice its entry');
  assertEquals(levelsOf([step()], 'take', 100, 1), { end: null, legs: [] });
});

Deno.test('averaged in and out in parts: what it made is against the average', () => {
  const fills = fillsOf([into(100, 1), into(90, 1, T + MIN)], [step('105', '50'), step('93')], true, T + 9 * MIN);
  assertEquals(fills.map((f) => [f.kind, f.price, f.qty]), [['entry', 100, 1], ['add', 90, 1], ['take', 105, 1], ['cut', 93, 1]]);
  assertEquals(book({ side: 'long', fills }).realized, 10 - 2);
  assertEquals(fillsOf([into(100, 1)], [step('105', '50')], false, T).map((f) => [f.kind, f.qty]), [['entry', 1], ['cut', 0.5]], 'a short out higher cut half its loss');
  assertEquals(fillsOf([into(100, 1)], [step()], true, T).length, 1, 'nothing out yet');
});

Deno.test('a trade reads into the form and back out as it was', () => {
  const third = 2 / 3;
  const done = trade({ status: 'closed', closedAt: T + 9 * MIN, exit: 110, fills: [
    { kind: 'entry', price: 100.123456, qty: 1, at: T }, { kind: 'add', price: 90, qty: 1, at: T + MIN + 7 },
    { kind: 'take', price: 105, qty: third, at: T + 5 * MIN + 3 }, { kind: 'take', price: 115, qty: 2 * third, at: T + 9 * MIN },
  ] });
  const s = stepsOf(done, { ...how, done: true });
  assertEquals([s.ins.map((x) => x.price), s.outs.map((x) => x.size)], [['100.12', '90'], ['33.33', '']]);
  const back = fillsOf(s.ins.map((x, i) => into([100.123456, 90][i]!, coinsOf(x, 'coins', 10), i === 0 ? T : x.was!.at!.value)), s.outs, true, done.closedAt!);
  assertEquals(back.map((f) => [f.kind, f.price, f.at]), done.fills.map((f) => [f.kind, f.price, f.at]), 'to the millisecond, and to the last decimal');
  back.forEach((f, i) => assertAlmostEquals(f.qty, done.fills[i]!.qty, 1e-9));
  // Its plan: price follows it in at two prices, out at two, stopped at two.
  const plan = stepsOf(trade({ auto: true, legs: [{ kind: 'add', price: 95, share: 1 }, { kind: 'take', price: 110, share: 1 }, { kind: 'cut', price: 92, share: 0.5 }] }), { ...how, done: false });
  assertEquals([plan.ins.map((x) => x.price), plan.targets.map((x) => [x.price, x.size]), plan.stops.map((x) => [x.price, x.size])], [['100', '95'], [['110', '50'], ['120', '']], [['92', '25'], ['90', '']]]);
  assertEquals(levelsOf(plan.targets, 'take', 100, 2), { end: 120, legs: [{ kind: 'take', price: 110, share: 1 }] });
  // None set, none shown; one that kept no fills shows the exit it has.
  const bare = stepsOf(trade({ stop: 100, target: 100, status: 'closed', exit: 104, closedAt: T }), { ...how, done: true });
  assertEquals([bare.stops, bare.targets, bare.outs.map((x) => x.price)], [[step()], [step()], ['104']]);
});

Deno.test('what price filled is told again by hand, for a step to follow', () => {
  const t = trade({ auto: true, fills: [{ kind: 'entry', price: 100, qty: 1, at: T }, { kind: 'take', price: 110, qty: 0.5, at: T + 1, leg: 0 }, { kind: 'stop', price: 90, qty: 0.5, at: T + 2 }] });
  assertEquals(told(t).map((f) => [f.kind, 'leg' in f]), [['entry', false], ['take', false], ['cut', false]]);
  assertEquals(told(trade())[0], { kind: 'entry', price: 100, qty: 1, at: T });
});

Deno.test('a share put by a slider: the blank ones take what is left, the typed ones give way, never over all of it', () => {
  const of = (...sizes: string[]) => sizes.map((s, i) => step(String(i + 1), s));
  const text = (steps: ReturnType<typeof of>) => steps.map((s) => s.size);
  assertEquals(text(slid(of('', ''), 0, 30)), ['30', '']);
  assertEquals(sharesOf(slid(of('', ''), 0, 30)), [30, 70]);
  assertEquals(text(slid(of('30', ''), 1, 80)), ['20', '80'], 'the first gives way');
  assertEquals(text(slid(of('30', '40'), 1, 50)), ['30', '50'], 'room left: nobody gives way, a part is still held');
  assertEquals(text(slid(of('', ''), 0, 100)), ['99', ''], 'one per cent for the other');
  assertEquals(text(slid(of('50', '30', ''), 0, 90)), ['90', '9', '']);
  assertEquals(text(slid(of('40', '30', '30'), 0, 60)), ['60', '30', '10'], 'the last back');
  assertEquals(text(slid(of(''), 0, 100)), ['100']);
  assertEquals(text(slid(of(''), 0, 0)), ['1']);
  assertEquals(text(slid(of('33.3', '33.3', '33.4'), 1, 34)), ['33.3', '34', '32.7']);
  // Whatever is slid where, the parts never come to more than all of it, and none to nothing.
  let seed = 7;
  const roll = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  for (let k = 0; k < 3000; k++) {
    let steps = of(...Array.from({ length: 1 + roll(6) }, () => ''));
    for (let m = 0; m < 8; m++) steps = slid(steps, roll(steps.length), roll(121) - 10);
    const shares = sharesOf(steps);
    assertEquals(shares.every((v) => v > 0.99), true, JSON.stringify(steps));
    assertEquals(shares.reduce((a, b) => a + b, 0) <= 100.01, true, JSON.stringify(steps));
    assertEquals(stepsProblem(steps), null);
  }
});
