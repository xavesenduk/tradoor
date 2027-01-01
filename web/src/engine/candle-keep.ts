// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Writing to the candles kept in this browser (candle-store): whether a month
 * is whole, one encoded and counted, room made under the cap, and the settings
 * the page set, for the history fill (fill-worker) and for the charts' own
 * fetches (kept.ts). Apart from candle-store, which the page reads for its
 * lengths alone.
 */
import { allHeld, forget, held, keep, monthAfter, monthOf, put, SETTINGS, type Held } from './candle-store';
import { encodeTdc, gzip, STEP } from './tdc-write';

/** Whether to keep history at all, and the bytes kept at most: as the fill was last told, else the defaults. */
export async function keepSettings(): Promise<{ on: boolean; cap: number }> {
  const s = (await held(SETTINGS)) as unknown as { on: boolean; cap: number } | null;
  return { on: s?.on !== false, cap: s?.cap ?? 500e6 };
}

export const storeSettings = (on: boolean, cap: number): Promise<void> => put({ key: SETTINGS, on, cap } as unknown as Held);

/** The month not over yet: of one over for less than five minutes, an exchange may still put the last bar right. */
export const openMonth = (now = Date.now()): number => monthOf(now - 300_000);

/** Where bars opening at `time`, oldest first, leave out one or more from `from` to `to`: each hole up to the bar after it. A day may open at another hour than UTC's. */
export function holes(time: ArrayLike<number>, from: number, to: number, ms: number): [from: number, to: number][] {
  const out: [number, number][] = [];
  if (time.length === 0) return [[from, to]];
  if (time[0]! - from >= ms) out.push([from, time[0]!]);
  for (let i = 1; i < time.length; i++) if (time[i]! - time[i - 1]! !== ms) out.push([time[i - 1]! + ms, time[i]!]);
  const end = time[time.length - 1]! + ms;
  if (end < to) out.push([end, to]);
  return out;
}

/** Whether a month has every bar there can be: nothing need be asked to know it whole. */
export const full = (time: ArrayLike<number>, month: number, interval: string): boolean => holes(time, month, monthAfter(month), STEP[interval]!).length === 0;

/** The same of one as it is stored, unzipped (docs/format.md): how many bars, when the first opens, and how many lengths each opens after the last. */
export function fullStored(bytes: Uint8Array, month: number, interval: string): boolean {
  const ms = STEP[interval]!;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const [n, first] = [view.getUint32(9, true), Number(view.getBigInt64(13, true))];
  for (let i = 1; i < n; i++) if (bytes[20 + i] !== 1) return false;
  return first >= month && first - month < ms && first + n * ms >= monthAfter(month);
}

/** Room for `need` more bytes under `cap`: what was read longest ago let go, never `key`. */
export async function makeRoom(key: string, need: number, cap: number): Promise<boolean> {
  const all = (await allHeld()).sort((a, b) => a.usedAt - b.usedAt);
  let total = all.reduce((sum, h) => sum + h.bytes, 0) + need;
  for (const h of all) {
    if (total <= cap) break;
    if (h.key === key) continue;
    // One length at a time: another of `key`'s own market goes without taking its with it.
    await forget((x) => x.key === h.key);
    total -= h.bytes;
  }
  return total <= cap;
}

/** A whole month's bars (`[time, open, high, low, close, volume, buy]`) written and counted: what is held then, or null when the browser would not keep them. */
export async function storeMonth(key: string, month: number, rows: number[][]): Promise<Held | null> {
  const col = (k: number, missing = Number.NaN) => Float64Array.from(rows, (r) => r[k] ?? missing);
  const bytes = encodeTdc(key.split('|')[1]!, { time: col(0), open: col(1), high: col(2), low: col(3), close: col(4), volume: col(5), buy: col(6, -1) });
  // The exchange has none at all of it, in the middle of what it has: nothing to keep, and nothing older joins on.
  if (!bytes) return null;
  return keep({ key, month, data: await gzip(bytes), whole: true }, monthAfter(month));
}
