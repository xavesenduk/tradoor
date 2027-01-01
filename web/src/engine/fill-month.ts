// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * One closed month of a market, whole: every bar its exchange has of it. An
 * answer may come back empty, short, or without the bar where two pages meet,
 * and a month kept so would stay so, a hole no chart could tell from an hour
 * without a trade. So each bar missing is either between two bars of one answer
 * — the exchange's own word that there is none — or asked about by itself, with
 * the bars either side of it: an answer lacking those says nothing, and what no
 * one answer spans is taken only once two have found none. A long stretch with
 * none (before the listing) is asked of by the hour first.
 */
import type { Row } from './exchange-rest';
import { monthAfter } from './candle-store';
import { holes } from './candle-keep';
import { STEP } from './tdc-write';

/** The exchange's bars of a length opening from one time and before another, no more than a page of them. */
export type Page = (interval: string, from: number, to: number) => Promise<Row[]>;

const HOUR = 3_600e3;
/** Times over a month is gone, its answers still at odds with each other, before it is left for later. */
const ROUNDS = 8;

/** `month`'s bars, oldest first; none where the exchange has none. Throws where its answers cannot be relied on. */
export async function wholeMonth(page: Page, interval: string, month: number, limit: number): Promise<Row[]> {
  const ms = STEP[interval]!;
  const end = monthAfter(month);
  const rows = new Map<number, Row>();
  /** Holes the exchange has said are its own, from when to when. */
  const own = new Map<number, number>();
  const say = (from: number, to: number) => own.set(Math.max(from, month), Math.max(own.get(Math.max(from, month)) ?? 0, Math.min(to, end)));

  /** Holes an asking of their own has found nothing in, once: said at the second. */
  const doubts = new Set<number>();
  const none = (a: number, b: number) => (doubts.has(a) ? say(a, b) : doubts.add(a));

  /** One page, its bars taken in: those it has, and what it says is missing between them. */
  const read = async (from: number, to: number): Promise<number[]> => {
    const got = (await page(interval, from, to)).filter((r) => r[0]! >= from && r[0]! < to && r.slice(1, 6).every(Number.isFinite)).sort((a, b) => a[0]! - b[0]!);
    for (const [i, r] of got.entries()) {
      if (r[0]! >= month && r[0]! < end) rows.set(r[0]!, r);
      if (i > 0 && r[0]! - got[i - 1]![0]! > ms) say(got[i - 1]![0]! + ms, r[0]!);
    }
    return got.map((r) => r[0]!);
  };

  /** What is missing from `a` to `b`, asked about on its own. */
  const ask = async (a: number, b: number): Promise<void> => {
    let [from, to] = [a, b];
    const beside = [a - ms, b].filter((t) => rows.has(t));
    /** An answer without the bars it is known to have, either side, is no answer. */
    const heard = (known: number[], got: number[]) => {
      if (!known.every((t) => got.includes(t))) throw new Error('the exchange left out bars it had given');
    };
    if (ms < HOUR && b - a > 3 * limit * ms) {
      const hours: number[] = [];
      const hour = (t: number) => Math.floor(t / HOUR) * HOUR;
      for (let at = hour(a) - 2 * HOUR; at < b + 2 * HOUR; at += limit * HOUR) hours.push(...(await page('1h', at, Math.min(at + limit * HOUR, b + 2 * HOUR))).map((r) => r[0]!));
      heard(beside.map(hour), hours);
      const within = hours.filter((t) => t + HOUR > a && t < b);
      if (within.length === 0) return void none(a, b);
      [from, to] = [Math.max(a, Math.min(...within)), Math.min(b, Math.max(...within) + HOUR)];
    }
    const got: number[] = [];
    const last = to + 2 * ms;
    let pages: number[] = [];
    for (let at = from - 2 * ms; at < last; at += limit * ms) pages.push(at);
    // Hours and not one bar yet: an exchange that keeps so few of these. Tried at both ends and midway, not all through.
    if (rows.size === 0 && ms < HOUR && pages.length > 3) pages = [pages[pages.length - 1]!, pages[pages.length >> 1]!, pages[0]!];
    for (const at of pages) got.push(...(await read(at, Math.min(at + limit * ms, last))));
    heard(beside.filter((t) => t >= from - 2 * ms && t < last), got);
    if (!got.some((t) => t >= a && t < b)) none(a, b);
  };

  // Newest first, to the first page with nothing: what is before it, if anything, is found below.
  for (let to = end; to > month; to -= limit * ms) if ((await read(Math.max(month, to - limit * ms), to)).length === 0) break;
  for (let round = 0; ; round++) {
    const time = [...rows.keys()].sort((a, b) => a - b);
    const open = holes(time, month, end, ms).filter(([a, b]) => !(own.get(a)! >= b));
    if (open.length === 0) return time.map((t) => rows.get(t)!);
    if (round === ROUNDS) throw new Error('the exchange answers differently each time');
    for (const [a, b] of open) await ask(a, b);
  }
}
