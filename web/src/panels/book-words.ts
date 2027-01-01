// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { exchangeOfVenue } from '../lib/exchanges';
import { tl, tlf, tlx } from '../lib/i18n';
import { parseMarket } from '../lib/markets';

/** A word that says something else in other places (a filled order, a candle's value) has one of its own here, where the language gives it. */
export const bookWord = (s: string): string => {
  const own = tlx('book', s);
  return own === s ? tl(s) : own;
};

/** `Bybit perpetual, USDC`: a market among others of its coin. */
export const marketTitle = (market: string, quote: string): string => {
  const venue = parseMarket(market)?.venue ?? '';
  return tlf(venue.endsWith('perp') ? '{0} perpetual, {1}' : '{0} spot, {1}', exchangeOfVenue(venue).name, quote);
};
