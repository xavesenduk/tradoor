// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** A pretend exchange for the tests of the candles kept in this browser. */
import type { Row } from './exchange-rest.ts';

export const HOUR = 3_600e3;
export const DAY = 24 * HOUR;
export const MONTH = Date.UTC(2025, 4, 1);

export const dice = (seed: number) => () => ((seed = (seed * 48_271) % 2_147_483_647) - 1) / 2_147_483_646;

/** A market from `listed` on, its bars worked out from their time; `halt` says when it did not trade. */
export function market(ms: number, listed: number, until: number, halt: (t: number) => boolean = () => false) {
  const bar = (t: number): Row => {
    const x = (t / ms) % 9_973;
    return [t, 100 + x / 100, 101 + x / 100, 99 + x / 100, 100.5 + x / 100, 10 + x, 5 + x / 2];
  };
  const rows = (from: number, to: number): Row[] => {
    const out: Row[] = [];
    for (let t = Math.max(Math.ceil(from / ms) * ms, listed); t < Math.min(to, until); t += ms) if (!halt(t)) out.push(bar(t));
    return out;
  };
  const hours = (from: number, to: number): Row[] => {
    const out: Row[] = [];
    for (let h = Math.ceil(from / HOUR) * HOUR; h < to; h += HOUR) {
      const inside = rows(h, h + HOUR);
      if (inside.length > 0) out.push([h, ...inside[0]!.slice(1)]);
    }
    return out;
  };
  return { rows, page: (interval: string, from: number, to: number) => (interval === '1h' && ms < HOUR ? hours(from, to) : rows(from, to)) };
}
export const times = (rows: Row[]) => rows.map((r) => r[0]!);

/** The same bars, to the last: said by the first that differs, not by all of them. */
export function sameTimes(got: ArrayLike<number>, want: ArrayLike<number>, what: string): void {
  const n = Math.max(got.length, want.length);
  for (let i = 0; i < n; i++) {
    if (got[i] === want[i]) continue;
    const at = (t?: number) => (t === undefined ? 'nothing' : new Date(t).toISOString());
    throw new Error(`${what}: ${got.length} bars for ${want.length}, bar ${i} is ${at(got[i])}, not ${at(want[i])}`);
  }
}
