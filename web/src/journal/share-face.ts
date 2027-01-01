// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What may stand on a trade's picture, and what does: one figure large, any of the
 * others small under it, and the parts beside them. Money is left off until it is picked.
 */
import { readJson, writePref } from '../lib/prefs';
import { hasStop, isClosed, marginOf, pnl, rMultiple, type Trade } from './model';

/** The figures one of which is the large one: the return on its margin, what it is in R, and in money. */
export type Figure = 'pct' | 'r' | 'money';
/** What else may be on it. */
export type Part = 'chart' | 'prices' | 'setup';
export interface Choice {
  big: Figure;
  show: (Figure | Part)[];
}
/** As it stands before anything is picked. */
export const FIRST: Choice = { big: 'pct', show: ['r', 'chart', 'prices', 'setup'] };
export const FIGURES: readonly Figure[] = ['pct', 'r', 'money'];
export const PARTS: readonly Part[] = ['chart', 'prices', 'setup'];

const KEY = 'journal-share';
/** The choice last left in this browser, whatever is not one of its words left out. */
export function keptChoice(): Choice {
  const kept = readJson(KEY) as Partial<Choice> | null;
  const words: readonly string[] = [...FIGURES, ...PARTS];
  if (!kept || !FIGURES.includes(kept.big!) || !Array.isArray(kept.show)) return FIRST;
  return { big: kept.big!, show: kept.show.filter((s) => words.includes(s)) };
}
export const keepChoice = (c: Choice): void => writePref(KEY, JSON.stringify(c));

/** The figures there are of a trade: its R only where it had a stop. */
export function figuresOfTrade(t: Trade): Partial<Record<Figure, number>> {
  const [made, margin, r] = [pnl(t), marginOf(t), rMultiple(t)];
  if (!isClosed(t) || made === null) return {};
  return { ...(margin > 0 ? { pct: (made / margin) * 100 } : {}), ...(r !== null && hasStop(t) ? { r } : {}), money: made };
}

/** The large one and the small ones as they can be: one picked that this has none of gives way to the first it has. */
export function standing(c: Choice, has: Partial<Record<Figure, number>>): { big: Figure | null; small: Figure[] } {
  const there = FIGURES.filter((f) => has[f] !== undefined);
  // Not money in its stead: that is only ever on it by the reader's own pick.
  const big = there.includes(c.big) ? c.big : (there.find((f) => f !== 'money') ?? null);
  return { big, small: there.filter((f) => f !== big && c.show.includes(f)) };
}
