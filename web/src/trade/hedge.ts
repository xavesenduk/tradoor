// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A hedge: a position covered by the other side of another coin, as a share
 * of its value. Pure, so the Hedge row's order is tested apart from it.
 */

import { roundDown } from './basket-plan.ts';

export interface HedgePlan {
  /** Buy (a long) to cover a short, sell to cover a long. */
  buy: boolean;
  /** Its value in dollars and its size in the other coin. */
  usd: number;
  size: number;
  /** What it does to a position already held in that coin: none, adds to it, makes it smaller, or turns it round. */
  effect: 'new' | 'adds' | 'reduces' | 'flips';
}

/** What the exchange takes of a coin: its smallest order in dollars, and the decimals of its size. */
export interface HedgeRules {
  minUsd: number;
  szDecimals: number;
}

/** The smallest hedge the exchange takes, in dollars: its minimum, or one step of the coin's size where that is worth more. */
export const leastUsd = (price: number, rules: HedgeRules): number => Math.max(rules.minUsd, price * 10 ** -rules.szDecimals);

/** Sized down to the coin's step, so its value is what is sent. Too small for the exchange, or no price yet: null. */
export function planHedge(position: { size: number; value: number }, share: number, price: number, held: number, rules: HedgeRules): HedgePlan | null {
  if (!(price > 0) || !position.size) return null;
  const size = roundDown((Math.abs(position.value) * Math.min(1, Math.max(0, share))) / price, rules.szDecimals);
  const usd = size * price;
  if (!(size > 0) || usd < rules.minUsd) return null;
  const buy = position.size < 0;
  const effect = !held || held > 0 === buy ? (held ? 'adds' : 'new') : size > Math.abs(held) * 1.0001 ? 'flips' : 'reduces';
  return { buy, usd, size, effect };
}
