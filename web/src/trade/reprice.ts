// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A position at the price now. The exchanges push a position only when it
 * changes, so its PnL, return and value stood at the last push while the
 * price moved; each tick of their tickers works them out again here.
 */
import type { Position } from './protocol';

/** The position worth what it is at `price`, or null where the price is the one it is at already. Any move
 *  counts: a small position's PnL moves by less than a cent a tick, and its row's mark is worked back from it. */
export function reprice<P extends Position>(p: P, price: number): P | null {
  if (!(price > 0) || !(p.entry > 0) || !p.size) return null;
  if (Math.abs(price - (p.entry + p.pnl / p.size)) < price * 1e-9) return null;
  const pnl = (price - p.entry) * p.size;
  return { ...p, pnl, roe: p.margin > 0 ? pnl / p.margin : p.roe, value: Math.abs(p.size) * price };
}
