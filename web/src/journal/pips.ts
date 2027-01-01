// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Moves counted in pips, on the markets where people count so: gold, silver and pairs of currencies. */
import { symbolOf } from '../lib/markets';
import { timeZone } from './clock';
import { entryOf, isClosed, localDay, type Trade, when } from './model';

const DOLLARS = '(?:USD[TC1]?|EUR|PERP|U)';
const GOLD = new RegExp(`^(?:XAU|XAUT|PAXG|GOLD|XAUGOLD)${DOLLARS}$`);
const SILVER = new RegExp(`^(?:XAG|SILVER|XAGSILVER)${DOLLARS}$`);
const MONEY = '(EUR|GBP|AUD|NZD|USD|CAD|CHF|SGD|JPY)';
/** `EURUSD`, `EURUSDT`, or with what it settles in after it: `USDJPYUSDT`. */
const PAIR = new RegExp(`^${MONEY}(?:${MONEY}(?:USD[TC1]?)?|USD[TC1])$`);

/**
 * What one pip is on a market: ten cents of gold, a cent of silver, the fourth
 * decimal of a pair of currencies and the second of one against the yen. Null
 * where nobody counts in pips: coins, stocks, indices.
 */
export function pipOf(market: string, price: number): number | null {
  const s = symbolOf(market);
  if (GOLD.test(s)) return 0.1;
  if (SILVER.test(s)) return 0.01;
  const m = PAIR.exec(s);
  if (!m || m[1] === (m[2] ?? 'USD')) return null;
  // Yen for a dollar, not a dollar for yen: some exchanges name the first as the second.
  if (m[1] === 'JPY' || m[2] === 'JPY') return price > 10 ? 0.01 : null;
  return 0.0001;
}

/** How many pips a price is above another; under it, a minus. Null where the market has none. */
export function pipsBetween(market: string, from: number, to: number): number | null {
  const pip = from > 0 && to > 0 ? pipOf(market, from) : null;
  // Prices are decimals: 0.30000000000000004 pips is 0.3.
  return pip === null ? null : Math.round(((to - from) / pip) * 10) / 10;
}

/** What a closed trade made in pips, from its average entry to its average exit. */
export function tradePips(t: Trade): number | null {
  if (!isClosed(t)) return null;
  const v = pipsBetween(t.market, entryOf(t), t.exit!);
  return v === null || t.side === 'long' ? v : -v || 0;
}

/** Each local day's closed trades in pips together; no day without a market counted so. */
export function dailyPips(trades: readonly Trade[]): Map<string, number> {
  const out = new Map<string, number>();
  const zone = timeZone();
  for (const t of trades) {
    const v = tradePips(t);
    if (v === null) continue;
    const day = localDay(when(t), zone);
    out.set(day, (out.get(day) ?? 0) + v);
  }
  return out;
}

/** `+35.2`, `−1,240`: with a tenth only where that is not lost in it. */
export function pipsNumber(v: number, sign = true): string {
  const a = Math.abs(v);
  return `${!sign || v === 0 ? '' : v > 0 ? '+' : '−'}${a.toLocaleString('en-US', { maximumFractionDigits: a < 100 ? 1 : 0 })}`;
}
