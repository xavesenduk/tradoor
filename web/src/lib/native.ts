// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An exchange's own name for a market. Binance, Bybit and Bitget spell markets
 * as this app does; the others do not — `BTC-USDT-SWAP`, `BTC/USD`, `kPEPE`,
 * a Lighter market number — and the server's catalogue carries their name.
 * Solid-free, so the chart's worker reads it too; each side fetches the
 * catalogue once.
 */
import { listing } from './catalog-wire';
import { parseMarket, type Venue } from './markets';

const SAME: ReadonlySet<Venue> = new Set(['binance-spot', 'binance-perp', 'bybit-spot', 'bybit-perp', 'bitget-spot', 'bitget-perp', 'index']);

/** Markets listed as NANO until 2027-01-01, so what was saved under that symbol still finds its
 *  prices; the server keeps the same names (once_listed in crates/venues/src/kraken.rs). */
const ONCE: Record<string, string> = { 'kraken-spot:NANOUSD': 'NANO/USD', 'kraken-spot:NANOEUR': 'NANO/EUR' };

let table: Promise<Map<string, string>> | null = null;

function load(): Promise<Map<string, string>> {
  table ??= listing()
    .then((c) => new Map(c.products.flatMap((p) => (p.native ? [[p.market, p.native] as [string, string]] : []))))
    .catch(() => {
      table = null; // tried again next time
      return new Map<string, string>();
    });
  return table;
}

/** The name to ask the exchange for. Without the catalogue, the app's own. */
export async function nativeOf(market: string): Promise<string> {
  const ref = parseMarket(market);
  if (!ref) return '';
  if (SAME.has(ref.venue)) return ref.symbol;
  return (await load()).get(market) ?? ONCE[market] ?? ref.symbol;
}
