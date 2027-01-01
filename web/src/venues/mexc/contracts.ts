// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * MEXC: USDT perpetuals are sized in contracts of `contractSize` coins.
 *
 * Here: a perpetual's contract in coins (`contractSize`), for the DOM, the tape
 * and the chart.
 */
import { num, type ContractSize } from '../kit';

/** A perpetual's contract in coins; its page answers no browser, so it is asked through the relay. */
export const contractSize: ContractSize = {
  url: (native) => `https://contract.mexc.com/api/v1/contract/detail?symbol=${encodeURIComponent(native)}`,
  read: (body) => num((body as { data?: { contractSize?: number } }).data?.contractSize) || 1,
};
