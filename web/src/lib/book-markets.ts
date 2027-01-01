// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The books an Order Book panel adds together: its own market's, and the same
 * coin's on the exchanges asked for, each named by its venue and quote —
 * `bybit-perp@USDC` — so a panel that follows a chart to another coin keeps
 * them. A coin some exchanges list by the thousand is brought to the panel's
 * own count. Pure.
 */
import type { Product } from './api';
import { coinOf } from './liquidation-venues';

export interface BookMarket {
  market: string;
  /** Its prices times this, and its sizes over it, are the panel's own. */
  scale: number;
}

export interface BookChoice extends BookMarket {
  name: string;
  quote: string;
  volume: number;
}

/** Books at most: a column each in the matrix. */
export const BOOKS_MOST = 12;
/** Names kept at most, those this coin is not listed on among them: a longer list reads as none (lib/book-settings). */
const NAMES_MOST = 24;
/** Exchanges that stream a page no book. */
const BOOKLESS = new Set(['index', 'nado-perp', 'woofi-perp']);
export const DOLLARS = /^(USDT|USDC|USD)$/;

const parts = (base: string): [coin: string, each: number] => {
  const m = /^(.*?)x(10{2,})$/.exec(coinOf(base));
  return m ? [m[1]!, Number(m[2])] : [base, 1];
};

/**
 * What a market's prices are multiplied by to be `own`'s: by what the two last
 * traded at, as some list a coin by the thousand and do not say so (Bitunix's
 * PEPE); by their names where a price is not known. Null, another coin of the
 * same name: its price is neither the same nor thousands of times it.
 */
function scaleOf(own: Product, p: Product): number | null {
  const named = parts(own.base)[1] / parts(p.base)[1];
  if (p === own || !(own.lastPrice! > 0 && p.lastPrice! > 0)) return named;
  const ratio = own.lastPrice! / p.lastPrice!;
  const power = Math.round(Math.log10(ratio));
  const scale = 10 ** power;
  return (power === 0 || Math.abs(power) >= 3) && Math.abs(ratio / scale - 1) < 0.15 ? scale : null;
}

/**
 * Every market of the panel's coin with a book to show, the busiest first; another quote than dollars only beside its own kind.
 * Reads the whole catalogue, tens of thousands of markets: worked out once for a market and kept, never in a row of a list.
 */
export function bookChoices(market: string, products: readonly Product[]): BookChoice[] {
  const own = products.find((p) => p.market === market);
  if (!own || BOOKLESS.has(own.venue)) return [];
  const [coin] = parts(own.base);
  const best = new Map<string, BookChoice>();
  for (const p of products) {
    // The coin is written somewhere in its name, whatever the count: all but a few are passed over here.
    if (!p.base.includes(coin)) continue;
    if (BOOKLESS.has(p.venue) || p.kind === 'index' || p.symbol.endsWith('_TESTNET') || parts(p.base)[0] !== coin) continue;
    if (DOLLARS.test(own.quote) ? !DOLLARS.test(p.quote) : p.quote !== own.quote) continue;
    // A stock's token beside a coin of the same name is another thing.
    if ((p.class ?? '') !== (own.class ?? '')) continue;
    const scale = scaleOf(own, p);
    if (scale === null) continue;
    const name = `${p.venue}@${p.quote}`;
    const volume = p.quoteVolume24h ?? 0;
    const held = best.get(name);
    if (p.market === market || !held || (volume > held.volume && held.market !== market)) best.set(name, { name, market: p.market, quote: p.quote, volume, scale });
  }
  return [...best.values()].sort((a, b) => b.volume - a.volume || (a.name < b.name ? -1 : 1));
}

/** The market a name asks for: in another dollar where its venue has not the one named. */
const named = (name: string, wanted: readonly string[], choices: readonly BookChoice[]): BookChoice | undefined =>
  choices.find((c) => c.name === name) ?? choices.find((c) => c.name.startsWith(`${name.split('@')[0]}@`) && !wanted.includes(c.name));

const list = (names: string): string[] => names.split(',').filter(Boolean);

/** The panel's market first, then those asked for that are among its choices, once each. */
export function bookMarkets(market: string, names: string, choices: readonly BookChoice[]): BookMarket[] {
  const out: BookMarket[] = [{ market, scale: 1 }];
  const wanted = list(names);
  for (const name of wanted) {
    const c = named(name, wanted, choices);
    if (c && out.length < BOOKS_MOST && !out.some((b) => b.market === c.market)) out.push({ market: c.market, scale: c.scale });
  }
  return out;
}

/**
 * The names with one exchange added, or taken off where it is in. The rest stay as they were asked for: those that do not
 * list this coin are kept for the next one that they do, and the panel's own for when it shows another exchange's market.
 */
export function flipped(names: string, choice: BookChoice, choices: readonly BookChoice[]): string {
  const wanted = list(names);
  let [rest, was] = [wanted, wanted];
  // Again until none is left: with its own name gone, one in another dollar of the same venue would bring it back.
  do [rest, was] = [rest.filter((n) => named(n, rest, choices)?.market !== choice.market), rest];
  while (rest.length < was.length);
  return (rest.length < wanted.length ? rest : [...rest, choice.name].slice(-NAMES_MOST)).join(',');
}
