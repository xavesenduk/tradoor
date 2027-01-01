// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Poloniex: USDT perpetuals are sized in contracts of `ctVal` coins.
 *
 * Here: a perpetual's contract in coins (`contractSize`), for the DOM, the
 * tape, the chart and liquidations.
 */
import { num, type ContractSize } from '../kit';

/** A perpetual's contract in coins (`ctVal`); its REST answers no page, so it is asked through the relay. */
export const contractSize: ContractSize = {
  url: (native) => `https://api.poloniex.com/v3/market/allInstruments?symbol=${encodeURIComponent(native)}`,
  read: (body, native) => num((body as { data?: { symbol: string; ctVal: string }[] }).data?.find((c) => c.symbol === native)?.ctVal) || 1,
};
