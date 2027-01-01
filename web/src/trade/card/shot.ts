// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** What is shared, and the words and figures a card writes of it. */
import { price } from '../format';
import { isUsdc, type Venue } from '../protocol';
import type { Face } from './face';

/** What the card shows: a position held, or a trade closed. */
export interface Shot {
  coin: string;
  long: boolean;
  /** Unknown for a trade closed whose leverage the account no longer says: then left off. */
  leverage: number | null;
  /** Its return as a fraction: on the margin where the leverage is known, else the price's move. */
  pct: number;
  pnl: number;
  entry: number;
  last: number | null;
  /** Mark for a position held, Exit for a trade closed. */
  closed: boolean;
  venue: Venue;
  /** When it closed; now for a position held. */
  at?: number;
  /** When it was opened, where the account's fills still say. */
  opened?: number | null;
}

export function faceOf(p: Shot, show: { money: boolean; prices: boolean; tall: boolean }, art: Pick<Face, 'logo' | 'mark' | 'font' | 'way' | 'ink'>): Face {
  const gain = p.pnl >= 0;
  return {
    tall: show.tall,
    name: isUsdc(p.coin) ? p.coin : `${p.coin}-PERP`,
    long: p.long,
    leverage: p.leverage ? `${p.leverage}×` : null,
    gain,
    pct: `${p.pct >= 0 ? '+' : '−'}${Math.abs(p.pct * 100).toFixed(2)}%`,
    money: show.money ? `${gain ? '+' : '−'}$${Math.abs(p.pnl).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null,
    prices: show.prices ? [['Entry', price(p.entry)], [p.closed ? 'Exit' : 'Mark', price(p.last)]] : null,
    entry: p.entry,
    last: p.last,
    venue: p.venue,
    day: new Date(p.at ?? Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    ...art,
  };
}
