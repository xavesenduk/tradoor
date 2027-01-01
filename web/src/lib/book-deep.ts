// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Books told of at two depths: the near one whole, the far one of coarser prices, made into one. Pure. */
export type Levels = [number, number][];

/** How coarse a book is asked of Hyperliquid: figures kept of each price, and with five of them steps of 2 or 5. */
export interface Coarse {
  nSigFigs: number;
  mantissa?: number;
}

/** The coarsest rounding whose steps make up rows of `step` exactly; null where only the plain book does. */
export function coarseFor(price: number, step: number): Coarse | null {
  if (!(price > 0 && step > 0)) return null;
  const top = Math.floor(Math.log10(price));
  const fits = (unit: number) => step >= unit * 0.999999 && Math.abs(step / unit - Math.round(step / unit)) < 1e-6;
  for (const nSigFigs of [2, 3, 4]) if (fits(10 ** (top - nSigFigs + 1))) return { nSigFigs };
  for (const mantissa of [5, 2]) if (fits(mantissa * 10 ** (top - 4))) return { nSigFigs: 5, mantissa };
  return null;
}

/** `near`, then what `far` holds past its end, less what `near` has of the first of those. */
export function stitch(near: Levels, far: Levels, bids: boolean): Levels {
  if (near.length === 0) return far;
  if (far.length === 0) return near;
  const out = (a: number, b: number) => (bids ? a < b : a > b);
  const end = near.at(-1)![0];
  const past = far.filter(([p]) => out(p, end));
  if (past.length === 0) return near;
  const before = far.filter(([p]) => !out(p, end)).at(-1)?.[0];
  const over = near.reduce((n, [p, q]) => (before === undefined || out(p, before) ? n + q : n), 0);
  return [...near, [past[0]![0], Math.max(0, past[0]![1] - over)], ...past.slice(1)];
}
