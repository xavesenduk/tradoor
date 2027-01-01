// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A trade's steps as a form has them: in at one price or more, out in one go or
 * in parts, and the stops and targets still planned. One step is one field;
 * another is a tap, and what it takes is split evenly until a share is typed.
 */
import { coinsFor, marginFor } from './legs';
import { book, hasStop, hasTarget, typed, typedTime, type Fill, type Leg, type LegKind, type Trade } from './model';

/** A field filled from a number it cannot show in full: left as it was, it still is that number. */
interface Known {
  text: string;
  value: number;
}
const read = (text: string, known: Known | undefined): number => (known && text === known.text ? known.value : typed(text));

export interface Step {
  price: string;
  /** Going in, how much of it; coming out, its share of the position in per cent, blank for an even part of what is left. */
  size: string;
  /** When, as a datetime-local field has it; blank for when the trade opened, or closed. */
  at: string;
  was?: { price?: Known; size?: Known; at?: Known };
}
export const step = (price = '', size = '', at = ''): Step => ({ price, size, at });
export const priceOf = (s: Step): number => read(s.price, s.was?.price);
export const sizeIn = (s: Step): number => read(s.size, s.was?.size);
/** When a step came, in ms, or `other` where it does not say. */
export const timeOf = (s: Step, other: number): number => (s.at === '' ? other : s.was?.at && s.at === s.was.at.text ? s.was.at.value : typedTime(s.at));

/** Splits worth a tap, by how many steps there are: the last of each takes the rest. */
export const SPLITS: Record<number, readonly (readonly number[])[]> = {
  2: [[50, 50], [25, 75], [75, 25]],
  3: [[33, 33, 34], [50, 25, 25], [25, 25, 50]],
  4: [[25, 25, 25, 25], [40, 30, 20, 10]],
};
export const split = (steps: readonly Step[], parts: readonly number[]): Step[] => steps.map((s, i) => ({ ...s, size: i === steps.length - 1 ? '' : String(parts[i]) }));

/** What each step takes, in per cent: as typed, the blank ones an even part each of what that leaves. */
export function sharesOf(steps: readonly Step[]): number[] {
  const given = steps.map((s) => (s.size.trim() === '' ? null : sizeIn(s)));
  const left = Math.max(0, 100 - given.reduce<number>((sum, v) => sum + (v ?? 0), 0));
  const blank = given.filter((v) => v === null).length;
  return given.map((v) => v ?? left / blank);
}
/** One step's share put at `to` by a slider: at least one per cent, and one for each of the others, whose typed shares give way from the last back where they would come to more than all of it. */
export function slid(steps: readonly Step[], i: number, to: number): Step[] {
  const share = Math.round(Math.min(100 - (steps.length - 1), Math.max(1, to)));
  const typedIn = (s: Step, j: number): boolean => j !== i && s.size.trim() !== '';
  let over = share - 100 + steps.reduce((sum, s, j) => sum + (j === i ? 0 : typedIn(s, j) ? sizeIn(s) || 0 : 1), 0);
  const sizes = steps.map((s) => s.size);
  sizes[i] = String(share);
  for (let j = steps.length - 1; j >= 0 && over > 1e-9; j--) {
    if (!typedIn(steps[j]!, j)) continue;
    const had = sizeIn(steps[j]!) || 0;
    const give = Math.min(over, Math.max(0, had - 1));
    over -= give;
    if (give > 0) sizes[j] = String(Number((had - give).toFixed(1)));
  }
  return steps.map((s, j) => (sizes[j] === s.size ? s : { ...s, size: sizes[j]! }));
}
const total = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** Why the steps cannot be kept, in words, or null. One step with no price is none at all. */
export function stepsProblem(steps: readonly Step[]): string | null {
  if (steps.length === 1 && steps[0]!.price.trim() === '') return null;
  if (steps.some((s) => !(priceOf(s) > 0))) return steps.length > 1 ? 'Give every step a price, or take it out.' : 'Each price is a number above 0.';
  const shares = sharesOf(steps);
  if (shares.some((v) => !(v > 0))) return total(shares) > 99.9 ? 'The parts leave nothing for the last one.' : 'Each part is more than 0%.';
  return total(shares) > 100.01 ? 'The parts come to more than all of it.' : null;
}
export const isNone = (steps: readonly Step[]): boolean => steps.every((s) => s.price.trim() === '');

/** What went in, or is to. */
export interface In {
  price: number;
  coins: number;
  at: number;
}
/** All of it together: the coins, and the price they average. */
export function whole(ins: readonly In[]): { coins: number; average: number } {
  const coins = total(ins.map((i) => i.coins));
  return { coins, average: coins > 0 ? total(ins.map((i) => i.coins * i.price)) / coins : 0 };
}

/** The end that stops, or targets, come to: the furthest from the entry takes what is left, each before it its part,
 *  as a share of the entry's size, `times` which the whole position is. */
export function levelsOf(steps: readonly Step[], kind: Extract<LegKind, 'take' | 'cut'>, entry: number, times: number): { end: number | null; legs: Leg[] } {
  if (isNone(steps)) return { end: null, legs: [] };
  const shares = sharesOf(steps);
  const by = steps.map((s, i) => ({ price: priceOf(s), share: (shares[i]! / 100) * times })).sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  return { end: by[by.length - 1]!.price, legs: by.slice(0, -1).map((l) => ({ kind, ...l })) };
}

/** Each part out by what it did against what was held as it went: one in profit took it, one at a loss cut it. */
function named(fills: Fill[], side: Trade['side']): Fill[] {
  const order = [...fills].sort((a, b) => a.at - b.at);
  const { made } = book({ side, fills: order });
  return fills.map((f) => {
    const v = made[order.indexOf(f)]!;
    return v === null ? f : { ...f, kind: v >= 0 ? 'take' : 'cut' };
  });
}

/** Everything in and out as the server keeps it. */
export function fillsOf(ins: readonly In[], outs: readonly Step[], long: boolean, closedAt: number): Fill[] {
  const { coins } = whole(ins);
  const shares = isNone(outs) ? [] : sharesOf(outs);
  const fills = [
    ...ins.map((x, i): Fill => ({ kind: i === 0 ? 'entry' : 'add', price: x.price, qty: x.coins, at: Math.max(x.at, ins[0]!.at) })),
    ...shares.map((share, i): Fill => ({ kind: 'take', price: priceOf(outs[i]!), qty: (share / 100) * coins, at: Math.max(timeOf(outs[i]!, closedAt), ins[0]!.at) })),
  ];
  return named(fills, long ? 'long' : 'short');
}

/** A trade's fills told by hand once more, for one to be put after them: as `fillsOf` writes them. */
export function told(t: Trade): Fill[] {
  if (t.fills.length === 0) return [{ kind: 'entry', price: t.entry, qty: t.qty, at: t.openedAt ?? t.startAt }];
  return named(t.fills.map(({ kind, price, qty, at }) => ({ kind, price, qty, at })), t.side);
}

export type Unit = 'margin' | 'coins';
/** What a form starts from: every step of a trade, those done and those planned. */
export interface Steps {
  ins: Step[];
  outs: Step[];
  stops: Step[];
  targets: Step[];
}

/** A trade's steps as fields. `done`: what was filled, for a trade told by hand; else its plan, for price to follow. */
export function stepsOf(t: Trade, how: { done: boolean; unit: Unit; plain: (v: number) => string; clock: (ms: number) => string }): Steps {
  const short = (v: number) => String(Number(v.toPrecision(6)));
  const lever = t.leverage > 0 ? t.leverage : 1;
  const price = (v: number): Known => ({ text: how.plain(v), value: v });
  const at = (ms: number): Known => ({ text: how.clock(ms), value: ms });
  const make = (p: Known, size?: Known, when?: Known): Step => ({ price: p.text, size: size?.text ?? '', at: when?.text ?? '', was: { price: p, size, at: when } });
  const into = (p: number, coins: number, when?: Known): Step => {
    const value = how.unit === 'coins' ? coins : marginFor(coins, p, lever);
    return make(price(p), { text: how.unit === 'coins' || Math.abs(value) < 1 ? short(value) : String(Number(value.toFixed(2))), value }, when);
  };
  const share = (v: number): Known => ({ text: String(Number(v.toFixed(2))), value: v });

  const inward = t.fills.filter((f) => f.kind === 'entry' || f.kind === 'add');
  const outward = t.fills.filter((f) => f.kind !== 'entry' && f.kind !== 'add');
  const adds = t.legs.filter((l) => l.kind === 'add');
  const filled = how.done && inward.length > 0;
  const first = t.openedAt ?? t.startAt;
  const ins = filled ? inward.map((f, i) => into(f.price, f.qty, i > 0 && f.at !== first ? at(f.at) : undefined)) : [into(t.entry, t.qty), ...(how.done ? [] : adds.map((l) => into(l.price, l.share * t.qty)))];
  const bought = filled ? total(inward.map((f) => f.qty)) : t.qty * (1 + (how.done ? 0 : total(adds.map((l) => l.share))));

  let outs = outward.map((f) => make(price(f.price), share((f.qty / bought) * 100), f.at !== t.closedAt ? at(f.at) : undefined));
  if (outs.length === 0 && t.exit !== null) outs = [make(price(t.exit))];
  // All of it out: the last step takes the rest, whatever becomes of the others.
  if (t.status !== 'open' && outs.length > 0) outs[outs.length - 1] = { ...outs[outs.length - 1]!, size: '' };

  const plan = (kind: LegKind, end: number | null): Step[] => {
    const legs = t.legs.filter((l) => l.kind === kind).map((l) => make(price(l.price), share(((l.share * t.qty) / bought) * 100)));
    return end === null ? [step()] : [...legs, make(price(end))];
  };
  return { ins, outs: outs.length > 0 ? outs : [step()], stops: plan('cut', hasStop(t) ? t.stop : null), targets: plan('take', hasTarget(t) ? t.target : null) };
}

/** The coins a step in buys, sized in its unit. */
export const coinsOf = (s: Step, unit: Unit, leverage: number): number => (unit === 'coins' ? sizeIn(s) : coinsFor(sizeIn(s), priceOf(s), leverage));
/** The same steps in, sized in the other unit. */
export function inUnit(steps: readonly Step[], from: Unit, to: Unit, leverage: number): Step[] {
  if (from === to) return [...steps];
  return steps.map((s) => {
    const coins = coinsOf(s, from, leverage);
    if (!(coins > 0)) return { ...s, size: '' };
    const value = to === 'coins' ? coins : marginFor(coins, priceOf(s), leverage);
    const text = to === 'coins' || value < 1 ? String(Number(value.toPrecision(6))) : String(Number(value.toFixed(2)));
    return { ...s, size: text, was: { ...s.was, size: { text, value } } };
  });
}
