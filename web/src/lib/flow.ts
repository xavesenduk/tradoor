// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import type { FlowMinute } from './api';

/** Sizes as a trader writes them: `5M`, `750K`, `2.5b`, `750000`. And the Flow indicator's marks as a chart draws them. */

/** `5M`, `500K` — what a threshold is shown as. */
export function shortUsd(v: number): string {
  if (v >= 1e9) return `${+(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${+(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${+(v / 1e3).toFixed(0)}K`;
  return String(Math.round(v));
}

/** Reads what `shortUsd` writes, and the plain numbers between. Null if it is not a size. */
export function readUsd(text: string): number | null {
  const m = /^\s*\$?([\d.,]+)\s*([kmb])?\s*$/i.exec(text);
  if (!m) return null;
  const n = Number(m[1]!.replaceAll(',', ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase()] ?? 1;
  return n * scale;
}

/** A size as it was typed, to its last figure: `1.234M`, `0.5`. `readUsd` reads it back the same. */
export function typedSize(v: number): string {
  const [unit, letter] = v >= 1e9 ? [1e9, 'B'] : v >= 1e6 ? [1e6, 'M'] : v >= 1e3 ? [1e3, 'K'] : [1, ''];
  return `${+(v / unit).toPrecision(12)}${letter}`;
}

/** What a chart asks the server for: the market, and the least it marks where the indicator has a size of its own; NaN for the
 *  Flow panel's. Minutes, or the single orders of the last `days`, the largest of them where no size is set. */
export const flowQuery = (market: string, coins: boolean, min: number, days = 0): string => `${days ? `orders?days=${days}&` : 'flow/minutes?'}market=${encodeURIComponent(market)}${min > 0 ? `&min=${min}${coins ? '&coins=1' : ''}` : ''}`;

/**
 * The marks as the engine reads them (`set_flow`): each its time, price, net flow in
 * what the chart counts in, and radius. Two pixels more each time the smallest is
 * doubled, or less where the hardest is past three doublings, so that a small size
 * asked for still tells them apart. Measured by its share of the hardest instead,
 * one wild minute left every other mark a speck.
 */
export function flowFlat(list: readonly FlowMinute[], coins: boolean): Float64Array {
  const net = list.map((m) => (coins ? m.deltaUsd / m.price : m.deltaUsd));
  const sizes = net.map(Math.abs);
  const least = Math.min(...sizes);
  const doublings = Math.max(3, Math.log2(Math.max(...sizes) / least));
  return Float64Array.from(list.flatMap((m, i) => [m.at, m.price, net[i]!, 4 + (6 * Math.log2(sizes[i]! / least)) / doublings]));
}
