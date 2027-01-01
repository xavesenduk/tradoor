// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The price around a trade, for the small chart on its card: the closes from a
 * little before it went in to a little after it came out, thinned to as many as
 * a card can show. Read once from the exchange by the browser, when the card is
 * first seen, and kept in it (`trace-store.ts`): half a kilobyte a trade.
 */
import { entryOf, hasStop, hasTarget, isClosed, type Trade } from './model';

/** When and at what price, oldest first. */
export interface Trace {
  at: number[];
  price: number[];
}
/** A bar as the exchanges send it: when it opened, its open, high, low and close. */
export type Bar = readonly number[];

/** Points a card keeps: more than one every five pixels is not seen. */
export const POINTS = 64;
/** Bars asked for at most, where a shorter length than needed would only be thinned away. */
const MOST = 240;
const MINUTE = 60_000;
/** Shown before and after a trade, as a part of how long it was held; and never less than ten minutes. */
const [BEFORE, AFTER, LEAST] = [0.32, 0.26, 10 * MINUTE];

export interface Span {
  from: number;
  to: number;
  opened: number;
  closed: number;
}
/** What of the market a trade's chart shows, up to now for one still open; null where it never went in, or nothing says when. */
export function spanOf(t: Trade, now: number): Span | null {
  if (t.openedAt === null || (t.status !== 'open' && !isClosed(t))) return null;
  const opened = t.openedAt;
  const closed = Math.max(opened, t.status === 'open' ? now : (t.closedAt ?? opened));
  const held = closed - opened;
  return { from: opened - Math.max(LEAST, held * BEFORE), to: t.status === 'open' ? closed : closed + Math.max(LEAST, held * AFTER), opened, closed };
}

export const LENGTHS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
/** Lengths of bar to ask for, the best first: the shortest whose bars fit one page, then longer ones, for an exchange that no
 *  longer has those of long ago. `ms` is how long the exchange's own bar is where it lacks one of ours. */
export function lengthsFor(span: Span, page: number, ms: (length: string) => number): string[] {
  const bars = (l: string) => (span.to - span.from) / ms(l) + 2;
  const fits = LENGTHS.filter((l) => bars(l) <= page);
  const first = fits.findIndex((l) => bars(l) <= MOST);
  // Fewer than one every so often would draw another trade than the one there was.
  return (first < 0 ? fits.slice(-1) : fits.slice(first)).filter((l, i) => i === 0 || bars(l) >= 8);
}

/** At most `most` of them, the first and the last among them: of each run the one furthest from the one before, so a spike stays. */
export function thin(t: Trace, most = POINTS): Trace {
  const n = t.at.length;
  if (n <= most) return t;
  const keep = [0];
  const run = (n - 2) / (most - 2);
  for (let i = 0; i < most - 2; i++) {
    const last = t.price[keep[keep.length - 1]!]!;
    let best = Math.floor(1 + i * run);
    for (let j = best + 1; j < Math.floor(1 + (i + 1) * run); j++) if (Math.abs(t.price[j]! - last) > Math.abs(t.price[best]! - last)) best = j;
    keep.push(best);
  }
  keep.push(n - 1);
  return { at: keep.map((i) => t.at[i]!), price: keep.map((i) => t.price[i]!) };
}

/** What was paid or got at a time. */
export interface Paid {
  price: number;
  at: number;
}
/** When a step was. The first in is the trade's own opening: price settling a drawn one at a stroke writes it with the hour it closed. */
const timeOf = (t: Trade, f: Trade['fills'][number]): number => (f.kind === 'entry' && t.openedAt !== null ? t.openedAt : f.at);
/** Every price a trade went in and out at. */
export function paidOf(t: Trade): Paid[] {
  if (t.fills.length > 0) return t.fills.map((f) => ({ price: f.price, at: timeOf(t, f) }));
  return [{ price: t.entry, at: t.openedAt ?? t.startAt }, ...(t.exit !== null && t.closedAt !== null && isClosed(t) ? [{ price: t.exit, at: t.closedAt }] : [])];
}
/** How far from what the market did a price may lie and still be on it: a part of itself, or of all the chart shows. */
const [SLACK, SLACK_SEEN] = [0.0015, 0.1];
/** Whether the bars are where this was traded: every step at a price the market had within two bars of it. Not a testnet's,
 *  nor a time typed wrong, whose line would leap to each step and back. */
export function tradedOn(bars: readonly Bar[], ms: number, paid: readonly Paid[]): boolean {
  const seen = Math.max(...bars.map((b) => b[2]!)) - Math.min(...bars.map((b) => b[3]!));
  return paid.every(({ price, at }) => {
    const slack = Math.max(price * SLACK, seen * SLACK_SEEN);
    return bars.some((b) => b[0]! > at - 3 * ms && b[0]! <= at + 2 * ms && price >= b[3]! - slack && price <= b[2]! + slack);
  });
}
/** The bars as a trace, or null where they do not cover it: too few, begun after it went in, or over before it came out. */
export function traceOf(bars: readonly Bar[], ms: number, span: Span): Trace | null {
  const inside = bars.filter((b) => b[0]! + ms > span.from && b[0]! < span.to && b.slice(1, 5).every((v) => v > 0));
  const going = inside.filter((b) => b[0]! <= span.opened).at(-1);
  if (inside.length < 4 || !going || inside.at(-1)![0]! + 2 * ms < span.closed) return null;
  return thin({ at: [Math.max(span.from, inside[0]![0]!), ...inside.map((b) => Math.min(span.to, b[0]! + ms))], price: [inside[0]![1]!, ...inside.map((b) => b[4]!)] });
}

/** The price as it stood at `at`, by the closes either side. */
export function priceAt(t: Trace, at: number): number {
  const i = t.at.findIndex((ms) => ms >= at);
  if (i <= 0) return t.price[i === 0 ? 0 : t.price.length - 1]!;
  const [a, b] = [t.at[i - 1]!, t.at[i]!];
  return t.price[i - 1]! + ((t.price[i]! - t.price[i - 1]!) * (at - a)) / (b - a || 1);
}

export interface Dot {
  x: number;
  y: number;
  way: 'in' | 'out';
}
/** A card's chart, ready to draw: SVG paths, and where its dots and lines stand. */
export interface Shape {
  before: string;
  held: string;
  after: string;
  zone: string;
  dots: Dot[];
  entry: { x: number; y: number };
  stop: { y: number; from: number; to: number } | null;
  /** Only where it is asked for: one never reached would take the room the price needs. */
  target: { y: number } | null;
}

const short = (v: number): string => String(Number(v.toFixed(1)));

/** What is left of the width for the time to come, where a trade still open is drawn with what it aims for. */
const AHEAD = 0.3;
/** `trace` in a box `w` by `h`; null draws the way from step to step alone. `aims`, for a trade being typed: its stop and its
 *  target have their room however far off, the target a line too, and one still open has not run to the edge. */
export function shapeOf(t: Trade, trace: Trace | null, span: Span, w: number, h: number, aims = false): Shape {
  const inward = (k: string) => k === 'entry' || k === 'add';
  const steps = t.fills.length > 0 ? t.fills.map((f) => ({ at: timeOf(t, f), price: f.price, way: inward(f.kind) ? ('in' as const) : ('out' as const) })) : [{ at: span.opened, price: t.entry, way: 'in' as const }];
  if (t.exit !== null && !steps.some((s) => s.way === 'out')) steps.push({ at: span.closed, price: t.exit, way: 'out' });
  // On the price's own way, each at its time: what was filled is on the line, not beside it.
  const at = steps.map((s) => ({ ...s, at: Math.min(span.closed, Math.max(span.opened, s.at)) })).sort((a, b) => a.at - b.at);
  const points = [...(trace ? trace.at.map((ms, i) => ({ at: ms, price: trace.price[i]! })) : []), ...at].sort((a, b) => a.at - b.at);
  let [lo, hi] = [Math.min(...points.map((p) => p.price)), Math.max(...points.map((p) => p.price))];
  // A stop is worth its room, but not one so far off that the price becomes a flat line.
  const far = aims ? entryOf(t) * 0.5 : (hi - lo) * 2.5;
  const stop = hasStop(t) && t.stop > lo - far && t.stop < hi + far ? t.stop : null;
  const target = aims && hasTarget(t) && t.target > lo - far && t.target < hi + far ? t.target : null;
  for (const v of [stop, target]) if (v !== null) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  const pad = Math.min(12, h * 0.1);
  const room = aims && t.status === 'open' ? w * (1 - AHEAD) : w;
  const x = (ms: number) => ((ms - span.from) / (span.to - span.from)) * room;
  const y = (v: number) => (hi > lo ? pad + (1 - (v - lo) / (hi - lo)) * (h - 2 * pad) : h / 2);
  const path = (of: typeof points) => of.map((p, i) => `${i ? 'L' : 'M'}${short(x(p.at))} ${short(y(p.price))}`).join('');
  // The steps come first and last of what was held, whatever bar shares their moment.
  const first = points.indexOf(at[0]!);
  const last = t.status === 'open' ? points.length - 1 : points.indexOf(at[at.length - 1]!);
  const entry = { x: x(at[0]!.at), y: y(entryOf(t)) };
  const going = points.slice(first, last + 1);
  const end = x(points[last]!.at);
  return {
    before: path(points.slice(0, first + 1)),
    held: path(going),
    after: path(points.slice(last)),
    zone: `${path(going)}L${short(end)} ${short(entry.y)}L${short(entry.x)} ${short(entry.y)}Z`,
    dots: at.map((s) => ({ x: x(s.at), y: y(s.price), way: s.way })),
    entry,
    stop: stop === null ? null : { y: y(stop), from: entry.x, to: Math.max(end, entry.x + 12) },
    target: target === null ? null : { y: y(target) },
  };
}
